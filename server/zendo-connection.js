import { Client } from '@modelcontextprotocol/sdk/client/index.js';

import { isUnreachable } from './device-http.js';
import { UnknownClientError, createEncryptedTransport } from './encrypted-transport.js';
import { PairingEnd, PairingEndedError } from './pairing.js';

/*
 * The connection to the MCP server in the Zendo app, over an encrypted session opened with the app's
 * pairing. It's never given up on: while Zendo can't be reached, it tries again every few seconds.
 * When the app isn't paired, it pairs only when asked to (`tryConnect({ canPair: true })`). A pairing
 * Zendo doesn't know stays kept until a new one takes its place.
 */

export const ConnectionState = Object.freeze({
  /** Zendo can't be reached: the MCP server is off, or the device isn't on this network. */
  Offline: 'offline',
  /** The app isn't paired with Zendo, or Zendo no longer knows it (`pairingEnd` says how the last pairing ended). */
  NeedsPairing: 'needsPairing',
  /** The code page is open, this copy's or another's, and Zendo shows the code on the phone or tablet. */
  Pairing: 'pairing',
  /** Zendo answered with an error: tried again only when asked (`lastFailure`). */
  Failed: 'failed',
  Connected: 'connected',
});

/** How often to try again while Zendo can't be reached. */
const RETRY_MS = 5000;

/** How long to wait for another copy of the bridge to finish pairing, checking every second. */
const OTHER_PAIRING_WAIT_MS = 6 * 60 * 1000;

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

const describeError = (error) => error?.cause?.code ?? error?.code ?? error?.message ?? String(error);

/**
 * Creates the connection to Zendo's MCP server on the device at `target` (`{ host, port }`), with
 * the pairing kept in `store`, pairing with `pairing` (`pairing.js`) when it has to.
 */
export const createZendoConnection = ({
  target,
  store,
  pairing,
  clientInfo,
  log,
  retryMs = RETRY_MS,
  createTransport = (paired) => createEncryptedTransport({ target, pairing: paired }),
}) => {
  let state = ConnectionState.Offline;
  let client;
  let attempt;
  // The client id Zendo last didn't know, so a copy that needs pairing tries again only once another
  // copy has paired.
  let refusedClientId;
  // Logged once until it changes, as it's tried again every few seconds.
  let lastError;
  // What Zendo answered with, the last time it answered with an error.
  let lastFailure;
  // How the last pairing ended, when it ended without pairing the app.
  let pairingEnd;
  // When Zendo takes pairings again, after the last pairing ended as `PairingEnd.NotTakingPairings`.
  let pairingRetryAt;
  const closing = new AbortController();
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

  const needPairing = (end, retryAt) => {
    refusedClientId = store.readPairing()?.clientId;
    pairingEnd = end;
    pairingRetryAt = retryAt;
    setState(ConnectionState.NeedsPairing);
  };

  const connectWith = async (paired) => {
    const next = new Client(clientInfo, { capabilities: {} });
    try {
      await next.connect(createTransport(paired));
    } catch (error) {
      await next.close().catch(() => {});
      throw error;
    }
    if (client) dropClient();
    client = next;
    refusedClientId = undefined;
    lastError = undefined;
    pairingEnd = undefined;
    pairingRetryAt = undefined;
    setState(ConnectionState.Connected);
  };

  /** Connects with the pairing kept, if there is one. Resolves with whether there was one Zendo knows. */
  const connectIfPaired = async () => {
    const kept = store.readPairing();
    if (!kept) return false;
    try {
      await connectWith(kept);
      return true;
    } catch (error) {
      if (!(error instanceof UnknownClientError)) throw error;
      log('Zendo doesn\'t know this app any more: it has to pair again.');
      return false;
    }
  };

  /** Pairs, unless another copy of the bridge is doing it: then waits for its pairing. Then connects. */
  const pairAndConnect = async () => {
    if (store.takePairingLock()) {
      try {
        await pairing.pair({ signal: closing.signal, onCodePageOpen: () => setState(ConnectionState.Pairing) });
      } finally {
        store.releasePairingLock();
      }
    } else {
      log('Another copy of the bridge is pairing: waiting for it.');
      setState(ConnectionState.Pairing);
      for (let waited = 0; store.isLockedElsewhere() && waited < OTHER_PAIRING_WAIT_MS; waited += 1000) {
        await wait(1000); // eslint-disable-line no-await-in-loop
      }
    }

    if (!await connectIfPaired()) {
      needPairing(pairing.hasDeniedLately() ? PairingEnd.DeniedLately : undefined);
    }
  };

  const noteFailure = (error) => {
    const described = describeError(error);
    if (described !== lastError) log(`Can't connect to Zendo: ${described}`);
    lastError = described;
    if (closing.signal.aborted) return;
    if (isUnreachable(error)) {
      setState(ConnectionState.Offline);
    } else if (error instanceof PairingEndedError) {
      needPairing(error.reason, error.retryAt);
    } else {
      lastFailure = error?.message ?? String(error);
      setState(ConnectionState.Failed);
    }
  };

  /**
   * Tries to connect, unless it's connected. When the app isn't paired, pairs if `canPair`. Never
   * rejects: how it went is the state.
   */
  const tryConnect = ({ canPair = false } = {}) => {
    if (state === ConnectionState.Connected) return Promise.resolve();
    // An attempt under way may have started before Zendo was back, and doesn't pair: when asked to
    // pair, another follows it unless it connected.
    if (attempt && canPair) {
      return attempt.then(() => (state === ConnectionState.Connected ? undefined : tryConnect({ canPair })));
    }
    if (attempt) return attempt;
    attempt = (async () => {
      try {
        if (await connectIfPaired()) return;
        if (canPair) {
          await pairAndConnect();
        } else {
          needPairing(pairingEnd, pairingRetryAt);
        }
      } catch (error) {
        noteFailure(error);
      } finally {
        attempt = undefined;
      }
    })();
    return attempt;
  };

  /** Whether trying again could connect without asking the person: Zendo may be back, or another copy paired. */
  const isWorthRetrying = () => {
    if (state === ConnectionState.Offline) return true;
    if (state !== ConnectionState.NeedsPairing) return false;
    const keptClientId = store.readPairing()?.clientId;
    return keptClientId !== undefined && keptClientId !== refusedClientId;
  };

  const retryTimer = setInterval(() => {
    if (isWorthRetrying()) tryConnect();
  }, retryMs);
  retryTimer.unref();

  /** Runs a request on the connected client, and notices when Zendo has gone, or no longer knows the app. */
  const request = async (run) => {
    if (state !== ConnectionState.Connected || !client) throw new NotConnectedError(state);
    try {
      return await run(client);
    } catch (error) {
      if (error instanceof UnknownClientError) {
        dropClient();
        log('Zendo doesn\'t know this app any more: it has to pair again.');
        needPairing(undefined);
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
    /** How the last pairing ended, when it ended without pairing the app (`PairingEnd`). */
    get pairingEnd() {
      return pairingEnd;
    },
    /** When Zendo takes pairings again, when the last pairing ended as `PairingEnd.NotTakingPairings` and it said. */
    get pairingRetryAt() {
      return pairingRetryAt;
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
    /** Closes the connection, and releases the lock on pairing if this copy holds it. */
    close: () => {
      clearInterval(retryTimer);
      closing.abort();
      store.releasePairingLock();
      dropClient();
    },
  };
};
