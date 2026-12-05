import { JSONRPCMessageSchema } from '@modelcontextprotocol/sdk/types.js';

import {
  DeviceError, isAnswer, postJson, toDeviceError,
} from './device-http.js';
import { decryptResponse, encryptRequest, openSession } from './pairing-crypto.js';
import { isRandomId, secureRandomBytes } from './pairing-encoding.js';
import { OFFERED_SUITES, isOfferedSuite } from './suites.js';

/*
 * The MCP SDK's transport to Zendo's MCP server, over an encrypted session: `POST /session` opens
 * it with the app's client id and pairing key, offering the bridge's suites, and Zendo answers with
 * the one the app paired under; `POST /mcp` carries each JSON-RPC message encrypted, and brings back
 * Zendo's answers to it.
 */

/**
 * Thrown when Zendo answers `POST /session` that it doesn't know the app's client id, as when the
 * person removed the app: it has to pair again.
 */
export class UnknownClientError extends Error {
  constructor() {
    super('Zendo doesn\'t know this app');
    this.name = 'UnknownClientError';
  }
}

/**
 * Thrown for a request Zendo answered by ending its session, when the request isn't one the
 * transport sends again: it may not have run. The next request opens a new session.
 */
export class SessionRestartedError extends Error {
  constructor() {
    super('Zendo\'s connection restarted, so the request may not have run');
    this.name = 'SessionRestartedError';
  }
}

/** Thrown when Zendo's answer to `POST /session` doesn't confirm the session with the app's pairing key. */
export class SessionNotConfirmedError extends Error {
  constructor() {
    super('the session wasn\'t confirmed with this app\'s pairing key');
    this.name = 'SessionNotConfirmedError';
  }
}

/** How long Zendo has to answer `POST /session`. */
const SESSION_ANSWER_TIMEOUT_MS = 15 * 1000;

/** The header that names the session on `POST /mcp`. */
const SESSION_HEADER = 'x-zendo-session';

/** The requests sent again in a new session when Zendo has ended the one they were sent in. */
const REPEATABLE_METHODS = new Set([
  'initialize', 'ping', 'tools/list', 'resources/list', 'resources/templates/list', 'prompts/list',
]);

/** Whether `message` is sent again in a new session: a notification, or a request in `REPEATABLE_METHODS`. */
const isRepeatable = (message) => (
  typeof message.method === 'string' && (message.id === undefined || REPEATABLE_METHODS.has(message.method))
);

/**
 * Whether Zendo's answer to `POST /mcp` says the session has ended. `unknown client` counts as one:
 * opening the next session says whether Zendo knows the app.
 */
const hasSessionEnded = (answer) => (
  isAnswer(answer, 401, 'unknown session') || isAnswer(answer, 401, 'unknown client')
);

/** Reads the JSON-RPC messages in a decrypted answer: a JSON array of them. `undefined` when it isn't one. */
const readMessages = (plaintext) => {
  let parsed;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  const messages = parsed.map((message) => JSONRPCMessageSchema.safeParse(message));
  return messages.every((message) => message.success) ? messages.map((message) => message.data) : undefined;
};

/**
 * Creates the transport to the Zendo device at `target` (`{ host, port }`), for the app paired as
 * `pairing` (`{ clientId, pairingKey }`). `start` opens the session. When Zendo has ended it, `send`
 * opens a new one and sends the message once more if it's a notification or a request in
 * `REPEATABLE_METHODS`; any other request rejects with `SessionRestartedError`, and the next one
 * opens a new session. Rejects with `UnknownClientError` when Zendo doesn't know the app.
 */
export const createEncryptedTransport = ({
  target, pairing, randomBytes = secureRandomBytes, post = postJson,
}) => {
  const { clientId, pairingKey } = pairing;
  const inFlight = new AbortController();
  // The session in use, `{ id, keys }`, as a promise while it opens.
  let session;
  let isClosed = false;

  const requestSession = async () => {
    const suites = [...OFFERED_SUITES];
    const opening = openSession({
      clientId, pairingKey, offeredSuites: suites, randomBytes,
    });
    const answer = await post({
      target,
      path: '/session',
      body: {
        clientId, suites, share: opening.share, nonce: opening.nonce,
      },
      signal: inFlight.signal,
      answerTimeoutMs: SESSION_ANSWER_TIMEOUT_MS,
    });
    if (isAnswer(answer, 401, 'unknown client')) throw new UnknownClientError();
    if (answer.status !== 200) throw toDeviceError(answer);
    if (!isRandomId(answer.body?.sessionId)) throw new DeviceError(answer.status, 'no session id');
    if (!isOfferedSuite(answer.body.suite)) throw new DeviceError(answer.status, 'no suite the bridge offered');
    const keys = opening.finish(answer.body);
    if (!keys) throw new SessionNotConfirmedError();
    return { id: answer.body.sessionId, keys };
  };

  const startSession = () => {
    const opening = requestSession();
    session = opening;
    opening.catch(() => {
      if (session === opening) session = undefined;
    });
    return opening;
  };

  const readSession = () => session ?? startSession();

  /** Opens a session in place of `ended`, or uses the one another message has opened since. */
  const replaceSession = (ended) => (session === ended ? startSession() : readSession());

  /** Has the next message open a new session in place of `ended`, unless another has already. */
  const dropSession = (ended) => {
    if (session === ended) session = undefined;
  };

  const postMessage = async (sessionPromise, message) => {
    const { id, keys } = await sessionPromise;
    const envelope = encryptRequest({
      keys, sessionId: id, plaintext: JSON.stringify(message), randomBytes,
    });
    const answer = await post({
      target, path: '/mcp', headers: { [SESSION_HEADER]: id }, body: envelope, signal: inFlight.signal,
    });
    return {
      answer, id, keys, requestNonce: envelope.nonce,
    };
  };

  const transport = {
    start: async () => {
      await readSession();
    },
    send: async (message) => {
      if (isClosed) throw new Error('The connection to Zendo is closed');
      const used = readSession();
      let sent = await postMessage(used, message);
      if (hasSessionEnded(sent.answer)) {
        if (!isRepeatable(message)) {
          dropSession(used);
          throw new SessionRestartedError();
        }
        sent = await postMessage(replaceSession(used), message);
      }

      const { answer } = sent;
      if (answer.status !== 200) throw toDeviceError(answer);
      const plaintext = decryptResponse({
        keys: sent.keys, sessionId: sent.id, requestNonce: sent.requestNonce, envelope: answer.body,
      });
      const messages = plaintext === undefined ? undefined : readMessages(plaintext);
      if (!messages) throw new DeviceError(answer.status, 'an answer that doesn\'t decrypt to MCP messages');
      messages.forEach((received) => transport.onmessage?.(received));
    },
    close: async () => {
      if (isClosed) return;
      isClosed = true;
      inFlight.abort();
      transport.onclose?.();
    },
  };
  return transport;
};
