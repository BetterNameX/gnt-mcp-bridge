#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import open from 'open';

import { readZendoAddress } from './address.js';
import { readAppName, toFolderName } from './ai-app.js';
import { createBridge } from './bridge.js';
import { openSharedPort } from './local-port.js';
import { describeStartFailure } from './messages.js';
import {
  CLAUDE_DESKTOP_START_WAIT_MS, START_WAIT_MS, connectForSession, startSessionOnInitialize,
} from './session-start.js';
import { createSignIn } from './sign-in.js';
import { createSignInStore } from './sign-in-store.js';
import { createZendoConnection } from './zendo-connection.js';

/*
 * The bridge between an AI app on this computer and the MCP server in the Zendo app, run by the AI
 * app over stdio: `mcp-bridge <address>`, or by Claude Desktop as Zendo's extension, in its own
 * Node.js, which doesn't start other Node.js processes. It forwards a port on this computer to the
 * Zendo device, connects to Zendo's MCP server through it, and passes Zendo's tools on. When Zendo
 * can't be reached as the session starts, it stops (`session-start.js`).
 */

/** The port on this computer that leads to the Zendo device: the bridge connects and signs in through it. */
const LOCAL_PORT = 39364;

/** The port the browser comes back to when Zendo has approved the app: the redirect it registers with. */
const SIGN_IN_CALLBACK_PORT = 39365;

/** Given by the extension's manifest: Claude Desktop runs this as Zendo's extension. */
const CLAUDE_DESKTOP_EXTENSION_FLAG = '--claude-desktop-extension';

// Tests set their own ports and folder, as they run beside the copies the AI apps run.
const readPort = (name, fallback) => (process.env[name] ? Number(process.env[name]) : fallback);
const localPort = readPort('ZENDO_LOCAL_PORT', LOCAL_PORT);
const signInCallbackPort = readPort('ZENDO_SIGN_IN_CALLBACK_PORT', SIGN_IN_CALLBACK_PORT);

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

try {
  await openSharedPort({ port: localPort, target, log });
} catch (error) {
  log(`Can't open port ${localPort} on this computer: ${error.message}`);
  process.exit(1);
}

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

/** Connects to Zendo for the app that has started the session, signed in as that app. */
const prepareSession = async (initialize) => {
  const appName = readAppName({ isClaudeDesktopExtension, clientInfo: initialize.params?.clientInfo });
  const stateDir = process.env.ZENDO_STATE_DIR ?? path.join(os.homedir(), '.zendo', toFolderName(appName));
  const store = createSignInStore(stateDir);
  connection = createZendoConnection({
    url: `http://127.0.0.1:${localPort}/mcp`,
    signIn: createSignIn({
      store,
      callbackPort: signInCallbackPort,
      clientName: appName,
      openBrowser: (url) => open(url),
    }),
    store,
    clientInfo: { name: 'mcp-bridge', version },
    log,
  });

  const waitMs = isClaudeDesktopExtension ? CLAUDE_DESKTOP_START_WAIT_MS : START_WAIT_MS;
  if (!await connectForSession({ connection, waitMs })) {
    log(describeStartFailure(connection.state, address, {
      appName, isClaudeDesktopExtension, failure: connection.lastFailure,
    }));
    shutDown(1);
  }
  const server = createBridge({
    connection, version, address, instructions: connection.readInstructions(),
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
