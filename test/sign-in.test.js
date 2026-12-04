import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { createSignIn } from '../server/sign-in.js';
import { createSignInStore } from '../server/sign-in-store.js';

const findFreePort = () => new Promise((resolve) => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

const createTestSignIn = async () => {
  const store = createSignInStore(fs.mkdtempSync(path.join(os.tmpdir(), 'zendo-sign-in-')));
  const callbackPort = await findFreePort();
  const opened = [];
  const signIn = createSignIn({
    store, callbackPort, clientName: 'Claude Desktop', openBrowser: async (url) => { opened.push(url); },
  });
  return {
    store, signIn, opened, callbackUrl: `http://127.0.0.1:${callbackPort}/callback`,
  };
};

/** Prepares a sign-in as the SDK does, and returns the state it sends. */
const prepareSignIn = (provider) => {
  const state = provider.state();
  provider.saveCodeVerifier('verifier');
  provider.redirectToAuthorization(new URL(`http://127.0.0.1:39364/oauth/authorize?state=${state}`));
  return state;
};

describe('createSignIn', () => {
  it('opens the browser on the sign-in page, and resolves with the code it comes back with', async () => {
    const { signIn, opened, callbackUrl } = await createTestSignIn();
    const state = prepareSignIn(signIn.provider);

    const code = signIn.takeAuthorizationCode();
    await new Promise((resolve) => { setImmediate(resolve); });
    const stale = await fetch(`${callbackUrl}?code=old&state=other`);
    const answer = await fetch(`${callbackUrl}?code=abc&state=${state}`);

    assert.equal(await code, 'abc');
    assert.equal(stale.status, 400);
    assert.match(await answer.text(), /<h1>Claude Desktop is connected to Zendo<\/h1>/);
    assert.equal(answer.headers.get('connection'), 'close');
    assert.deepEqual(opened, [`http://127.0.0.1:39364/oauth/authorize?state=${state}`]);
  });

  it('rejects when the person doesn\'t approve Claude', async () => {
    const { signIn, callbackUrl } = await createTestSignIn();
    const state = prepareSignIn(signIn.provider);

    const refused = assert.rejects(signIn.takeAuthorizationCode(), /without approval: access_denied/);
    await new Promise((resolve) => { setImmediate(resolve); });
    const answer = await fetch(`${callbackUrl}?error=access_denied&state=${state}`);

    await refused;
    assert.match(await answer.text(), /wasn't connected/);
  });

  it('doesn\'t open the browser when it can\'t listen for it to come back', async () => {
    const { signIn, opened, callbackUrl } = await createTestSignIn();
    prepareSignIn(signIn.provider);
    const taken = net.createServer();
    await new Promise((resolve) => { taken.listen(Number(new URL(callbackUrl).port), '127.0.0.1', resolve); });

    await assert.rejects(signIn.takeAuthorizationCode(), /EADDRINUSE/);
    assert.deepEqual(opened, []);
    taken.close();
  });

  it('keeps tokens that another copy refreshed when its own are found to be out of date', async () => {
    const { signIn, store } = await createTestSignIn();
    store.update({ tokens: { access_token: 'old' } });
    signIn.provider.tokens();

    store.update({ tokens: { access_token: 'refreshed elsewhere' } });
    signIn.provider.invalidateCredentials('tokens');
    assert.deepEqual(store.read().tokens, { access_token: 'refreshed elsewhere' });

    signIn.provider.tokens();
    signIn.provider.invalidateCredentials('tokens');
    assert.equal(store.read().tokens, undefined);
  });
});
