import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import open from 'open';

import { readZendoAddress } from './address.js';
import { createBridge } from './bridge.js';
import { openSharedPort } from './local-port.js';
import { describeStartFailure } from './messages.js';
import { connectForSession, startSessionOnInitialize } from './session-start.js';
import { createSignIn } from './sign-in.js';
import { createSignInStore } from './sign-in-store.js';
import { createZendoConnection } from './zendo-connection.js';

/*
 * Claude Desktop runs this as the extension's MCP server, over stdio, in its own Node.js, which
 * doesn't start other Node.js processes. It forwards a port on this computer to the Zendo device,
 * connects to Zendo's MCP server through it, and passes Zendo's tools on to Claude. When Zendo can't
 * be reached as Claude starts the session, it stops, for Claude Desktop to start it again
 * (`session-start.js`).
 */

/**
 * The port on this computer that leads to the Zendo device. Claude signs in through it, as MCP
 * clients may refuse a sign-in over plain HTTP anywhere but this computer's own address.
 */
const LOCAL_PORT = 39364;

/** The port the browser comes back to when Zendo has approved Claude: the redirect Claude registers with. */
const SIGN_IN_CALLBACK_PORT = 39365;

// Tests set their own ports and folder, as they run beside Claude Desktop's copy of the extension.
const readPort = (name, fallback) => (process.env[name] ? Number(process.env[name]) : fallback);
const localPort = readPort('ZENDO_LOCAL_PORT', LOCAL_PORT);
const signInCallbackPort = readPort('ZENDO_SIGN_IN_CALLBACK_PORT', SIGN_IN_CALLBACK_PORT);

/** The name Zendo shows when it asks the person to approve Claude, and in its list of approved apps. */
const CLIENT_NAME = 'Claude Desktop';

const STATE_DIR = process.env.ZENDO_STATE_DIR ?? path.join(os.homedir(), '.zendo', 'claude-desktop');

const log = (message) => console.error(`[zendo] ${message}`);

const readVersion = () => {
  const packagePath = new URL('../package.json', import.meta.url);
  return JSON.parse(fs.readFileSync(packagePath, 'utf8')).version;
};

let target;
try {
  target = readZendoAddress(process.env.ZENDO_ADDRESS);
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

const store = createSignInStore(STATE_DIR);
const version = readVersion();
const connection = createZendoConnection({
  url: `http://127.0.0.1:${localPort}/mcp`,
  signIn: createSignIn({
    store,
    callbackPort: signInCallbackPort,
    clientName: CLIENT_NAME,
    openBrowser: (url) => open(url),
  }),
  store,
  clientInfo: { name: 'zendo-claude-desktop', version },
  log,
});

let isClosing = false;
const shutDown = (code) => {
  if (isClosing) return;
  isClosing = true;
  connection.close();
  process.exit(code);
};
// The SDK's stdio transport doesn't notice Claude closing it.
process.stdin.once('end', () => shutDown(0));
process.stdin.once('close', () => shutDown(0));

const prepareSession = async () => {
  if (!await connectForSession({ connection, store })) {
    log(describeStartFailure(connection.state, address));
    shutDown(1);
  }
  const server = createBridge({
    connection, version, address, instructions: connection.readInstructions(),
  });
  server.onclose = () => shutDown(0);
  log(`Started, connected to Zendo at ${address}.`);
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
