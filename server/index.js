import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

import { readZendoAddress } from './address.js';
import { startForwarder } from './forwarder.js';

/*
 * Claude Desktop runs this as the extension's MCP server, over stdio. It forwards a port on this
 * computer to the Zendo device, and runs mcp-remote against that port: mcp-remote speaks MCP to
 * Claude, and signs in to Zendo the first time, which opens the browser while Zendo asks the person
 * to approve Claude on their phone or tablet.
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

/** A port still held by the previous run, which Claude Desktop may not have stopped yet, gets this long. */
const PORT_RETRIES = 10;
const PORT_RETRY_DELAY_MS = 500;

const log = (message) => console.error(`[zendo] ${message}`);

const fail = (message) => {
  log(message);
  process.exit(1);
};

const readMcpRemotePath = () => {
  const require = createRequire(import.meta.url);
  return path.join(path.dirname(require.resolve('mcp-remote/package.json')), 'dist', 'proxy.js');
};

const startForwarderWithRetries = async (target) => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await startForwarder({
        listenPort: LOCAL_PORT,
        target,
        onUnreachable: (error) => log(
          `Can't reach Zendo at ${target.host}:${target.port} (${error.code ?? error.message}). `
          + 'Check that the MCP server is on in Zendo, and that this computer is on the same network.',
        ),
      });
    } catch (error) {
      if (error.code !== 'EADDRINUSE' || attempt === PORT_RETRIES) throw error;
      await wait(PORT_RETRY_DELAY_MS);
    }
  }
};

let target;
try {
  target = readZendoAddress(process.env.ZENDO_ADDRESS);
} catch (error) {
  fail(error.message);
}

let forwarder;
try {
  forwarder = await startForwarderWithRetries(target);
} catch (error) {
  fail(error.code === 'EADDRINUSE'
    ? `Port ${LOCAL_PORT} on this computer is used by another app. Quit it, then restart Claude.`
    : `Can't open port ${LOCAL_PORT} on this computer: ${error.message}`);
}

const child = spawn(process.execPath, [
  readMcpRemotePath(),
  `http://127.0.0.1:${forwarder.port}/mcp`,
  '--transport', 'http-only',
  '--auth-timeout', String(SIGN_IN_WAIT_SECONDS),
  '--static-oauth-client-metadata', JSON.stringify({ client_name: CLIENT_NAME }),
], { stdio: 'inherit' });

const stopChild = (signal) => child.kill(signal);
process.on('SIGINT', () => stopChild('SIGINT'));
process.on('SIGTERM', () => stopChild('SIGTERM'));

child.on('error', (error) => {
  forwarder.close();
  fail(`Can't start mcp-remote: ${error.message}`);
});
child.on('exit', (code, signal) => {
  forwarder.close();
  process.exit(code ?? (signal ? 1 : 0));
});
