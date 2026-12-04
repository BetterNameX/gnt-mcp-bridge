import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError,
} from '@modelcontextprotocol/sdk/types.js';

import { describeNotConnected } from './messages.js';
import { ConnectionState, NotConnectedError } from './zendo-connection.js';

/*
 * What Claude talks to, once Zendo is connected: Zendo's own tools and instructions, passed through
 * as they are. When Zendo goes during the session, a tool call connects it again, or says what the
 * person needs to do.
 */

/** How long a call waits to connect before saying where things stand. */
const CONNECT_WAIT_MS = 10 * 1000;

const answerWithText = (text) => ({ content: [{ type: 'text', text }], isError: true });

/** Creates the server Claude talks to, with the instructions Zendo gave as it connected. */
export const createBridge = ({
  connection, version, address, instructions,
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
   * Connects, signing in if Zendo asks for it, and resolves once it has, or once the sign-in has
   * started. While Zendo is asking the person to approve Claude, waits a little for them to.
   */
  const connectAndWait = async () => {
    if (connection.state === ConnectionState.Connected) return;
    if (connection.state === ConnectionState.SigningIn) {
      await waitUntil((state) => state !== ConnectionState.SigningIn, CONNECT_WAIT_MS);
      return;
    }
    const stopWaiting = new AbortController();
    await Promise.race([
      connection.tryConnect({ canSignIn: true }),
      waitUntil((state) => state === ConnectionState.SigningIn, CONNECT_WAIT_MS, stopWaiting.signal),
    ]);
    stopWaiting.abort();
  };

  server.setRequestHandler(ListToolsRequestSchema, async (request) => {
    try {
      return await connection.listTools(request.params);
    } catch (error) {
      if (!(error instanceof NotConnectedError)) throw error;
      throw new McpError(ErrorCode.InternalError, describeNotConnected(error.state, address, connection.lastFailure));
    }
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    await connectAndWait();
    try {
      return await connection.callTool({ name: request.params.name, arguments: request.params.arguments });
    } catch (error) {
      if (!(error instanceof NotConnectedError)) throw error;
      return answerWithText(describeNotConnected(error.state, address, connection.lastFailure));
    }
  });

  return server;
};
