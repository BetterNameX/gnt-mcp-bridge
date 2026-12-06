import { Buffer } from 'node:buffer';
import http from 'node:http';

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

import {
  acceptSession, createPairingVerifier, decryptRequest, encryptResponse, isSuiteId,
} from '../server/pairing-crypto.js';
import { createRandomId, secureRandomBytes } from '../server/pairing-encoding.js';
import { CipherSuite } from '../server/suites.js';

/*
 * A stand-in for the Zendo app's MCP server, as the bridge sees it over the network: pairing,
 * sessions and encrypted MCP messages, answered as the pairing ADR describes. Tests change what it
 * does through the object `startFakeDevice` resolves with.
 */

export const DEVICE_CODE = 'K7R4XM';
export const ZENDO_TOOL = { name: 'get_property', inputSchema: { type: 'object', properties: {} } };
export const ZENDO_INSTRUCTIONS = 'Call get_property first.';

const MAX_TRIES = 3;

/** The limits the device gives each session unless a test sets others: `expiresIn` and `idleTimeout` in seconds. */
export const SESSION_LIMITS = Object.freeze({ expiresIn: 24 * 60 * 60, idleTimeout: 12 * 60 * 60, maxRequests: 10000 });

/** Whether the device ends a session by `limit`, one it was given in its answer to `POST /session`. */
const isLimit = (limit) => typeof limit === 'number' && limit > 0;

/** Whether `session` has ended by the limits it was given, at `at`. */
const hasEnded = ({
  limits, openedAt, lastUsedAt, requestCount,
}, at) => (
  (isLimit(limits.expiresIn) && at - openedAt >= limits.expiresIn * 1000)
  || (isLimit(limits.idleTimeout) && at - lastUsedAt >= limits.idleTimeout * 1000)
  || (isLimit(limits.maxRequests) && requestCount >= limits.maxRequests)
);

/**
 * Whether Zendo takes `text` as an app's name or version: 1 to 50 characters, none it would clean
 * away, and no whitespace but single spaces between characters.
 */
const isCleanText = (text) => typeof text === 'string' && text.length >= 1 && text.length <= 50
  && text === text.trim() && !/[\p{Cc}\p{Cf}]|[^\S ]| {2}/u.test(text);

/** Whether `suites` is a list of suites Zendo takes as offered: 1 to 8 distinct suite ids. */
const isOfferedList = (suites) => Array.isArray(suites) && suites.length >= 1 && suites.length <= 8
  && suites.every(isSuiteId) && new Set(suites).size === suites.length;

const readBody = (req) => new Promise((resolve) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    try {
      resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    } catch {
      resolve(undefined);
    }
  });
});

const answerJson = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

/** Answers one JSON-RPC message as Zendo's MCP server does: a new server for each, as the app makes them. */
const answerMcpMessage = async (message) => {
  const server = new Server(
    { name: 'zendo', version: '26.12.4' },
    { capabilities: { tools: {} }, instructions: ZENDO_INSTRUCTIONS },
  );
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [ZENDO_TOOL] }));
  server.setRequestHandler(CallToolRequestSchema, (request) => ({
    content: [{ type: 'text', text: `Zendo ran ${request.params.name}` }],
  }));

  const answers = [];
  let answered;
  const isAnswered = new Promise((resolve) => { answered = resolve; });
  const transport = {
    start: async () => {},
    close: async () => {},
    send: async (out) => {
      answers.push(out);
      if (out.id === message.id) answered();
    },
  };
  await server.connect(transport);
  transport.onmessage(message);
  if (message.id === undefined) {
    await new Promise((resolve) => { setImmediate(resolve); });
  } else {
    await isAnswered;
  }
  await server.close();
  return answers;
};

/**
 * Starts the fake device on 127.0.0.1, on a port the system picks. Resolves with it: `target` is
 * its address for the bridge, and the rest lets a test look at what the bridge sent and change what
 * the device answers.
 */
