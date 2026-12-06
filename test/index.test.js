import {
  after, before, describe, it,
} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { toFolderName } from '../server/ai-app.js';

import {
  DEVICE_CODE, ZENDO_INSTRUCTIONS, findClosedPort, startFakeDevice, typeCode, waitFor,
} from './fake-device.js';

/*
 * The bridge as an AI app runs it: `server/index.js` over stdio. The browser is a script that writes
 * down the address it's given: `open` runs `open` from the PATH on macOS, and `$BROWSER` on Linux
 * without a desktop.
 */

const BRIDGE = new URL('../server/index.js', import.meta.url).pathname;

let device;
before(async () => {
  device = await startFakeDevice();
});
after(() => device.stop());

/**
 * Makes a folder for one run: the fake browser, the file it writes to, a home folder, and the
 * bridge's state, given as `ZENDO_STATE_DIR` unless `isStateInHome`, when the bridge keeps it in
 * `~/.zendo`. `appName` is given as `ZENDO_APP_NAME`.
 */
const prepareRun = ({ isStateInHome = false, appName } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zendo-bridge-'));
  const bin = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  const stateDir = path.join(dir, 'state');
  const openedFile = path.join(dir, 'opened.txt');
  fs.mkdirSync(bin);
  const browser = `#!/bin/sh\nfor last; do :; done\nprintf '%s\\n' "$last" >> '${openedFile}'\n`;
  ['open', 'xdg-open'].forEach((name) => fs.writeFileSync(path.join(bin, name), browser, { mode: 0o755 }));
  const env = {
    ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, BROWSER: path.join(bin, 'open'), HOME: home,
  };
  delete env.ZENDO_STATE_DIR;
  delete env.ZENDO_APP_NAME;
  if (!isStateInHome) env.ZENDO_STATE_DIR = stateDir;
  if (appName !== undefined) env.ZENDO_APP_NAME = appName;
  return {
    home,
    stateDir,
    readOpened: () => (fs.existsSync(openedFile) ? fs.readFileSync(openedFile, 'utf8').split('\n').filter(Boolean) : []),
    env,
  };
};

/** Starts the bridge for an app that gives `clientInfo`, with `env` added to the run's. */
const startBridge = (run, address, { clientInfo = { name: 'claude-code', version: '2.1.0' }, env = {} } = {}) => {
  const transport = new StdioClientTransport({
    command: process.execPath, args: [BRIDGE, address], env: { ...run.env, ...env }, stderr: 'pipe',
  });
  let logs = '';
  transport.stderr.on('data', (chunk) => { logs += chunk; });
  const client = new Client(clientInfo, { capabilities: {} });
  return { client, transport, readLogs: () => logs };
};

/** Pairs the bridge as it starts, typing the code in the page it opens, and resolves once it's connected. */
const pairAsItStarts = async (run, bridge) => {
  const openedBefore = run.readOpened().length;
  const connecting = bridge.client.connect(bridge.transport);
  await waitFor(() => run.readOpened().length === openedBefore + 1, 10000);
  device.tapPair();
  await typeCode(run.readOpened().at(-1), DEVICE_CODE);
  await connecting;
};

