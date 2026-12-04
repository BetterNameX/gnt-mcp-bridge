import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { SignInDeniedError, createSignIn } from '../server/sign-in.js';
import { createSignInStore } from '../server/sign-in-store.js';

const findFreePort = () => new Promise((resolve) => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

const MINUTE = 60 * 1000;

/** A sign-in as one copy of the bridge has it. Copies share `dir`, as they share the store. */
const createTestSignIn = async ({ dir, now } = {}) => {
  const store = createSignInStore(dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'zendo-sign-in-')));
  const callbackPort = await findFreePort();
  const opened = [];
  const signIn = createSignIn({
    store, callbackPort, clientName: 'Claude Desktop', openBrowser: async (url) => { opened.push(url); }, now,
  });
  return {
    store, signIn, opened, callbackUrl: `http://127.0.0.1:${callbackPort}/callback`,
  };
};

const listening = () => new Promise((resolve) => { setTimeout(resolve, 20); });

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

    const refused = assert.rejects(signIn.takeAuthorizationCode(), SignInDeniedError);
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

  it('keeps the request open in the store while Zendo asks the person, and forgets it once answered', async () => {
    const { signIn, store, callbackUrl } = await createTestSignIn();
    const state = prepareSignIn(signIn.provider);

    const code = signIn.takeAuthorizationCode();
    await listening();
    assert.equal(store.read().signInRequest.state, state);
    assert.equal(store.read().signInRequest.codeVerifier, 'verifier');
    await fetch(`${callbackUrl}?code=abc&state=${state}`);

    assert.equal(await code, 'abc');
    assert.equal(store.read().signInRequest, undefined);
  });

  it('picks up the request Zendo still asks about, opening the browser on it rather than on a new one', async () => {
    const now = Date.now();
    const { signIn, store, opened, callbackUrl } = await createTestSignIn({ now: () => now });
    store.update({
      signInRequest: {
        state: 'asked-before',
        codeVerifier: 'verifier-before',
        authorizationUrl: 'http://127.0.0.1:39364/oauth/authorize?state=asked-before',
        startedAt: now - 4 * MINUTE,
      },
    });
    prepareSignIn(signIn.provider);

    const code = signIn.takeAuthorizationCode();
    await listening();
    await fetch(`${callbackUrl}?code=late&state=asked-before`);

    assert.equal(await code, 'late');
    assert.deepEqual(opened, ['http://127.0.0.1:39364/oauth/authorize?state=asked-before']);
    assert.equal(signIn.provider.codeVerifier(), 'verifier-before');
  });

  it('asks again once Zendo has stopped asking about the last request', async () => {
    const now = Date.now();
    const { signIn, store, opened, callbackUrl } = await createTestSignIn({ now: () => now });
    store.update({ signInRequest: { state: 'asked-before', codeVerifier: 'verifier-before', startedAt: now - 5 * MINUTE } });
    const state = prepareSignIn(signIn.provider);

    const code = signIn.takeAuthorizationCode();
    await listening();
    assert.equal(opened.length, 1);
    assert.equal(store.read().signInRequest.state, state);

    await fetch(`${callbackUrl}?code=new&state=${state}`);
    assert.equal(await code, 'new');
  });

  it('doesn\'t open the browser again for 10 minutes after the person denied the app', async () => {
    let now = Date.now();
    const { signIn, store, opened, callbackUrl } = await createTestSignIn({ now: () => now });
    const state = prepareSignIn(signIn.provider);
    const denied = assert.rejects(signIn.takeAuthorizationCode(), SignInDeniedError);
    await listening();
    await fetch(`${callbackUrl}?error=access_denied&state=${state}`);
    await denied;

    const askedAgain = prepareSignIn(signIn.provider);
    await assert.rejects(signIn.takeAuthorizationCode(), SignInDeniedError);
    assert.equal(opened.length, 1);

    now += 10 * MINUTE;
    const code = signIn.takeAuthorizationCode();
    await listening();
    assert.equal(opened.length, 2);
    await fetch(`${callbackUrl}?code=approved&state=${askedAgain}`);
    assert.equal(await code, 'approved');
    assert.equal(store.read().signInDeniedAt, undefined);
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
