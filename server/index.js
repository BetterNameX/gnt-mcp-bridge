import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { readZendoAddress } from './address.js';
import { startForwarder } from './forwarder.js';

/*
 * Claude Desktop runs this as the extension's MCP server, over stdio. It forwards a port on this
 * computer to the Zendo device, and runs mcp-remote against that port, in this same process: Claude
 * Desktop's built-in Node.js doesn't start other Node.js processes. mcp-remote speaks MCP to Claude,
 * and signs in to Zendo the first time, which opens the browser while Zendo asks the person to
 * approve Claude on their phone or tablet.
 */

/**
 * The port on this computer that mcp-remote connects to. The same every time, as mcp-remote keeps its
 * sign-in by address, so a device that changes IP address doesn't have to approve Claude again.
 */
const LOCAL_PORT = 39364;

/** The name Zendo shows when it asks the person to approve Claude, and in its list of approved apps. */
const CLIENT_NAME = 'Claude Desktop';

/** How long mcp-remote waits for the person to approve Claude in Zendo, in seconds: as long as Zendo asks. */
const SIGN_IN_WAIT_SECONDS = 300;

/** How often a copy of the extension that shares the port tries to open it itself. */
const PORT_RETAKE_INTERVAL_MS = 1000;

const log = (message) => console.error(`[zendo] ${message}`);

const fail = (message) => {
  log(message);
  process.exit(1);
};

const readMcpRemotePath = () => {
  const require = createRequire(import.meta.url);
  return path.join(path.dirname(require.resolve('mcp-remote/package.json')), 'dist', 'proxy.js');
};

const openLocalPort = (target) => startForwarder({
  listenPort: LOCAL_PORT,
  target,
  onUnreachable: (error) => log(
    `Can't reach Zendo at ${target.host}:${target.port} (${error.code ?? error.message}). `
    + 'Check that the MCP server is on in Zendo, and that this computer is on the same network.',
  ),
});

/**
 * Keeps trying to open the port while another copy of this extension has it, such as the one Claude
 * Desktop runs for other sessions, so the port stays open when that copy stops.
 */
const retakeLocalPort = (target) => {
  let isTrying = false;
  const timer = setInterval(async () => {
    if (isTrying) return;
    isTrying = true;
    try {
      await openLocalPort(target);
      clearInterval(timer);
    } catch {
      // Still open elsewhere: try again.
    }
    isTrying = false;
  }, PORT_RETAKE_INTERVAL_MS);
  timer.unref();
};

let target;
try {
  target = readZendoAddress(process.env.ZENDO_ADDRESS);
} catch (error) {
  fail(error.message);
}

try {
  await openLocalPort(target);
} catch (error) {
  if (error.code !== 'EADDRINUSE') {
    fail(`Can't open port ${LOCAL_PORT} on this computer: ${error.message}`);
  }
  log(`Port ${LOCAL_PORT} is already open, most likely by another Claude session's copy of this extension: using it.`);
  retakeLocalPort(target);
}

// mcp-remote reads its arguments as it loads.
const mcpRemotePath = readMcpRemotePath();
process.argv = [
  process.argv[0],
  mcpRemotePath,
  `http://127.0.0.1:${LOCAL_PORT}/mcp`,
  '--transport', 'http-only',
  '--auth-timeout', String(SIGN_IN_WAIT_SECONDS),
  '--static-oauth-client-metadata', JSON.stringify({ client_name: CLIENT_NAME }),
];
await import(pathToFileURL(mcpRemotePath).href);
