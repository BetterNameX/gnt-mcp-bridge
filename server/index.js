#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import open from 'open';

import { readZendoAddress } from './address.js';
import { readAppName, readAppVersion, toFolderName } from './ai-app.js';
import { createBridge } from './bridge.js';
import { describeStartFailure, describeUnnamedApp } from './messages.js';
import { createPairing } from './pairing.js';
import { createPairingStore } from './pairing-store.js';
import {
  CLAUDE_DESKTOP_START_WAIT_MS, START_WAIT_MS, connectForSession, startSessionOnInitialize,
} from './session-start.js';
import { createZendoConnection } from './zendo-connection.js';

/*
 * The bridge between an AI app on this computer and the MCP server in the Zendo app, run by the AI
 * app over stdio: `mcp-bridge <address>`, or by Claude Desktop as Zendo's extension, in its own
 * Node.js, which doesn't start other Node.js processes. It connects to Zendo at the address given,
 * over an encrypted session, pairing the app first if it has to, and passes Zendo's tools on. When
 * Zendo can't be reached as the session starts, it stops (`session-start.js`).
 */

/** Given by the extension's manifest: Claude Desktop runs this as Zendo's extension. */
const CLAUDE_DESKTOP_EXTENSION_FLAG = '--claude-desktop-extension';

const log = (message) => console.error(`[zendo] ${message}`);

const readVersion = () => {
  const packagePath = new URL('../package.json', import.meta.url);
  return JSON.parse(fs.readFileSync(packagePath, 'utf8')).version;
};

const commandLine = process.argv.slice(2);
const isClaudeDesktopExtension = commandLine.includes(CLAUDE_DESKTOP_EXTENSION_FLAG);
const givenAddress = commandLine.find((argument) => !argument.startsWith('--'));

let target;
try {
  target = readZendoAddress(givenAddress ?? process.env.ZENDO_ADDRESS);
} catch (error) {
  log(error.message);
  process.exit(1);
}
const address = `${target.host}:${target.port}`;

const version = readVersion();
let connection;

let isClosing = false;
const shutDown = (code) => {
  if (isClosing) return;
  isClosing = true;
  connection?.close();
  process.exit(code);
};
// The SDK's stdio transport doesn't notice the app closing it.
process.stdin.once('end', () => shutDown(0));
process.stdin.once('close', () => shutDown(0));

/**
 * Connects to Zendo for the app that has started the session, paired as that app. An app with no name
 * isn't paired, so it stops, saying how to give it one.
 */
const prepareSession = async (initialize) => {
  const clientInfo = initialize.params?.clientInfo;
  const appName = readAppName({ isClaudeDesktopExtension, configuredName: process.env.ZENDO_APP_NAME, clientInfo });
  if (appName === undefined) {
    log(describeUnnamedApp());
    shutDown(1);
  }
  const appVersion = readAppVersion({ isClaudeDesktopExtension, clientInfo });
  // Tests set their own folder, as they run beside the copies the AI apps run.
  const stateDir = process.env.ZENDO_STATE_DIR ?? path.join(os.homedir(), '.zendo', toFolderName(appName));
  const store = createPairingStore(stateDir);
  connection = createZendoConnection({
    target,
    store,
    pairing: createPairing({
      store,
      target,
      app: { name: appName, version: appVersion },
      openBrowser: (url) => open(url),
      log,
    }),
    clientInfo: { name: 'mcp-bridge', version },
    log,
  });

  const waitMs = isClaudeDesktopExtension ? CLAUDE_DESKTOP_START_WAIT_MS : START_WAIT_MS;
  if (!await connectForSession({ connection, waitMs })) {
    log(describeStartFailure(connection.state, address, {
      appName,
      isClaudeDesktopExtension,
      failure: connection.lastFailure,
      pairingEnd: connection.pairingEnd,
      retryAt: connection.pairingRetryAt,
    }));
    shutDown(1);
  }
  const server = createBridge({
    connection, version, address, appName, instructions: connection.readInstructions(),
  });
  server.onclose = () => shutDown(0);
  log(`Started for ${appName}, connected to Zendo at ${address}.`);
  return server;
};

await startSessionOnInitialize({
  stdio: new StdioServerTransport(),
  prepare: prepareSession,
  onError: (error) => {
    log(`Can't start: ${error.message}`);
    shutDown(1);
  },
});