export const startFakeDevice = async ({ code = DEVICE_CODE } = {}) => {
  const device = {
    code,
    /** Each path the bridge posted to, in order. */
    paths: [],
    /** The bodies of `POST /pair`. */
    pairRequests: [],
    /** The pairing request the phone is asking about, `isShown` once the person has tapped Pair. */
    pairing: undefined,
    /** Answers 409 busy to `POST /pair` while true. */
    isBusy: false,
    /** The suites the device takes, in its order. */
    suites: [CipherSuite.P256Sha256Aes256Gcm],
    /** The apps paired: client id to `{ pairingKey, suite, app }`. */
    apps: new Map(),
    /**
     * The limits each new session is given in the answer to `POST /session`, and ended by: fields
     * left out are neither given nor checked.
     */
    sessionLimits: SESSION_LIMITS,
    /** The device's clock, which the session limits are checked against. */
    now: Date.now,
    /**
     * The sessions open: session id to `{ clientId, keys, nonces, limits }`, and `openedAt`,
     * `lastUsedAt` and `requestCount`.
     */
    sessions: new Map(),
    /** The JSON-RPC messages the bridge sent, decrypted. */
    messages: [],
    /**
     * Answers the next request to a path with `{ status, error, ...rest }`, once, as
     * `{ error, ...rest }`: path to answer.
     */
    failNext: new Map(),
    /** The person taps Pair on the sheet, which shows the code. */
    tapPair: () => {
      device.pairing.isShown = true;
    },
    deny: () => {
      device.pairing.isDenied = true;
    },
    endPairing: () => {
      device.pairing = undefined;
    },
    removeApp: (clientId) => {
      device.apps.delete(clientId);
      [...device.sessions].forEach(([id, session]) => {
        if (session.clientId === clientId) device.sessions.delete(id);
      });
    },
    endSessions: () => device.sessions.clear(),
    /**
     * Pairs an app as if the person had typed the code, and gives its pairing,
     * `{ clientId, pairingKey, suite }`.
     */
    addApp: (app = { name: 'Claude Code' }, suite = CipherSuite.P256Sha256Aes256Gcm) => {
      const clientId = createRandomId(secureRandomBytes);
      const pairingKey = secureRandomBytes(32);
      device.apps.set(clientId, { pairingKey, suite, app });
      return { clientId, pairingKey, suite };
    },
  };

  const findPairing = (pairingId) => (device.pairing?.id === pairingId ? device.pairing : undefined);

  const handlePair = (res, body) => {
    if (device.isBusy || (device.pairing && !device.pairing.isDenied)) {
      answerJson(res, 409, { error: 'busy' });
      return;
    }
    const version = body?.app?.version;
    const isAppClean = isCleanText(body?.app?.name) && (version === undefined || isCleanText(version));
    if (!isAppClean || !isOfferedList(body?.suites)) {
      answerJson(res, 400, { error: 'bad request' });
      return;
    }
    const suite = body.suites.find((offered) => device.suites.includes(offered));
    if (suite === undefined) {
      answerJson(res, 400, { error: 'no common suite' });
      return;
    }
    device.pairRequests.push(body);
    const pairingId = createRandomId(secureRandomBytes);
    device.pairing = {
      id: pairingId,
      app: body.app,
      suite,
      verifier: createPairingVerifier({
        code: device.code,
        identity: { pairingId, appName: body.app?.name, appVersion: body.app?.version },
        offeredSuites: body.suites,
        suite,
        randomBytes: secureRandomBytes,
      }),
      tries: 0,
      isShown: false,
      isDenied: false,
    };
    answerJson(res, 200, { pairingId: device.pairing.id, suite, expiresIn: 300 });
  };

  const handleShare = (res, pairing, body) => {
    if (pairing.isDenied) {
      device.pairing = undefined;
      answerJson(res, 403, { error: 'denied' });
      return;
    }
    if (!pairing.isShown) {
      answerJson(res, 409, { error: 'not shown' });
      return;
    }
    pairing.tries += 1;
    if (pairing.tries > MAX_TRIES) {
      device.pairing = undefined;
      answerJson(res, 403, { error: 'too many tries' });
      return;
    }
    const answer = pairing.verifier.answerShare(body?.share);
    if (!answer) {
      answerJson(res, 400, { error: 'bad request' });
      return;
    }
    answerJson(res, 200, answer);
  };

  const handleConfirm = (res, pairing, body) => {
    if (pairing.isDenied) {
      device.pairing = undefined;
      answerJson(res, 403, { error: 'denied' });
      return;
    }
    const pairingKey = pairing.verifier.checkConfirmation(body?.confirm);
    if (!pairingKey) {
      answerJson(res, 403, { error: 'wrong code' });
      return;
    }
    const clientId = createRandomId(secureRandomBytes);
    device.apps.set(clientId, { pairingKey, suite: pairing.suite, app: pairing.app });
    device.pairing = undefined;
    answerJson(res, 200, { clientId });
  };

  const handleStatus = (res, pairing) => {
    if (pairing.isDenied) {
      answerJson(res, 403, { error: 'denied' });
      return;
    }
    if (!pairing.isShown) {
      answerJson(res, 200, { state: 'asking' });
      return;
    }
    answerJson(res, 200, { state: 'waiting', triesLeft: Math.max(0, MAX_TRIES - pairing.tries) });
  };

  const handleSession = (res, body) => {
    if (!isOfferedList(body?.suites)) {
      answerJson(res, 400, { error: 'bad request' });
      return;
    }
    const app = device.apps.get(body.clientId);
    if (!app || !device.suites.includes(app.suite)) {
      answerJson(res, 401, { error: 'unknown client' });
      return;
    }
    if (!body.suites.includes(app.suite)) {
      answerJson(res, 400, { error: 'no common suite' });
      return;
    }
    const accepted = acceptSession({
      clientId: body.clientId,
      pairingKey: app.pairingKey,
      share: body.share,
      nonce: body.nonce,
      offeredSuites: body.suites,
      suite: app.suite,
      randomBytes: secureRandomBytes,
    });
    if (!accepted) {
      answerJson(res, 400, { error: 'bad request' });
      return;
    }
    const sessionId = createRandomId(secureRandomBytes);
    const limits = { ...device.sessionLimits };
    const openedAt = device.now();
    device.sessions.set(sessionId, {
      clientId: body.clientId, keys: accepted.keys, nonces: new Set(), limits, openedAt, lastUsedAt: openedAt, requestCount: 0,
    });
    answerJson(res, 200, {
      sessionId, suite: accepted.suite, share: accepted.share, confirm: accepted.confirm, ...limits,
    });
  };

  const handleMcp = async (req, res, body) => {
    const sessionId = req.headers['x-zendo-session'];
    const session = device.sessions.get(sessionId);
    if (session && hasEnded(session, device.now())) device.sessions.delete(sessionId);
    if (!device.sessions.has(sessionId)) {
      answerJson(res, 401, { error: 'unknown session' });
      return;
    }
    const plaintext = decryptRequest({ keys: session.keys, sessionId, envelope: body });
    if (plaintext === undefined || session.nonces.has(body.nonce)) {
      answerJson(res, 401, { error: 'bad request' });
      return;
    }
    session.nonces.add(body.nonce);
    session.requestCount += 1;
    session.lastUsedAt = device.now();
    const message = JSON.parse(plaintext);
    device.messages.push(message);
    const answers = await answerMcpMessage(message);
    answerJson(res, 200, encryptResponse({
      keys: session.keys, sessionId, requestNonce: body.nonce, plaintext: JSON.stringify(answers), randomBytes: secureRandomBytes,
    }));
  };

  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://device');
    const body = await readBody(req);
    device.paths.push(pathname);
    if (req.method !== 'POST') {
      answerJson(res, 405, { error: 'method not allowed' });
      return;
    }
    const failure = device.failNext.get(pathname);
    if (failure) {
      device.failNext.delete(pathname);
      const { status, ...answer } = failure;
      answerJson(res, status, answer);
      return;
    }

    if (pathname === '/pair') {
      handlePair(res, body);
      return;
    }
    const pairStep = /^\/pair\/([^/]+)\/(share|confirm|status)$/.exec(pathname);
    if (pairStep) {
      const pairing = findPairing(pairStep[1]);
      if (!pairing) answerJson(res, 404, { error: 'expired' });
      else if (pairStep[2] === 'share') handleShare(res, pairing, body);
      else if (pairStep[2] === 'confirm') handleConfirm(res, pairing, body);
      else handleStatus(res, pairing);
      return;
    }
    if (pathname === '/session') {
      handleSession(res, body);
      return;
    }
    if (pathname === '/mcp') {
      await handleMcp(req, res, body);
      return;
    }
    answerJson(res, 404, { error: 'not found' });
  });

  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  device.target = { host: '127.0.0.1', port: server.address().port };
  device.stop = () => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
  return device;
};

/** Gives a port on 127.0.0.1 that nothing listens on. */
export const findClosedPort = () => new Promise((resolve) => {
  const server = http.createServer();
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

/** Posts a code to the code page at `url`, as its form does, and resolves with the page it answers with. */
export const typeCode = async (url, code) => {
  const answer = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code }).toString(),
  });
  return { status: answer.status, html: await answer.text() };
};

/** Resolves once `isDone` returns true, checking every few milliseconds, or rejects after `ms`. */
export const waitFor = async (isDone, ms = 3000) => {
  const startedAt = Date.now();
  while (!isDone()) {
    if (Date.now() - startedAt > ms) throw new Error('Timed out waiting');
    await new Promise((resolve) => { setTimeout(resolve, 5); }); // eslint-disable-line no-await-in-loop
  }
};
