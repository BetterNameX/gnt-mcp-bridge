import { gcm } from '@noble/ciphers/aes.js';
import { p256 } from '@noble/curves/nist.js';
import {
  bytesToNumberBE, concatBytes, equalBytes, numberToBytesBE,
} from '@noble/curves/utils.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { isValidPairingCode } from './pairing-code.js';
import {
  fromBase64Url, fromHex, toBase64Url, toHex,
} from './pairing-encoding.js';

/*
 * The cryptography of pairing an app with the MCP server in Zendo, and of its encrypted sessions,
 * for both ends: the bridge and the phone or tablet. SPAKE2+ over the code gives both a pairing key;
 * each session is an ECDH exchange on P-256 authenticated with it, and each message travels under
 * AES-256-GCM. The same as the Zendo app's, byte for byte: test/fixtures/mcp-pairing-vectors.json
 * works one pairing and one session through. Pure, with the randomness passed in as `randomBytes`.
 *
 * It's suite 1 (`CipherSuite` in `suites.js`). Both transcripts take the suites the bridge offered,
 * in its order, and the one Zendo chose, as `offeredSuites` and `suite`. The pairing transcript also
 * takes the pairing request, as the prover's identity: its id, and the app's name and version.
 */

const { Point } = p256;
const G = Point.BASE;

const CURVE_ORDER = Point.Fn.ORDER;
const SCALAR_BYTES = 32;
const UNCOMPRESSED_POINT_BYTES = 65;
const UNCOMPRESSED_POINT_PREFIX = 0x04;
const KEY_BYTES = 32;

const encodeUtf8 = (text) => new TextEncoder().encode(text);

/** The highest suite id: the transcripts take each id as one byte. */
const MAX_SUITE_ID = 255;

/** Whether `value` is a suite id: a whole number from 1 to 255. */
export const isSuiteId = (value) => Number.isInteger(value) && value >= 1 && value <= MAX_SUITE_ID;

/** Writes suite ids as the transcripts take them: one byte each, in the order given. Throws on one that isn't a suite id. */
const writeSuiteIds = (ids) => {
  if (!ids.every(isSuiteId)) {
    throw new Error('Not a suite id');
  }
  return Uint8Array.from(ids);
};

/** Draws a random scalar in [1, n): 32 random bytes as a big-endian number, drawn again until in range. */
const drawScalar = (randomBytes) => {
  for (;;) {
    const scalar = bytesToNumberBE(randomBytes(SCALAR_BYTES));
    if (scalar > 0n && scalar < CURVE_ORDER) return scalar;
  }
};

const writePoint = (point) => point.toBytes(false);

/**
 * Reads a point sent as hex: 65 bytes, uncompressed. `undefined` when it isn't one, or isn't on the
 * curve. A compressed point is refused too, as the transcripts take the bytes as they were sent.
 */
const readPoint = (hex) => {
  const bytes = fromHex(hex);
  if (bytes?.length !== UNCOMPRESSED_POINT_BYTES) return undefined;
  if (bytes[0] !== UNCOMPRESSED_POINT_PREFIX) return undefined;
  try {
    return Point.fromBytes(bytes);
  } catch {
    return undefined;
  }
};

// ---------------------------------------------------------------------------
// Pairing: SPAKE2+ over the code
// ---------------------------------------------------------------------------

/** M and N, from RFC 9382, appendix A. */
const M = Point.fromHex('02886e2f97ace46e55ba9dd7242579f2993b64e16ef3dcab95afd497333d8fa12f');
const N = Point.fromHex('03d8bbd6c639c62937b04d997f38c3770719c629d7014d49a24b4f98baa1292b49');

/** The HKDF salt of every key pairing derives. */
const PAIRING_SALT = encodeUtf8('zendo-mcp-pairing-salt-v1');

/** Both the info that derives w0 and w1 and the transcript's context. */
const PAIRING_CONTEXT = encodeUtf8('zendo-mcp-pairing-v1');

const PAIRING_KEY_INFO = encodeUtf8('zendo-mcp-pairing-key-v1');

/** The bytes HKDF gives for w0 and w1 each: 8 more than a scalar. */
const W_BYTES = 40;

/** SPAKE2+'s verifier identity: empty. */
const NO_IDENTITY = new Uint8Array(0);

