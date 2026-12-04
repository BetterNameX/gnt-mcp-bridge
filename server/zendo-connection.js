import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

/*
 * The connection to the MCP server in the Zendo app. It's never given up on: while Zendo can't be
 * reached, it tries again every few seconds. When Zendo asks for a sign-in, it signs in only when
 * asked to (`tryConnect({ canSignIn: true })`).
 */

export const ConnectionState = Object.freeze({
  /** Zendo can't be reached: the MCP server is off, or the device isn't on this network. */
  Offline: 'offline',
  /** Zendo can be reached, and asks for this app to be approved. */
  NeedsSignIn: 'needsSignIn',
  /** The browser is open on the sign-in, and Zendo is asking the person to approve the app. */
  SigningIn: 'signingIn',
  /** Zendo answered with an error, not a refusal: tried again only when asked (`lastFailure`). */
  Failed: 'failed',
  Connected: 'connected',
});

/** How often to try again while Zendo can't be reached. */
const RETRY_MS = 5000;

/** How long to wait for another copy of the extension to finish signing in, checking every second. */
const OTHER_SIGN_IN_WAIT_MS = 6 * 60 * 1000;

/**
 * How long a tool call may take: some wait for the person to answer on their phone or tablet, such
 * as a delete they confirm there.
 */
const TOOL_CALL_TIMEOUT_MS = 10 * 60 * 1000;

/** Thrown for a call made while Zendo isn't connected, with the state it's in. */
export class NotConnectedError extends Error {
  constructor(state) {
    super(`Zendo isn't connected (${state})`);
    this.state = state;
  }
}

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Thrown when signing in ends without tokens, with what ended it as its cause. */
class SignInFailedError extends Error {
  constructor(cause) {
    super(cause?.message ?? String(cause), { cause });
  }
}

/** Whether an error says Zendo couldn't be reached, rather than that it answered with an error. */
const isUnreachable = (error) => {
  if (error instanceof TypeError) return true;
  const code = error?.cause?.code ?? error?.code;
  return typeof code === 'string' && /^(ECONN|EHOST|ENET|ETIMEDOUT|EPIPE|UND_ERR)/.test(code);
};

const describeError = (error) => error?.cause?.code ?? error?.message ?? String(error);

