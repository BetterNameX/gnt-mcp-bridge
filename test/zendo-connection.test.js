import {
  after, before, beforeEach, describe, it,
} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { SessionRestartedError } from '../server/encrypted-transport.js';
import { PairingEnd, createPairing } from '../server/pairing.js';
import { createPairingStore } from '../server/pairing-store.js';
import { ConnectionState, NotConnectedError, createZendoConnection } from '../server/zendo-connection.js';
import {
  DEVICE_CODE, ZENDO_INSTRUCTIONS, findClosedPort, startFakeDevice, typeCode, waitFor,
} from './fake-device.js';

let device;
before(async () => {
  device = await startFakeDevice();
});
after(() => device.stop());
beforeEach(() => {
  device.pairing = undefined;
  device.paths.length = 0;
  device.isBusy = false;
});

const connections = [];
after(() => connections.forEach((connection) => connection.close()));

/** A connection as one copy of the bridge has it. Copies share `dir`, as they share the store. */
const createTestConnection = ({ dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zendo-connection-')), target = device.target, retryMs } = {}) => {
  const store = createPairingStore(dir);
  const opened = [];
  const connection = createZendoConnection({
    target,
    store,
    pairing: createPairing({
      store, target, app: { name: 'Claude Code', version: '2.1.0' }, openBrowser: async (url) => { opened.push(url); }, log: () => {},
    }),
    clientInfo: { name: 'mcp-bridge', version: '1.3.0' },
    log: () => {},
    retryMs,
  });
  connections.push(connection);
  return {
    connection, store, opened, dir,
  };
};

describe('createZendoConnection', () => {
  it('pairs when asked to, then connects and passes Zendo\'s tools on', async () => {
    const { connection, opened } = createTestConnection();

    const connecting = connection.tryConnect({ canPair: true });
    await waitFor(() => opened.length === 1);
    assert.equal(connection.state, ConnectionState.Pairing);
    device.tapPair();
    await typeCode(opened[0], DEVICE_CODE);
    await connecting;

    assert.equal(connection.state, ConnectionState.Connected);
    assert.equal(connection.readInstructions(), ZENDO_INSTRUCTIONS);
    assert.deepEqual((await connection.listTools()).tools.map((tool) => tool.name), ['get_property']);
    const result = await connection.callTool({ name: 'get_property', arguments: {} });
    assert.equal(result.content[0].text, 'Zendo ran get_property');
  });

  it('connects with the pairing kept, without pairing again', async () => {
    const { connection, store, opened } = createTestConnection();
    store.savePairing(device.addApp());

    await connection.tryConnect({ canPair: true });

    assert.equal(connection.state, ConnectionState.Connected);
    assert.deepEqual(opened, []);
    assert.equal(device.paths.includes('/pair'), false);
  });

  it('needs pairing, without asking Zendo, when it isn\'t asked to pair', async () => {
    const { connection } = createTestConnection();

    await connection.tryConnect();

    assert.equal(connection.state, ConnectionState.NeedsPairing);
    assert.deepEqual(device.paths, []);
  });

  it('needs pairing again when Zendo doesn\'t know the app any more, keeping its pairing until a new one is made', async () => {
    const { connection, store, opened } = createTestConnection();
    const pairing = device.addApp();
    store.savePairing(pairing);
    await connection.tryConnect();
    device.removeApp(pairing.clientId);

    await assert.rejects(connection.callTool({ name: 'get_property', arguments: {} }), SessionRestartedError);
    await assert.rejects(
      connection.callTool({ name: 'get_property', arguments: {} }),
      (error) => error instanceof NotConnectedError && error.state === ConnectionState.NeedsPairing,
    );
    assert.deepEqual(store.readPairing(), pairing);

    const connecting = connection.tryConnect({ canPair: true });
    await waitFor(() => opened.length === 1);
    assert.deepEqual(store.readPairing(), pairing);
    device.tapPair();
    await typeCode(opened[0], DEVICE_CODE);
    await connecting;
    assert.equal(connection.state, ConnectionState.Connected);
    assert.notEqual(store.readPairing().clientId, pairing.clientId);
  });

  it('keeps a pairing Zendo doesn\'t know as it connects, and needs pairing', async () => {
    const { connection, store } = createTestConnection();
    const removed = device.addApp();
    store.savePairing(removed);
    device.removeApp(removed.clientId);

    await connection.tryConnect();

    assert.equal(connection.state, ConnectionState.NeedsPairing);
    assert.deepEqual(store.readPairing(), removed);
  });

  it('opens a new session when /mcp answers that Zendo doesn\'t know the app, keeping the pairing', async () => {
    const { connection, store } = createTestConnection();
    const pairing = device.addApp();
    store.savePairing(pairing);
    await connection.tryConnect();
    const sessionsBefore = device.paths.filter((pathname) => pathname === '/session').length;
    device.failNext.set('/mcp', { status: 401, error: 'unknown client' });

    assert.deepEqual((await connection.listTools()).tools.map((tool) => tool.name), ['get_property']);

    assert.equal(device.paths.filter((pathname) => pathname === '/session').length, sessionsBefore + 1);
    assert.equal(connection.state, ConnectionState.Connected);
    assert.deepEqual(store.readPairing(), pairing);
  });

  it('says a tool call Zendo\'s session ended under may not have run, and runs the next one in a new session', async () => {
    const { connection, store } = createTestConnection();
    store.savePairing(device.addApp());
    await connection.tryConnect();
    const countCalls = () => device.messages.filter((message) => message.method === 'tools/call').length;
    const callsBefore = countCalls();

    device.endSessions();
    await assert.rejects(connection.callTool({ name: 'get_property', arguments: {} }), SessionRestartedError);
    device.failNext.set('/mcp', { status: 401, error: 'unknown client' });
    await assert.rejects(connection.callTool({ name: 'get_property', arguments: {} }), SessionRestartedError);

    assert.equal(countCalls(), callsBefore);
    assert.equal(connection.state, ConnectionState.Connected);
    const result = await connection.callTool({ name: 'get_property', arguments: {} });
    assert.equal(result.content[0].text, 'Zendo ran get_property');
    assert.equal(countCalls(), callsBefore + 1);
  });

  it('is offline when Zendo can\'t be reached', async () => {
    const { connection, opened } = createTestConnection({ target: { host: '127.0.0.1', port: await findClosedPort() } });

    await connection.tryConnect({ canPair: true });

    assert.equal(connection.state, ConnectionState.Offline);
    assert.deepEqual(opened, []);
  });

  it('reports an error from Zendo as one, not as an app that needs pairing', async () => {
    const paired = createTestConnection();
    paired.store.savePairing(device.addApp());
    device.failNext.set('/session', { status: 500, error: 'internal error' });
    await paired.connection.tryConnect({ canPair: true });
    assert.equal(paired.connection.state, ConnectionState.Failed);
    assert.equal(paired.connection.lastFailure, 'internal error (HTTP 500)');

    const unpaired = createTestConnection();
    device.failNext.set('/pair', { status: 500, error: 'internal error' });
    await unpaired.connection.tryConnect({ canPair: true });
    assert.equal(unpaired.connection.state, ConnectionState.Failed);

    const notConfirmed = createTestConnection();
    notConfirmed.store.savePairing({ ...device.addApp(), pairingKey: new Uint8Array(32) });
    await notConfirmed.connection.tryConnect({ canPair: true });
    assert.equal(notConfirmed.connection.state, ConnectionState.Failed);
    assert.match(notConfirmed.connection.lastFailure, /session wasn't confirmed with this app's pairing key/);
  });

  it('says how the last pairing ended', async () => {
    const { connection } = createTestConnection();
    device.isBusy = true;

    await connection.tryConnect({ canPair: true });

    assert.equal(connection.state, ConnectionState.NeedsPairing);
    assert.equal(connection.pairingEnd, PairingEnd.Busy);
  });

  it('says when Zendo takes pairings again, when it isn\'t taking new ones', async () => {
    const { connection, opened } = createTestConnection();
    device.failNext.set('/pair', { status: 429, error: 'slow down', retryAfter: 90 });
    const askedAt = Date.now();

    await connection.tryConnect({ canPair: true });

    assert.equal(connection.state, ConnectionState.NeedsPairing);
    assert.equal(connection.pairingEnd, PairingEnd.NotTakingPairings);
    assert.ok(connection.pairingRetryAt >= askedAt + 90 * 1000 && connection.pairingRetryAt <= Date.now() + 90 * 1000);
    assert.deepEqual(opened, []);
  });

  it('releases its lock on pairing as it closes', async () => {
    const { connection, opened, dir } = createTestConnection();
    const lockPath = path.join(dir, 'pairing.lock');
    const connecting = connection.tryConnect({ canPair: true });
    await waitFor(() => opened.length === 1);
    assert.equal(fs.existsSync(lockPath), true);

    connection.close();

    assert.equal(fs.existsSync(lockPath), false);
    await connecting;
  });

  it('waits for another copy that is pairing, then connects with its pairing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zendo-connection-'));
    fs.writeFileSync(path.join(dir, 'pairing.lock'), JSON.stringify({ pid: process.ppid, at: Date.now() }));
    const { connection, store, opened } = createTestConnection({ dir });

    const connecting = connection.tryConnect({ canPair: true });
    await waitFor(() => connection.state === ConnectionState.Pairing);
    store.savePairing(device.addApp());
    fs.rmSync(path.join(dir, 'pairing.lock'));
    await connecting;

    assert.equal(connection.state, ConnectionState.Connected);
    assert.deepEqual(opened, []);
  });

  it('connects by itself once another copy has paired', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zendo-connection-'));
    const { connection } = createTestConnection({ dir, retryMs: 20 });
    await connection.tryConnect();
    assert.equal(connection.state, ConnectionState.NeedsPairing);

    createPairingStore(dir).savePairing(device.addApp());

    await waitFor(() => connection.state === ConnectionState.Connected);
  });
});