/** A part of the prover's identity: its UTF-8 length as 4 bytes big-endian, then its UTF-8 bytes. */
const toIdentityPart = (text) => {
  const bytes = encodeUtf8(text);
  return concatBytes(numberToBytesBE(bytes.length, 4), bytes);
};

/**
 * Writes SPAKE2+'s prover identity from the pairing request (`identity`): `pairingId`, the id Zendo
 * gave it, then `appName` and `appVersion`, exactly as sent on `POST /pair`, an absent version as an
 * empty one.
 */
export const writeProverIdentity = ({ pairingId, appName, appVersion }) => concatBytes(
  toIdentityPart(pairingId),
  toIdentityPart(appName),
  toIdentityPart(appVersion ?? ''),
);

/**
 * Derives SPAKE2+'s w0 and w1 from a code. Throws when `code` isn't a valid code: normalise and check
 * what a person typed first.
 */
export const deriveW0AndW1 = (code) => {
  if (!isValidPairingCode(code)) {
    throw new Error('Not a pairing code');
  }
  const output = hkdf(sha256, encodeUtf8(code), PAIRING_SALT, PAIRING_CONTEXT, 2 * W_BYTES);
  return {
    w0: bytesToNumberBE(output.subarray(0, W_BYTES)) % CURVE_ORDER,
    w1: bytesToNumberBE(output.subarray(W_BYTES)) % CURVE_ORDER,
  };
};

/** A field of the SPAKE2+ transcript: its length as 8 bytes big-endian, then the bytes. */
const toTranscriptField = (bytes) => concatBytes(numberToBytesBE(bytes.length, 8), bytes);

/**
 * Builds SPAKE2+'s transcript from the prover's identity (`writeProverIdentity`), the two shares, Z,
 * V and w0, all as bytes but w0, then the suites offered and the one chosen, and derives the
 * exchange's keys from it: `transcript` (TT, before it's
 * hashed), `sharedKey` (Ke), `proverConfirmationKey` (KcA) and `verifierConfirmationKey` (KcB). That
 * isn't RFC 9383's transcript or key schedule, so a library that follows the RFC gets other keys.
 */
export const deriveSpake2PlusKeys = ({
  proverIdentity, pA, pB, Z, V, w0, offeredSuites, suite,
}) => {
  const transcript = concatBytes(
    toTranscriptField(PAIRING_CONTEXT),
    toTranscriptField(proverIdentity),
    toTranscriptField(NO_IDENTITY),
    toTranscriptField(pA),
    toTranscriptField(pB),
    toTranscriptField(Z),
    toTranscriptField(V),
    toTranscriptField(numberToBytesBE(w0, SCALAR_BYTES)),
    toTranscriptField(writeSuiteIds(offeredSuites)),
    toTranscriptField(writeSuiteIds([suite])),
  );
  const transcriptHash = sha256(transcript);
  const sharedKey = hkdf(sha256, transcriptHash.subarray(16), PAIRING_SALT, encodeUtf8('SessionKey'), KEY_BYTES);
  const confirmationKeys = hkdf(
    sha256,
    transcriptHash.subarray(0, 16),
    PAIRING_SALT,
    encodeUtf8('ConfirmationKeys'),
    2 * KEY_BYTES,
  );
  return {
    transcript,
    sharedKey,
    proverConfirmationKey: confirmationKeys.slice(0, KEY_BYTES),
    verifierConfirmationKey: confirmationKeys.slice(KEY_BYTES),
  };
};

/** Derives the pairing key both ends keep from SPAKE2+'s shared key, Ke. */
export const derivePairingKey = (sharedKey) => hkdf(sha256, sharedKey, new Uint8Array(0), PAIRING_KEY_INFO, KEY_BYTES);

/**
 * Starts one try at pairing on the bridge, SPAKE2+'s prover, with a code already normalised and
 * checked, the request (`identity`, see `writeProverIdentity`), and its suites: `offeredSuites`, those
 * offered on `POST /pair`, and `suite`, the one Zendo chose. Each try needs a new one. Gives `share`, pA in hex, for `POST /pair/<pairingId>/share`,
 * and `finish`, which takes the phone's answer (`{ share, confirm }`, pB and confirmV in hex) and
 * gives `{ confirm, pairingKey }`, confirmP in hex and the pairing key, or `undefined` when confirmV
 * doesn't check, as when the code was wrong, or the answer isn't a valid share and confirmation.
 * Keep the pairing key only once the phone has accepted confirmP.
 */