/** Creates the connection to Zendo's MCP server at `url`, signing in with `signIn`. */
export const createZendoConnection = ({
  url, signIn, store, clientInfo, log, retryMs = RETRY_MS,
}) => {
  let state = ConnectionState.Offline;
  let client;
  let attempt;
  // The tokens a connection was last refused with, so a copy that needs a sign-in tries again only
  // once another copy has signed in.
  let refusedTokens;
  // Logged once until it changes, as it's tried again every few seconds.
  let lastError;
  // What Zendo answered with, the last time it answered with an error.
  let lastFailure;
  const listeners = new Set();

  const setState = (next) => {
    if (next === state) return;
    state = next;
    log(`Zendo: ${next}`);
    listeners.forEach((listener) => listener(next));
  };

  const dropClient = () => {
    const dropped = client;
    client = undefined;
    dropped?.close().catch(() => {});
  };

  /** Connects a new client. Resolves with it, or with the transport whose sign-in the SDK prepared. */
  const openClient = async () => {
    const transport = new StreamableHTTPClientTransport(new URL(url), { authProvider: signIn.provider });
    const next = new Client(clientInfo, { capabilities: {} });
    try {
      await next.connect(transport);
      return { client: next };
    } catch (error) {
      await next.close().catch(() => {});
      if (error instanceof UnauthorizedError) return { transport };
      throw error;
    }
  };

  const useClient = (next) => {
    if (client) dropClient();
    client = next;
    refusedTokens = undefined;
    lastError = undefined;
    setState(ConnectionState.Connected);
  };

  /** Signs in, unless another copy of the extension is doing it: then waits for its tokens. */
  const signInAndConnect = async (transport) => {
    setState(ConnectionState.SigningIn);

    if (!store.takeSignInLock()) {
      log('Another copy of the extension is signing in: waiting for it.');
      for (let waited = 0; store.isLockedElsewhere() && waited < OTHER_SIGN_IN_WAIT_MS; waited += 1000) {
        await wait(1000); // eslint-disable-line no-await-in-loop
      }
    } else {
      try {
        await transport.finishAuth(await signIn.takeAuthorizationCode());
      } catch (error) {
        throw new SignInFailedError(error);
      } finally {
        store.releaseSignInLock();
      }
    }

    const opened = await openClient();
    if (opened.client) {
      useClient(opened.client);
    } else {
      refusedTokens = store.read().tokens;
      setState(ConnectionState.NeedsSignIn);
    }
  };

  /**
   * Tries to connect, unless it's connected. When Zendo asks for a sign-in, signs in if `canSignIn`.
   * Never rejects: how it went is the state.
   */
  const tryConnect = ({ canSignIn = false } = {}) => {
    if (state === ConnectionState.Connected) return Promise.resolve();
    // An attempt under way may have started before Zendo was back, and doesn't sign in: when asked to
    // sign in, another follows it unless it connected.
    if (attempt && canSignIn) {
      return attempt.then(() => (state === ConnectionState.Connected ? undefined : tryConnect({ canSignIn })));
    }
    if (attempt) return attempt;
    attempt = (async () => {
      try {
        const opened = await openClient();
        if (opened.client) {
          useClient(opened.client);
          return;
        }
        if (canSignIn) {
          await signInAndConnect(opened.transport);
          return;
        }
        refusedTokens = store.read().tokens;
        setState(ConnectionState.NeedsSignIn);
      } catch (error) {
        const described = describeError(error);
        if (described !== lastError) log(`Can't connect to Zendo: ${described}`);
        lastError = described;
        const cause = error instanceof SignInFailedError ? error.cause : error;
        if (isUnreachable(cause)) {
          setState(ConnectionState.Offline);
        } else if (error instanceof SignInFailedError) {
          // Not approved, or the sign-in failed: asked again only when the person wants to.
          refusedTokens = store.read().tokens;
          setState(ConnectionState.NeedsSignIn);
        } else {
          lastFailure = error?.message ?? String(error);
          setState(ConnectionState.Failed);
        }
      } finally {
        attempt = undefined;
      }
    })();
    return attempt;
  };

  /** Whether trying again could connect without asking the person: Zendo may be back, or another copy signed in. */
  const isWorthRetrying = () => {
    if (state === ConnectionState.Offline) return true;
    if (state !== ConnectionState.NeedsSignIn) return false;
    return store.read().tokens?.access_token !== refusedTokens?.access_token;
  };

  const retryTimer = setInterval(() => {
    if (isWorthRetrying()) tryConnect();
  }, retryMs);
  retryTimer.unref();

  /** Runs a request on the connected client, and notices when Zendo has gone. */
  const request = async (run) => {
    if (state !== ConnectionState.Connected || !client) throw new NotConnectedError(state);
    try {
      return await run(client);
    } catch (error) {
      if (error instanceof UnauthorizedError) {
        dropClient();
        refusedTokens = store.read().tokens;
        setState(ConnectionState.NeedsSignIn);
        throw new NotConnectedError(state);
      }
      if (isUnreachable(error)) {
        dropClient();
        setState(ConnectionState.Offline);
        throw new NotConnectedError(state);
      }
      throw error;
    }
  };

  return {
    get state() {
      return state;
    },
    /** What Zendo answered with, the last time it answered with an error. */
    get lastFailure() {
      return lastFailure;
    },
    /** What Zendo hands its clients about using it, once connected. */
    readInstructions: () => client?.getInstructions(),
    tryConnect,
    /** Tells `listener` every time the state changes, until the function it returns is called. */
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    listTools: (params) => request((connected) => connected.listTools(params)),
    callTool: (params) => request((connected) => connected.callTool(params, undefined, { timeout: TOOL_CALL_TIMEOUT_MS })),
    close: () => {
      clearInterval(retryTimer);
      dropClient();
    },
  };
};