describe('the bridge', { skip: process.platform === 'win32' }, () => {
  it('pairs with the code typed in the page it opens, then passes Zendo\'s tools on', async () => {
    const run = prepareRun();
    const bridge = startBridge(run, `127.0.0.1:${device.target.port}`);

    const connecting = bridge.client.connect(bridge.transport);
    await waitFor(() => run.readOpened().length === 1, 10000);
    const [url] = run.readOpened();
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/pair\//);
    device.tapPair();
    assert.match((await typeCode(url, DEVICE_CODE)).html, /&quot;claude-code&quot; is paired<\/h1>/);
    await connecting;

    assert.equal(bridge.client.getInstructions(), ZENDO_INSTRUCTIONS);
    assert.deepEqual((await bridge.client.listTools()).tools.map((tool) => tool.name), ['get_property']);
    assert.deepEqual(device.pairRequests.at(-1), { app: { name: 'claude-code', version: '2.1.0' }, suites: [1] });
    const kept = JSON.parse(fs.readFileSync(path.join(run.stateDir, 'pairing.json'), 'utf8'));
    assert.ok(kept.clientId);
    assert.equal(kept.suite, 1);
    await bridge.client.close();

    const again = startBridge(run, `http://127.0.0.1:${device.target.port}/mcp`);
    await again.client.connect(again.transport);
    assert.deepEqual((await again.client.listTools()).tools.map((tool) => tool.name), ['get_property']);
    assert.equal(run.readOpened().length, 1);
    await again.client.close();
  });

  it('keeps each app\'s pairing in ~/.zendo, in a folder for its exact name, the one ZENDO_APP_NAME gives first', async () => {
    const run = prepareRun({ isStateInHome: true, appName: 'Claude Code (work)' });
    const bridge = startBridge(run, `127.0.0.1:${device.target.port}`);

    await pairAsItStarts(run, bridge);

    assert.deepEqual(device.pairRequests.at(-1).app, { name: 'Claude Code (work)', version: '2.1.0' });
    assert.deepEqual(fs.readdirSync(path.join(run.home, '.zendo')), [toFolderName('Claude Code (work)')]);
    const kept = path.join(run.home, '.zendo', toFolderName('Claude Code (work)'), 'pairing.json');
    assert.ok(JSON.parse(fs.readFileSync(kept, 'utf8')).clientId);
    await bridge.client.close();

    const other = startBridge(run, `127.0.0.1:${device.target.port}`, { env: { ZENDO_APP_NAME: 'claude code (work)' } });
    await pairAsItStarts(run, other);

    assert.equal(device.pairRequests.at(-1).app.name, 'claude code (work)');
    assert.deepEqual(
      fs.readdirSync(path.join(run.home, '.zendo')).sort(),
      [toFolderName('Claude Code (work)'), toFolderName('claude code (work)')].sort(),
    );
    await other.client.close();
  });

  it('stops, saying to set ZENDO_APP_NAME, for an app that gives no name', async () => {
    const run = prepareRun({ isStateInHome: true });
    const pathsBefore = device.paths.length;
    const bridge = startBridge(run, `127.0.0.1:${device.target.port}`, { clientInfo: { name: ' ', version: '1.0.0' } });

    await assert.rejects(bridge.client.connect(bridge.transport));

    assert.match(bridge.readLogs(), /This AI app doesn't give its name, so it can't pair with Zendo\. Set ZENDO_APP_NAME in its MCP config/);
    assert.equal(device.paths.length, pathsBefore);
    assert.deepEqual(run.readOpened(), []);
    assert.equal(fs.existsSync(path.join(run.home, '.zendo')), false);
  });

  it('releases its lock on pairing when the AI app stops it while it pairs', async () => {
    const run = prepareRun();
    const lockPath = path.join(run.stateDir, 'pairing.lock');
    const bridge = startBridge(run, `http://127.0.0.1:${device.target.port}/mcp`);
    bridge.client.connect(bridge.transport).catch(() => {});
    await waitFor(() => run.readOpened().length === 1, 10000);
    assert.equal(fs.existsSync(lockPath), true);

    await bridge.transport.close();

    assert.equal(fs.existsSync(lockPath), false);
    device.endPairing();
  });

  it('stops, saying why, when Zendo can\'t be reached', async () => {
    const run = prepareRun();
    const bridge = startBridge(run, `127.0.0.1:${await findClosedPort()}`);

    await assert.rejects(bridge.client.connect(bridge.transport));

    assert.match(bridge.readLogs(), /Can't reach Zendo at 127\.0\.0\.1:\d+\./);
    assert.deepEqual(run.readOpened(), []);
  });
});