export const createPairingProver = ({
  code, identity, offeredSuites, suite, randomBytes,
}) => {
  const { w0, w1 } = deriveW0AndW1(code);
  const proverIdentity = writeProverIdentity(identity);
  const x = drawScalar(randomBytes);
  const pA = writePoint(G.multiply(x).add(M.multiply(w0)));

  const finish = (answer) => {
    const verifierShare = readPoint(answer?.share);
    const confirmV = fromHex(answer?.confirm);
    if (!verifierShare || !confirmV) return undefined;

    const unblinded = verifierShare.subtract(N.multiply(w0));
    if (unblinded.is0()) return undefined;

    const pB = writePoint(verifierShare);
    const keys = deriveSpake2PlusKeys({
      proverIdentity,
      pA,
      pB,
      Z: writePoint(unblinded.multiply(x)),
      V: writePoint(unblinded.multiply(w1)),
      w0,
      offeredSuites,
      suite,
    });
    const expectedConfirmV = hmac(sha256, keys.verifierConfirmationKey, pA);
    if (!equalBytes(confirmV, expectedConfirmV)) return undefined;

    return {
      confirm: toHex(hmac(sha256, keys.proverConfirmationKey, pB)),
      pairingKey: derivePairingKey(keys.sharedKey),
    };
  };

  return { share: toHex(pA), finish };
};

/**
 * Starts the phone's side of a pairing request, SPAKE2+'s verifier, with the code it shows, the
 * request (`identity`), the suites offered and the one chosen. One serves all its tries:
 * - `answerShare(share)` answers a share from the bridge with `{ share, confirm }`, pB and confirmV,
 *   from a fresh y. Each call is a new exchange, and the one a confirmation is checked against.
 *   `undefined` when the share isn't a valid point.
 * - `checkConfirmation(confirm)` checks confirmP against the latest exchange, and gives the pairing
 *   key when it checks. Each exchange is checked once.
 */
export const createPairingVerifier = ({
  code, identity, offeredSuites, suite, randomBytes,
}) => {
  const { w0, w1 } = deriveW0AndW1(code);
  const proverIdentity = writeProverIdentity(identity);
  const L = G.multiply(w1);
  const w0M = M.multiply(w0);
  const w0N = N.multiply(w0);
  let latestExchange;

  const answerShare = (share) => {
    latestExchange = undefined;
    const proverShare = readPoint(share);
    if (!proverShare) return undefined;

    const unblinded = proverShare.subtract(w0M);
    if (unblinded.is0()) return undefined;

    const y = drawScalar(randomBytes);
    const pA = writePoint(proverShare);
    const pB = writePoint(G.multiply(y).add(w0N));
    const keys = deriveSpake2PlusKeys({
      proverIdentity,
      pA,
      pB,
      Z: writePoint(unblinded.multiply(y)),
      V: writePoint(L.multiply(y)),
      w0,
      offeredSuites,
      suite,
    });
    latestExchange = {
      pB,
      proverConfirmationKey: keys.proverConfirmationKey,
      sharedKey: keys.sharedKey,
    };
    return {
      share: toHex(pB),
      confirm: toHex(hmac(sha256, keys.verifierConfirmationKey, pA)),
    };
  };

  const checkConfirmation = (confirm) => {
    const exchange = latestExchange;
    latestExchange = undefined;
    const confirmP = fromHex(confirm);
    if (!exchange || !confirmP) return undefined;

    const expectedConfirmP = hmac(sha256, exchange.proverConfirmationKey, exchange.pB);
    if (!equalBytes(confirmP, expectedConfirmP)) return undefined;
    return derivePairingKey(exchange.sharedKey);
  };

  return { answerShare, checkConfirmation };
};

// ---------------------------------------------------------------------------
// Sessions: ephemeral ECDH, authenticated with the pairing key
// ---------------------------------------------------------------------------

