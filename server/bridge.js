import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError,
} from '@modelcontextprotocol/sdk/types.js';

import { SessionRestartedError } from './encrypted-transport.js';
import { describeConnectionRestarted, describeNotConnected } from './messages.js';
import { ConnectionState, NotConnectedError } from './zendo-connection.js';

/*
 * What the AI app talks to, once Zendo is connected: Zendo's own tools and instructions, passed
 * through as they are. When Zendo goes during the session, a tool call connects it again, pairing
 * the app if it has to, or says what the person needs to do. A tool call Zendo's session ended under
 * says it may not have run.
 */

/** How long a call waits to connect before saying where things stand. */
const CONNECT_WAIT_MS = 10 * 1000;

const answerWithText = (text) => ({ content: [{ type: 'text', text }], isError: true });

/** Creates the server the AI app `appName` talks to, with the instructions Zendo gave as it connected. */
export const createBridge = ({
  connection, version, address, appName, instructions,
}) => {
  const server = new Server({ name: 'zendo', version }, { capabilities: { tools: {} }, instructions });

  /**
   * Waits until the connection's state passes `isDone`, or `ms`, whichever comes first, or until
   * `signal` aborts.
   */
  const waitUntil = (isDone, ms, signal) => new Promise((resolve) => {
    if (isDone(connection.state)) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    const stopListening = connection.onChange((next) => {
      if (isDone(next)) done();
    });
    signal?.addEventListener('abort', done);
    function done() {
      clearTimeout(timer);
      stopListening();
      signal?.removeEventListener('abort', done);
      resolve();
    }
  });

  /**
   * Connects, pairing the app if it has to, and resolves once it has, or once the code page has
   * opened. While Zendo shows the code, waits a little for the person to type it.
   */
  const connectAndWait = async () => {
    if (connection.state === ConnectionState.Connected) return;
    if (connection.state === ConnectionState.Pairing) {
      await waitUntil((state) => state !== ConnectionState.Pairing, CONNECT_WAIT_MS);
      return;
    }
    const stopWaiting = new AbortController();
    await Promise.race([
      connection.tryConnect({ canPair: true }),
      waitUntil((state) => state === ConnectionState.Pairing, CONNECT_WAIT_MS, stopWaiting.signal),
    ]);
    stopWaiting.abort();
  };

  const describeWhereThingsStand = (state) => describeNotConnected(state, {
    address,
    appName,
    failure: connection.lastFailure,
    pairingEnd: connection.pairingEnd,
    retryAt: connection.pairingRetryAt,
  });

  server.setRequestHandler(ListToolsRequestSchema, async (request) => {
    try {
      return await connection.listTools(request.params);
    } catch (error) {
      if (!(error instanceof NotConnectedError)) throw error;
      throw new McpError(ErrorCode.InternalError, describeWhereThingsStand(error.state));
    }
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    await connectAndWait();
    try {
      return await connection.callTool({ name: request.params.name, arguments: request.params.arguments });
    } catch (error) {
      if (error instanceof SessionRestartedError) return answerWithText(describeConnectionRestarted());
      if (!(error instanceof NotConnectedError)) throw error;
      return answerWithText(describeWhereThingsStand(error.state));
    }
  });

  return server;
};
