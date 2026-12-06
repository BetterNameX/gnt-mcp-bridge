import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { describeNotConnected, describeStartFailure, describeUnnamedApp } from '../server/messages.js';
import { PairingEnd } from '../server/pairing.js';
import { ConnectionState } from '../server/zendo-connection.js';

const ADDRESS = '192.168.1.20:9364';
const CLAUDE_DESKTOP = { appName: 'Claude Desktop', isClaudeDesktopExtension: true };
const CLAUDE_CODE = { appName: 'claude-code', isClaudeDesktopExtension: false };

describe('describeStartFailure', () => {
  it('says to tap Pair and type the code in the page the browser opened while Zendo asks', () => {
    const message = describeStartFailure(ConnectionState.Pairing, ADDRESS, CLAUDE_DESKTOP);

    assert.match(message, /^Claude Desktop isn't paired with Zendo yet\. Tap Pair in Zendo on your phone or tablet to see the code, and type it in the page your browser opened\./);
    assert.match(message, /turn the Zendo extension off and on in Claude's Settings > Extensions: it opens again/);
  });

  it('says how to pair an app that isn\'t paired', () => {
    const message = describeStartFailure(ConnectionState.NeedsPairing, ADDRESS, CLAUDE_CODE);

    assert.match(message, /^claude-code isn't paired with Zendo\. To pair it, connect to Zendo again from your AI app/);
    assert.match(message, /then tap Pair in Zendo on your phone or tablet to see the code, and type it in the page your browser opens\.$/);
  });

  it('says when the app was denied, and when Zendo is pairing another app', () => {
    const denied = describeStartFailure(ConnectionState.NeedsPairing, ADDRESS, { ...CLAUDE_CODE, pairingEnd: PairingEnd.DeniedLately });
    const busy = describeStartFailure(ConnectionState.NeedsPairing, ADDRESS, { ...CLAUDE_CODE, pairingEnd: PairingEnd.Busy });

    assert.match(denied, /^Pairing claude-code was stopped in Zendo, so Zendo isn't asked again for 10 minutes\./);
    assert.match(busy, /^Zendo is pairing another AI app, and pairs one at a time\./);
  });

  it('says when Zendo takes pairings again, in minutes, rounded up', () => {
    const now = Date.now();
    const describe = (options) => describeStartFailure(ConnectionState.NeedsPairing, ADDRESS, {
      pairingEnd: PairingEnd.NotTakingPairings, now, ...options,
    });

    assert.equal(
      describe({ ...CLAUDE_CODE, retryAt: now + 61 * 1000 }),
      'Zendo isn\'t taking new pairings for a while, so claude-code can\'t pair with it yet. Try again in 2 minutes: '
        + 'connect to Zendo again from your AI app, such as with /mcp in Claude Code.',
    );
    assert.match(describe({ ...CLAUDE_DESKTOP, retryAt: now + 1000 }), /Try again in 1 minute: turn the Zendo extension off and on/);
    assert.match(describe({ ...CLAUDE_DESKTOP, retryAt: undefined }), /Try again in a few minutes:/);
  });

  it('reports an error from Zendo as one, and says when it can\'t be reached', () => {
    const failed = describeStartFailure(ConnectionState.Failed, ADDRESS, { ...CLAUDE_CODE, failure: 'internal error (HTTP 500)' });
    const offline = describeStartFailure(ConnectionState.Offline, ADDRESS, CLAUDE_DESKTOP);

    assert.match(failed, /^Zendo at 192\.168\.1\.20:9364 answered with an error: internal error \(HTTP 500\)\./);
    assert.match(offline, /^Can't reach Zendo at 192\.168\.1\.20:9364\..*Claude tries again by itself/);
  });
});

describe('describeUnnamedApp', () => {
  it('says to name the app with ZENDO_APP_NAME in its MCP config, with an example', () => {
    assert.equal(
      describeUnnamedApp(),
      'This AI app doesn\'t give its name, so it can\'t pair with Zendo. Set ZENDO_APP_NAME in its MCP config to give '
        + 'it one, such as "env": { "ZENDO_APP_NAME": "My AI app" }. Then connect to Zendo again from your AI app.',
    );
  });
});

describe('describeNotConnected', () => {
  it('tells the model what the person needs to do to pair the app', () => {
    const needsPairing = describeNotConnected(ConnectionState.NeedsPairing, { address: ADDRESS, appName: 'Cursor' });
    const denied = describeNotConnected(ConnectionState.NeedsPairing, {
      address: ADDRESS, appName: 'Cursor', pairingEnd: PairingEnd.Denied,
    });

    assert.match(needsPairing, /^Zendo can be reached, but Cursor isn't paired with it\. Try again: the browser opens a page/);
    assert.match(needsPairing, /Once they tap Pair there, Zendo shows a code for them to type in the page\.$/);
    assert.match(denied, /^The person stopped pairing Cursor in Zendo/);
  });

  it('tells the model when Zendo takes pairings again', () => {
    const now = Date.now();
    const message = describeNotConnected(ConnectionState.NeedsPairing, {
      address: ADDRESS, appName: 'Cursor', pairingEnd: PairingEnd.NotTakingPairings, retryAt: now + 10 * 60 * 1000, now,
    });

    assert.equal(message, 'Zendo isn\'t taking new pairings for a while, so Cursor can\'t pair with it yet. Try again in '
      + '10 minutes.');
  });
});