const SESSION_LABEL = encodeUtf8('zendo-mcp-session-v1');
const SERVER_CONFIRMATION_LABEL = encodeUtf8('zendo-mcp-session-server');
const SESSION_NONCE_BYTES = 16;

/** A field of the session transcript: its length as 4 bytes big-endian, then the bytes. */
const toSessionField = (bytes) => concatBytes(numberToBytesBE(bytes.length, 4), bytes);

/**
 * Builds the session transcript, the bytes th is the SHA-256 of. The client id goes in as its
 * base64url text, the shares as 65-byte points, the nonce as its 16 bytes, and the suites offered and
 * the one chosen as a byte each.
 */
export const buildSessionTranscript = ({
  clientId, clientShare, serverShare, nonce, offeredSuites, suite,
}) => concatBytes(
  toSessionField(SESSION_LABEL),
  toSessionField(encodeUtf8(clientId)),
  toSessionField(clientShare),
  toSessionField(serverShare),
  toSessionField(nonce),
  toSessionField(writeSuiteIds(offeredSuites)),
  toSessionField(writeSuiteIds([suite])),
);

/**
 * Derives the session's keys from z, the pairing key and th: `clientKey` (kClient) for the bridge's
 * requests, `serverKey` (kServer) for the phone's answers, and `confirmationKey` (kConfirm).
 */
export const deriveSessionKeys = ({ sharedSecret, pairingKey, transcriptHash }) => {
  const output = hkdf(sha256, sharedSecret, pairingKey, transcriptHash, 3 * KEY_BYTES);
  return {
    clientKey: output.slice(0, KEY_BYTES),
    serverKey: output.slice(KEY_BYTES, 2 * KEY_BYTES),
    confirmationKey: output.slice(2 * KEY_BYTES),
  };
};

/** Computes the phone's session confirmation. */
export const computeServerConfirmation = ({ confirmationKey, transcriptHash }) => (
  hmac(sha256, confirmationKey, concatBytes(SERVER_CONFIRMATION_LABEL, transcriptHash))
);

/** z: the x-coordinate of the ECDH result, 32 bytes. */
const computeSharedSecret = (scalar, point) => numberToBytesBE(point.multiply(scalar).toAffine().x, KEY_BYTES);

/** Works out a session's keys and the phone's confirmation, as both ends do once they have both shares. */
const computeSession = ({
  clientId, pairingKey, clientShare, serverShare, nonce, offeredSuites, suite, sharedSecret,
}) => {
  const transcriptHash = sha256(buildSessionTranscript({
    clientId, clientShare, serverShare, nonce, offeredSuites, suite,
  }));
  const { clientKey, serverKey, confirmationKey } = deriveSessionKeys({ sharedSecret, pairingKey, transcriptHash });
  return {
    keys: { clientKey, serverKey },
    confirmation: computeServerConfirmation({ confirmationKey, transcriptHash }),
  };
};

/**
 * Starts opening a session on the bridge, with the app's client id and pairing key, and the suites it
 * offers, `offeredSuites`. Gives `share` (eA) and `nonce` in hex, for `POST /session`, and `finish`,
 * which takes the phone's answer (`{ suite, share, confirm }`, the suite chosen, and eB and its
 * confirmation in hex) and gives the session's keys, `{ clientKey, serverKey }`, or `undefined` when
 * the confirmation doesn't check, the suite isn't one offered, or the answer isn't a valid share and
 * confirmation.
 */
export const openSession = ({
  clientId, pairingKey, offeredSuites, randomBytes,
}) => {
  const scalar = drawScalar(randomBytes);
  const clientShare = writePoint(G.multiply(scalar));
  const nonce = randomBytes(SESSION_NONCE_BYTES);

  const finish = (answer) => {
    if (!offeredSuites.includes(answer?.suite)) return undefined;
    const serverShare = readPoint(answer?.share);
    const confirmation = fromHex(answer?.confirm);
    if (!serverShare || !confirmation) return undefined;

    const session = computeSession({
      clientId,
      pairingKey,
      clientShare,
      serverShare: writePoint(serverShare),
      nonce,
      offeredSuites,
      suite: answer.suite,
      sharedSecret: computeSharedSecret(scalar, serverShare),
    });
    if (!equalBytes(confirmation, session.confirmation)) return undefined;
    return session.keys;
  };

  return { share: toHex(clientShare), nonce: toHex(nonce), finish };
};

