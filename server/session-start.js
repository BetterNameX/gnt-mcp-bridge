import { ConnectionState } from './zendo-connection.js';

/*
 * Claude Desktop gives chats the tools an extension lists as it starts, and doesn't take up a list
 * that changes after that. An extension that fails to start, though, it starts again by itself after
 * a while, and adds its tools to chats once it starts. So the session starts only once Zendo is
 * connected, with Zendo's own tools; otherwise the extension stops, for Claude Desktop to start it
 * again.
 */

/**
 * How long Claude Desktop is kept waiting while Zendo connects, the person typing the code when the
 * app has to pair: it gives up on an extension at a minute.
 */
export const CLAUDE_DESKTOP_START_WAIT_MS = 45 * 1000;

/**
 * How long other apps are kept waiting while Zendo connects, the person typing the code when the app
 * has to pair: Claude Code gives up at 30 seconds.
 */
export const START_WAIT_MS = 25 * 1000;

const JSON_RPC_METHOD_NOT_FOUND = -32601;

/**
 * Connects to Zendo for a session that's starting, pairing the app if it has to (`pairing.js`
 * decides whether the code page opens). Resolves with whether it connected.
 */
export const connectForSession = async ({ connection, waitMs = START_WAIT_MS }) => {
  let timer;
  await Promise.race([
    connection.tryConnect({ canPair: true }),
    new Promise((resolve) => { timer = setTimeout(resolve, waitMs); }),
  ]);
  clearTimeout(timer);
  return connection.state === ConnectionState.Connected;
};

/**
 * Starts the session on `stdio` once `prepare`, given the app's `initialize` message, resolves with
 * the server for it. Claude Desktop doesn't send `initialize` to a copy it starts only to probe.
 * Until then, any other request is answered as one the bridge doesn't know, as the MCP SDK's server
 * answers it. `onError` is called if the session can't start.
 */
export const startSessionOnInitialize = ({ stdio, prepare, onError }) => {
  const held = [];
  let hasStarted = false;
  const session = {
    start: async () => {},
    send: (message, options) => stdio.send(message, options),
    close: () => stdio.close(),
  };

  const startSession = async (initialize) => {
    const server = await prepare(initialize);
    await server.connect(session);
    hasStarted = true;
    held.splice(0).forEach(([message, extra]) => session.onmessage?.(message, extra));
  };

  stdio.onmessage = (message, extra) => {
    if (hasStarted) {
      session.onmessage?.(message, extra);
      return;
    }
    const isFirstInitialize = message.method === 'initialize' && held.length === 0;
    if (isFirstInitialize || held.length > 0) {
      held.push([message, extra]);
      if (isFirstInitialize) startSession(message).catch(onError);
      return;
    }
    if (message.id !== undefined) {
      stdio.send({
        jsonrpc: '2.0', id: message.id, error: { code: JSON_RPC_METHOD_NOT_FOUND, message: 'Method not found' },
      });
    }
  };
  stdio.onclose = () => session.onclose?.();
  stdio.onerror = (error) => session.onerror?.(error);
  return stdio.start();
};
