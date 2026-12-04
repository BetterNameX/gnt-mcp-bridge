import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

import { connectForSession, startSessionOnInitialize } from '../server/session-start.js';
import { ConnectionState } from '../server/zendo-connection.js';

/** A connection that ends in `endState`, or never ends when it's undefined. */
const createFakeConnection = (endState) => {
  const fake = {
    state: ConnectionState.Offline,
    calls: [],
    tryConnect: (options) => {
      fake.calls.push(options);
      if (endState === undefined) return new Promise(() => {});
      fake.state = endState;
      return Promise.resolve();
    },
  };
  return fake;
};

describe('connectForSession', () => {
  it('connects, signing in if Zendo asks for it, and resolves with whether it connected', async () => {
    const connected = createFakeConnection(ConnectionState.Connected);
    const offline = createFakeConnection(ConnectionState.Offline);

    assert.equal(await connectForSession({ connection: connected }), true);
    assert.equal(await connectForSession({ connection: offline }), false);
    assert.deepEqual(connected.calls, [{ canSignIn: true }]);
  });

  it('gives up after a while, so the AI app isn\'t kept waiting', async () => {
    const connection = createFakeConnection(undefined);

    assert.equal(await connectForSession({ connection, waitMs: 10 }), false);
  });
});

/** A stand-in for the stdio transport: what Claude sends, and what it gets back. */
const createFakeStdio = () => {
  const sent = [];
  const stdio = {
    sent,
    start: async () => {},
    send: async (message) => { sent.push(message); },
    close: async () => {},
    receive: (message) => stdio.onmessage(message),
  };
  return stdio;
};

const createTestServer = () => {
  const server = new Server({ name: 'zendo', version: '1.1.0' }, { capabilities: { tools: {} }, instructions: 'Hello.' });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [] }));
  return server;
};

const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude', version: '1.0.0' } },
};

const flush = () => new Promise((resolve) => { setTimeout(resolve, 10); });

describe('startSessionOnInitialize', () => {
  it('answers a probe as a request it doesn\'t know, without starting the session', async () => {
    const stdio = createFakeStdio();
    let preparedCount = 0;
    await startSessionOnInitialize({ stdio, prepare: async () => { preparedCount += 1; return createTestServer(); } });

    stdio.receive({ jsonrpc: '2.0', id: 0, method: 'server/discover', params: {} });
    await flush();

    assert.equal(preparedCount, 0);
    assert.deepEqual(stdio.sent, [{ jsonrpc: '2.0', id: 0, error: { code: -32601, message: 'Method not found' } }]);
  });

  it('holds initialize, and what follows it, until the session is ready', async () => {
    const stdio = createFakeStdio();
    let finishPreparing;
    let preparedFor;
    await startSessionOnInitialize({
      stdio,
      prepare: (initialize) => new Promise((resolve) => {
        preparedFor = initialize.params.clientInfo.name;
        finishPreparing = () => resolve(createTestServer());
      }),
    });

    stdio.receive(INITIALIZE);
    stdio.receive({ jsonrpc: '2.0', method: 'notifications/initialized' });
    stdio.receive({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    await flush();
    assert.deepEqual(stdio.sent, []);
    assert.equal(preparedFor, 'claude');

    finishPreparing();
    await flush();

    assert.deepEqual(stdio.sent.map((message) => message.id), [1, 2]);
    assert.equal(stdio.sent[0].result.instructions, 'Hello.');
    assert.deepEqual(stdio.sent[1].result, { tools: [] });
  });

  it('says when the session can\'t start', async () => {
    const stdio = createFakeStdio();
    const errors = [];
    await startSessionOnInitialize({
      stdio, prepare: async () => { throw new Error('No Zendo'); }, onError: (error) => errors.push(error.message),
    });

    stdio.receive(INITIALIZE);
    await flush();

    assert.deepEqual(errors, ['No Zendo']);
  });
});