/**
 * Accepts a session on the phone, for the app the client id names, with its pairing key, under
 * `suite`, chosen from `offeredSuites`: makes eB, the session's keys and the confirmation. Gives
 * `{ suite, share, confirm, keys }`, or `undefined` when the share or the nonce isn't valid.
 */
export const acceptSession = ({
  clientId, pairingKey, share, nonce, offeredSuites, suite, randomBytes,
}) => {
  const clientShare = readPoint(share);
  const nonceBytes = fromHex(nonce);
  if (!clientShare || nonceBytes?.length !== SESSION_NONCE_BYTES) return undefined;

  const scalar = drawScalar(randomBytes);
  const serverShare = writePoint(G.multiply(scalar));
  const session = computeSession({
    clientId,
    pairingKey,
    clientShare: writePoint(clientShare),
    serverShare,
    nonce: nonceBytes,
    offeredSuites,
    suite,
    sharedSecret: computeSharedSecret(scalar, clientShare),
  });
  return {
    suite,
    share: toHex(serverShare),
    confirm: toHex(session.confirmation),
    keys: session.keys,
  };
};

// ---------------------------------------------------------------------------
// Envelopes: each MCP request and answer, under AES-256-GCM
// ---------------------------------------------------------------------------

const ENVELOPE_NONCE_BYTES = 12;

/** The additional data of a request's envelope. */
export const buildRequestAdditionalData = (sessionId) => `zendo-mcp-request-v1 ${sessionId}`;

/** The additional data of an answer's envelope, which names its request by the request's nonce. */
export const buildResponseAdditionalData = (sessionId, requestNonce) => (
  `zendo-mcp-response-v1 ${sessionId} ${requestNonce}`
);

/** Seals `plaintext` into an envelope, `POST /mcp`'s body: `{ nonce, data }`, both base64url. */
const sealEnvelope = ({
  key, additionalData, plaintext, randomBytes,
}) => {
  const nonce = randomBytes(ENVELOPE_NONCE_BYTES);
  const data = gcm(key, nonce, encodeUtf8(additionalData)).encrypt(encodeUtf8(plaintext));
  return { nonce: toBase64Url(nonce), data: toBase64Url(data) };
};

const openEnvelope = ({ key, additionalData, envelope }) => {
  const nonce = fromBase64Url(envelope?.nonce);
  const data = fromBase64Url(envelope?.data);
  if (nonce?.length !== ENVELOPE_NONCE_BYTES || !data) return undefined;
  try {
    const plaintext = gcm(key, nonce, encodeUtf8(additionalData)).decrypt(data);
    return new TextDecoder().decode(plaintext);
  } catch {
    return undefined;
  }
};

/** Encrypts a JSON-RPC message on the bridge, under kClient, with a fresh nonce. */
export const encryptRequest = ({
  keys, sessionId, plaintext, randomBytes,
}) => sealEnvelope({
  key: keys.clientKey,
  additionalData: buildRequestAdditionalData(sessionId),
  plaintext,
  randomBytes,
});

/**
 * Decrypts a request on the phone. `undefined` when it doesn't decrypt or isn't an envelope. It
 * doesn't know which nonces the session has had.
 */
export const decryptRequest = ({ keys, sessionId, envelope }) => openEnvelope({
  key: keys.clientKey,
  additionalData: buildRequestAdditionalData(sessionId),
  envelope,
});

/**
 * Encrypts the phone's answer to a request, under kServer, with a fresh nonce. `requestNonce` is the
 * request envelope's nonce, as its body had it.
 */
export const encryptResponse = ({
  keys, sessionId, requestNonce, plaintext, randomBytes,
}) => sealEnvelope({
  key: keys.serverKey,
  additionalData: buildResponseAdditionalData(sessionId, requestNonce),
  plaintext,
  randomBytes,
});

/** Decrypts the phone's answer on the bridge. `undefined` when it doesn't decrypt, or answers another request. */
export const decryptResponse = ({
  keys, sessionId, requestNonce, envelope,
}) => openEnvelope({
  key: keys.serverKey,
  additionalData: buildResponseAdditionalData(sessionId, requestNonce),
  envelope,
});
