import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import fs from 'node:fs';

import { p256 } from '@noble/curves/nist.js';
import { sha256 } from '@noble/hashes/sha2.js';

import {
  PAIRING_CODE_ALPHABET, createPairingCode, isValidPairingCode, normalisePairingCode,
} from '../server/pairing-code.js';
import {
  acceptSession,
  buildRequestAdditionalData,
  buildResponseAdditionalData,
  buildSessionTranscript,
  computeServerConfirmation,
  createPairingProver,
  createPairingVerifier,
  decryptRequest,
  decryptResponse,
  derivePairingKey,
  deriveSessionKeys,
  deriveSpake2PlusKeys,
  deriveW0AndW1,
  encryptRequest,
  encryptResponse,
  isSuiteId,
  openSession,
  writeProverIdentity,
} from '../server/pairing-crypto.js';
import {
  createRandomId, fromBase64Url, fromHex, isRandomId, secureRandomBytes, toBase64Url, toHex,
} from '../server/pairing-encoding.js';

const vectors = JSON.parse(fs.readFileSync(new URL('./fixtures/mcp-pairing-vectors.json', import.meta.url), 'utf8'));

/** The bridge offering suite 1, and the phone choosing it. */
const SUITE_CHOICE = { offeredSuites: [1], suite: 1 };

/** The pairing request both ends bind, as the bridge sent it and the phone received it. */
const IDENTITY = { pairingId: 'n2xQd8bW1yRk0pTfVz3sAg', appName: 'Claude Code', appVersion: '2.1.3' };

const readHex = (text) => {
  const bytes = fromHex(text);
  assert.ok(bytes, `Not lower-case hex: ${text}`);
  return bytes;
};

const readBase64Url = (text) => {
  const bytes = fromBase64Url(text);
  assert.ok(bytes, `Not base64url: ${text}`);
  return bytes;
};

/** Gives back the bytes it's made with, in order, as each draw asks for them: the vectors' fixed "random" values. */
const createFixedRandomBytes = (...values) => {
  const stream = Uint8Array.from(values.flatMap((value) => Array.from(value)));
  let position = 0;
  return (length) => {
    assert.ok(position + length <= stream.length, 'Drew more random bytes than the test gave');
    const bytes = stream.slice(position, position + length);
    position += length;
    return bytes;
  };
};

const writeScalar = (scalar) => scalar.toString(16).padStart(64, '0');

const readVectorSessionKeys = () => ({
  clientKey: readHex(vectors.session.kClient),
  serverKey: readHex(vectors.session.kServer),
});

/**
 * Pairs a bridge and a phone that both have `code`, each told the suites it was, and gives both ends'
 * pairing keys: the bridge's `undefined` when the phone's confirmation doesn't check.
 */
const pair = (code, {
  bridgeSuites = SUITE_CHOICE, phoneSuites = SUITE_CHOICE, bridgeIdentity = IDENTITY, phoneIdentity = IDENTITY,
} = {}) => {
  const prover = createPairingProver({
    code, identity: bridgeIdentity, ...bridgeSuites, randomBytes: secureRandomBytes,
  });
  const verifier = createPairingVerifier({
    code, identity: phoneIdentity, ...phoneSuites, randomBytes: secureRandomBytes,
  });
  const answer = verifier.answerShare(prover.share);
  assert.ok(answer);
  const result = prover.finish(answer);
  if (!result) return { bridgePairingKey: undefined, phonePairingKey: undefined };
  return { bridgePairingKey: result.pairingKey, phonePairingKey: verifier.checkConfirmation(result.confirm) };
};

/**
 * Opens a session between a bridge and a phone holding the same pairing key, the bridge offering
 * `offeredSuites` and the phone told it offered `phoneSuites.offeredSuites`, and gives both ends' keys.
 */
const openTestSession = ({ offeredSuites = SUITE_CHOICE.offeredSuites, phoneSuites = SUITE_CHOICE } = {}) => {
  const pairingKey = secureRandomBytes(32);
  const clientId = createRandomId(secureRandomBytes);
  const opening = openSession({
    clientId, pairingKey, offeredSuites, randomBytes: secureRandomBytes,
  });
  const accepted = acceptSession({
    clientId, pairingKey, share: opening.share, nonce: opening.nonce, ...phoneSuites, randomBytes: secureRandomBytes,
  });
  assert.ok(accepted);
  return { bridgeKeys: opening.finish(accepted), phoneKeys: accepted.keys };
};

/** The envelope with the first byte of its ciphertext changed. */
const tamperWith = (envelope) => {
  const data = readBase64Url(envelope.data);
  data[0] = (data[0] + 1) % 256;
  return { ...envelope, data: toBase64Url(data) };
};

describe('the pairing code', () => {
  it('makes the vectors\' code from their random bytes, drawing again at 231 and above', () => {
    const code = createPairingCode(createFixedRandomBytes(readHex(vectors.code.randomBytes)));
    assert.equal(code, vectors.code.code);
  });

  it('draws every character of the alphabet equally often from the bytes it keeps', () => {
    // Every byte value twice over: 0 to 230 are kept, 462 bytes, which make 77 codes.
    const everyByteTwice = Array.from({ length: 512 }, (_, index) => index % 256);
    const draw = createFixedRandomBytes(Uint8Array.from(everyByteTwice));
    const codes = Array.from({ length: 77 }, () => createPairingCode(draw));

    const counts = new Map();
    Array.from(codes.join('')).forEach((character) => counts.set(character, (counts.get(character) ?? 0) + 1));
    assert.deepEqual([...counts.keys()].sort(), Array.from(PAIRING_CODE_ALPHABET).sort());
    assert.ok([...counts.values()].every((count) => count === 14));
  });

  it('makes codes of 6 characters from the alphabet only', () => {
    for (let round = 0; round < 1000; round += 1) {
      const code = createPairingCode(secureRandomBytes);
      assert.equal(code.length, 6);
      assert.ok(isValidPairingCode(code), code);
    }
  });

  it('turns what a person typed into the code, ignoring case, whitespace and hyphens', () => {
    assert.equal(normalisePairingCode(vectors.code.typed), vectors.code.code);
    assert.equal(normalisePairingCode(' K7R-4XM '), 'K7R4XM');
    assert.equal(normalisePairingCode('k-7-r 4 x-m'), 'K7R4XM');
    assert.equal(normalisePairingCode('\tk7r\u00a04xm\n'), 'K7R4XM');
  });

  it('upper-cases ASCII letters only, so no other letter turns into the code\'s', () => {
    assert.equal(normalisePairingCode('ßk7r4'), 'ßK7R4');
    assert.equal(isValidPairingCode(normalisePairingCode('ßk7r4')), false);
  });

  it('takes only 6 characters from the alphabet', () => {
    assert.equal(isValidPairingCode('K7R4XM'), true);
    assert.equal(isValidPairingCode('K7R4XL'), true);
    assert.equal(isValidPairingCode('K7R4X0'), false);
    assert.equal(isValidPairingCode('K7R4XO'), false);
    assert.equal(isValidPairingCode('K7R4XI'), false);
    assert.equal(isValidPairingCode('k7r4xm'), false);
    assert.equal(isValidPairingCode('K7R4X'), false);
    assert.equal(isValidPairingCode('K7R4XMM'), false);
    assert.equal(isValidPairingCode('K7R 4XM'), false);
  });
});

describe('hex and base64url', () => {
  it('writes and reads base64url without padding, as Node does', () => {
    for (let length = 0; length < 40; length += 1) {
      const bytes = secureRandomBytes(length);
      const text = toBase64Url(bytes);
      assert.equal(text, Buffer.from(bytes).toString('base64url'));
      assert.deepEqual(fromBase64Url(text), bytes);
    }
  });

  it('reads only base64url as it\'s written, so every value has one text form', () => {
    assert.deepEqual(fromBase64Url('-_8'), Uint8Array.of(0xfb, 0xff));
    assert.equal(fromBase64Url('AA=='), undefined);
    assert.equal(fromBase64Url('+/8'), undefined);
    assert.equal(fromBase64Url('AAAAA'), undefined);
    assert.equal(fromBase64Url('AB'), undefined);
    assert.equal(fromBase64Url('AAB'), undefined);
    assert.equal(fromBase64Url(undefined), undefined);
  });

  it('writes and reads lower-case hex only', () => {
    assert.equal(toHex(Uint8Array.of(0x0a, 0xff)), '0aff');
    assert.deepEqual(fromHex('0aff'), Uint8Array.of(0x0a, 0xff));
    assert.equal(fromHex('0AFF'), undefined);
    assert.equal(fromHex('0af'), undefined);
    assert.equal(fromHex('0x0a'), undefined);
    assert.equal(fromHex(undefined), undefined);
  });

  it('makes ids of 16 random bytes, base64url', () => {
    const id = createRandomId(secureRandomBytes);
    assert.equal(id.length, 22);
    assert.equal(fromBase64Url(id)?.length, 16);
    assert.equal(isRandomId(id), true);
    assert.equal(isRandomId(`${id}A`), false);
    assert.equal(isRandomId(vectors.session.sessionId), true);
  });
});

describe('pairing, against the vectors', () => {
  const { pairing } = vectors;
  const vectorIdentity = { pairingId: pairing.pairingId, appName: pairing.appName, appVersion: pairing.appVersion };

  it('writes the prover\'s identity from the request\'s id and the app\'s name and version', () => {
    assert.equal(toHex(writeProverIdentity(vectorIdentity)), pairing.proverIdentity);
  });

  it('derives w0 and w1 from the code', () => {
    const { w0, w1 } = deriveW0AndW1(vectors.code.code);
    assert.equal(writeScalar(w0), pairing.w0);
    assert.equal(writeScalar(w1), pairing.w1);
  });

  it('builds the transcript and derives Ke, KcA, KcB and the pairing key from the shares, Z and V', () => {
    const keys = deriveSpake2PlusKeys({
      proverIdentity: readHex(pairing.proverIdentity),
      pA: readHex(pairing.pA),
      pB: readHex(pairing.pB),
      Z: readHex(pairing.Z),
      V: readHex(pairing.V),
      w0: deriveW0AndW1(vectors.code.code).w0,
      offeredSuites: pairing.suites,
      suite: pairing.suite,
    });
    assert.equal(toHex(keys.transcript), pairing.transcript);
    assert.equal(toHex(keys.sharedKey), pairing.Ke);
    assert.equal(toHex(keys.proverConfirmationKey), pairing.KcA);
    assert.equal(toHex(keys.verifierConfirmationKey), pairing.KcB);
    assert.equal(toHex(derivePairingKey(keys.sharedKey)), pairing.pairingKey);
  });

  it('runs the exchange to the same shares, confirmations and pairing key', () => {
    const { code } = vectors.code;
    const suiteChoice = { offeredSuites: pairing.suites, suite: pairing.suite };
    const prover = createPairingProver({
      code, identity: vectorIdentity, ...suiteChoice, randomBytes: createFixedRandomBytes(readHex(pairing.x)),
    });
    assert.equal(prover.share, pairing.pA);

    const verifier = createPairingVerifier({
      code, identity: vectorIdentity, ...suiteChoice, randomBytes: createFixedRandomBytes(readHex(pairing.y)),
    });
    const answer = verifier.answerShare(pairing.pA);
    assert.deepEqual(answer, { share: pairing.pB, confirm: pairing.confirmV });

    const result = prover.finish({ share: pairing.pB, confirm: pairing.confirmV });
    assert.equal(result?.confirm, pairing.confirmP);
    assert.equal(result && toHex(result.pairingKey), pairing.pairingKey);

    const phonePairingKey = verifier.checkConfirmation(pairing.confirmP);
    assert.equal(phonePairingKey && toHex(phonePairingKey), pairing.pairingKey);
  });
});

describe('pairing', () => {
  it('gives the bridge and the phone the same pairing key when the code is right', () => {
    const { bridgePairingKey, phonePairingKey } = pair(createPairingCode(secureRandomBytes));
    assert.equal(bridgePairingKey?.length, 32);
    assert.deepEqual(phonePairingKey, bridgePairingKey);
  });

  it('fails the phone\'s confirmation on the bridge when the code is wrong', () => {
    const prover = createPairingProver({ code: 'K7R4XN', identity: IDENTITY, ...SUITE_CHOICE, randomBytes: secureRandomBytes });
    const verifier = createPairingVerifier({ code: 'K7R4XM', identity: IDENTITY, ...SUITE_CHOICE, randomBytes: secureRandomBytes });
    const answer = verifier.answerShare(prover.share);
    assert.ok(answer);
    assert.equal(prover.finish(answer), undefined);
  });

  it('fails a confirmation on the phone that comes from an exchange with a wrong code', () => {
    const wrongProver = createPairingProver({ code: 'K7R4XN', identity: IDENTITY, ...SUITE_CHOICE, randomBytes: secureRandomBytes });
    const wrongVerifier = createPairingVerifier({ code: 'K7R4XN', identity: IDENTITY, ...SUITE_CHOICE, randomBytes: secureRandomBytes });
    const wrongAnswer = wrongVerifier.answerShare(wrongProver.share);
    assert.ok(wrongAnswer);
    const wrongResult = wrongProver.finish(wrongAnswer);
    assert.ok(wrongResult);

    const verifier = createPairingVerifier({ code: 'K7R4XM', identity: IDENTITY, ...SUITE_CHOICE, randomBytes: secureRandomBytes });
    assert.ok(verifier.answerShare(wrongProver.share));
    assert.equal(verifier.checkConfirmation(wrongResult.confirm), undefined);
  });

  it('checks a confirmation against the latest share only', () => {
    const code = 'K7R4XM';
    const verifier = createPairingVerifier({ code, identity: IDENTITY, ...SUITE_CHOICE, randomBytes: secureRandomBytes });
    const firstProver = createPairingProver({ code, identity: IDENTITY, ...SUITE_CHOICE, randomBytes: secureRandomBytes });
    const firstAnswer = verifier.answerShare(firstProver.share);
    assert.ok(firstAnswer);
    const firstResult = firstProver.finish(firstAnswer);
    assert.ok(firstResult);

    const secondProver = createPairingProver({ code, identity: IDENTITY, ...SUITE_CHOICE, randomBytes: secureRandomBytes });
    assert.ok(verifier.answerShare(secondProver.share));
    assert.equal(verifier.checkConfirmation(firstResult.confirm), undefined);
  });

  it('checks each exchange once, so the right confirmation after a wrong one fails', () => {
    const code = 'K7R4XM';
    const verifier = createPairingVerifier({ code, identity: IDENTITY, ...SUITE_CHOICE, randomBytes: secureRandomBytes });
    const prover = createPairingProver({ code, identity: IDENTITY, ...SUITE_CHOICE, randomBytes: secureRandomBytes });
    const answer = verifier.answerShare(prover.share);
    assert.ok(answer);
    const result = prover.finish(answer);
    assert.ok(result);

    assert.equal(verifier.checkConfirmation(toHex(secureRandomBytes(32))), undefined);
    assert.equal(verifier.checkConfirmation(result.confirm), undefined);
  });

  it('refuses a share that isn\'t an uncompressed point on the curve', () => {
    const verifier = createPairingVerifier({ code: 'K7R4XM', identity: IDENTITY, ...SUITE_CHOICE, randomBytes: secureRandomBytes });
    const point = p256.Point.fromHex(vectors.pairing.pA);
    assert.equal(verifier.answerShare(toHex(point.toBytes(true))), undefined);
    assert.equal(verifier.answerShare(`04${'00'.repeat(64)}`), undefined);
    assert.equal(verifier.answerShare(vectors.pairing.pA.toUpperCase()), undefined);
    assert.equal(verifier.answerShare(''), undefined);
    assert.equal(verifier.checkConfirmation(vectors.pairing.confirmP), undefined);
  });

  it('refuses a share that is only the code\'s blinding', () => {
    // RFC 9382's M for P-256.
    const M = p256.Point.fromHex('02886e2f97ace46e55ba9dd7242579f2993b64e16ef3dcab95afd497333d8fa12f');
    const { w0 } = deriveW0AndW1('K7R4XM');
    const verifier = createPairingVerifier({ code: 'K7R4XM', identity: IDENTITY, ...SUITE_CHOICE, randomBytes: secureRandomBytes });
    assert.equal(verifier.answerShare(toHex(M.multiply(w0).toBytes(false))), undefined);
  });

  it('refuses an answer on the bridge that isn\'t a share and a confirmation', () => {
    const prover = createPairingProver({ code: 'K7R4XM', identity: IDENTITY, ...SUITE_CHOICE, randomBytes: secureRandomBytes });
    assert.equal(prover.finish({ share: vectors.pairing.pB }), undefined);
    assert.equal(prover.finish({ share: 'not hex', confirm: vectors.pairing.confirmV }), undefined);
    assert.equal(prover.finish(undefined), undefined);
  });

  it('refuses to start from anything but a valid code', () => {
    assert.throws(() => createPairingProver({ code: 'k7r4xm', identity: IDENTITY, ...SUITE_CHOICE, randomBytes: secureRandomBytes }));
    assert.throws(() => createPairingVerifier({ code: 'K7R 4XM', identity: IDENTITY, ...SUITE_CHOICE, randomBytes: secureRandomBytes }));
  });

  it('pairs under any suites offered, as long as both ends were told the same', () => {
    const suites = { offeredSuites: [9, 2, 1], suite: 2 };
    const { bridgePairingKey, phonePairingKey } = pair('K7R4XM', { bridgeSuites: suites, phoneSuites: suites });
    assert.ok(bridgePairingKey);
    assert.deepEqual(phonePairingKey, bridgePairingKey);
  });

  it('fails the phone\'s confirmation on the bridge when the ends were told other suites, or another order', () => {
    const bridgeSuites = { offeredSuites: [1, 2], suite: 1 };
    const toldOtherwise = [
      { offeredSuites: [2, 1], suite: 1 },
      { offeredSuites: [1, 2], suite: 2 },
      { offeredSuites: [1], suite: 1 },
      { offeredSuites: [1, 2, 3], suite: 1 },
    ];
    toldOtherwise.forEach((phoneSuites) => {
      const { bridgePairingKey } = pair('K7R4XM', { bridgeSuites, phoneSuites });
      assert.equal(bridgePairingKey, undefined, JSON.stringify(phoneSuites));
    });
  });

  it('fails the phone\'s confirmation on the bridge when the ends disagree on the request or the app', () => {
    const changed = [
      { ...IDENTITY, pairingId: 'AAAAAAAAAAAAAAAAAAAAAA' },
      { ...IDENTITY, appName: 'Cursor' },
      { ...IDENTITY, appName: 'Claude  Code' },
      { ...IDENTITY, appVersion: '2.1.4' },
      { ...IDENTITY, appVersion: undefined },
    ];
    changed.forEach((phoneIdentity) => {
      const { bridgePairingKey } = pair('K7R4XM', { phoneIdentity });
      assert.equal(bridgePairingKey, undefined, JSON.stringify(phoneIdentity));
    });
  });

  it('writes each part of the prover\'s identity as its UTF-8 length in 4 bytes, then its UTF-8 bytes', () => {
    const identity = writeProverIdentity({ pairingId: 'a', appName: 'Café', appVersion: undefined });
    assert.equal(toHex(identity), ['00000001', '61', '00000005', '436166c3a9', '00000000'].join(''));
  });

  it('builds the transcript with each suite id as one byte, and refuses an id that isn\'t 1 to 255', () => {
    const points = {
      proverIdentity: writeProverIdentity(IDENTITY),
      pA: readHex(vectors.pairing.pA),
      pB: readHex(vectors.pairing.pB),
      Z: readHex(vectors.pairing.Z),
      V: readHex(vectors.pairing.V),
      w0: deriveW0AndW1('K7R4XM').w0,
    };
    const { transcript } = deriveSpake2PlusKeys({ ...points, offeredSuites: [255, 1], suite: 255 });
    // After w0: the suites offered, then the one chosen, each length-prefixed with 8 bytes.
    assert.equal(toHex(transcript.slice(-19)), '0000000000000002ff010000000000000001ff');

    [0, 256, 1.5, -1, Number.NaN, '1'].forEach((id) => {
      assert.throws(() => deriveSpake2PlusKeys({ ...points, offeredSuites: [id], suite: 1 }), String(id));
      assert.throws(() => deriveSpake2PlusKeys({ ...points, offeredSuites: [1], suite: id }), String(id));
    });
  });
});

describe('suite ids', () => {
  it('are whole numbers from 1 to 255', () => {
    [1, 2, 255].forEach((id) => assert.equal(isSuiteId(id), true, String(id)));
    [0, 256, 1.5, -1, Number.NaN, '1', undefined, null].forEach((id) => assert.equal(isSuiteId(id), false, String(id)));
  });
});

describe('sessions, against the vectors', () => {
  const { session } = vectors;
  const pairingKey = readHex(vectors.pairing.pairingKey);

  it('opens with eA and the nonce from their fixed scalar and bytes', () => {
    const opening = openSession({
      clientId: session.clientId,
      pairingKey,
      offeredSuites: session.suites,
      randomBytes: createFixedRandomBytes(readHex(session.eAScalar), readHex(session.nonce)),
    });
    assert.equal(opening.share, session.eA);
    assert.equal(opening.nonce, session.nonce);
    const answer = { suite: session.suite, share: session.eB, confirm: session.confirm };
    assert.deepEqual(opening.finish(answer), readVectorSessionKeys());
  });

  it('accepts with eB, the confirmation and the session\'s keys', () => {
    const accepted = acceptSession({
      clientId: session.clientId,
      pairingKey,
      share: session.eA,
      nonce: session.nonce,
      offeredSuites: session.suites,
      suite: session.suite,
      randomBytes: createFixedRandomBytes(readHex(session.eBScalar)),
    });
    assert.deepEqual(accepted, {
      suite: session.suite, share: session.eB, confirm: session.confirm, keys: readVectorSessionKeys(),
    });
  });

  it('builds the transcript and th, and derives the keys and the confirmation from z', () => {
    const transcript = buildSessionTranscript({
      clientId: session.clientId,
      clientShare: readHex(session.eA),
      serverShare: readHex(session.eB),
      nonce: readHex(session.nonce),
      offeredSuites: session.suites,
      suite: session.suite,
    });
    assert.equal(toHex(transcript), session.transcript);
    assert.equal(toHex(sha256(transcript)), session.th);

    const keys = deriveSessionKeys({
      sharedSecret: readHex(session.z),
      pairingKey,
      transcriptHash: readHex(session.th),
    });
    assert.equal(toHex(keys.clientKey), session.kClient);
    assert.equal(toHex(keys.serverKey), session.kServer);
    assert.equal(toHex(keys.confirmationKey), session.kConfirm);

    const confirmation = computeServerConfirmation({
      confirmationKey: keys.confirmationKey,
      transcriptHash: readHex(session.th),
    });
    assert.equal(toHex(confirmation), session.confirm);
  });
});

describe('sessions', () => {
  it('gives the bridge and the phone the same keys', () => {
    const { bridgeKeys, phoneKeys } = openTestSession();
    assert.ok(bridgeKeys);
    assert.deepEqual(bridgeKeys, phoneKeys);
    assert.notDeepEqual(bridgeKeys.clientKey, bridgeKeys.serverKey);
  });

  it('fails the confirmation on the bridge when the phone doesn\'t hold the pairing key', () => {
    const clientId = createRandomId(secureRandomBytes);
    const opening = openSession({
      clientId, pairingKey: secureRandomBytes(32), offeredSuites: [1], randomBytes: secureRandomBytes,
    });
    const accepted = acceptSession({
      clientId,
      pairingKey: secureRandomBytes(32),
      share: opening.share,
      nonce: opening.nonce,
      ...SUITE_CHOICE,
      randomBytes: secureRandomBytes,
    });
    assert.ok(accepted);
    assert.equal(opening.finish(accepted), undefined);
  });

  it('fails the confirmation on the bridge when the phone accepted another client id', () => {
    const pairingKey = secureRandomBytes(32);
    const opening = openSession({
      clientId: 'bridge-client', pairingKey, offeredSuites: [1], randomBytes: secureRandomBytes,
    });
    const accepted = acceptSession({
      clientId: 'another-client',
      pairingKey,
      share: opening.share,
      nonce: opening.nonce,
      ...SUITE_CHOICE,
      randomBytes: secureRandomBytes,
    });
    assert.ok(accepted);
    assert.equal(opening.finish(accepted), undefined);
  });

  it('runs under any suite offered, as long as both ends were told the same', () => {
    const { bridgeKeys, phoneKeys } = openTestSession({
      offeredSuites: [9, 2, 1], phoneSuites: { offeredSuites: [9, 2, 1], suite: 2 },
    });
    assert.ok(bridgeKeys);
    assert.deepEqual(bridgeKeys, phoneKeys);
  });

  it('fails on the bridge when the phone was told other suites, or answers one the bridge didn\'t offer', () => {
    const toldOtherwise = openTestSession({ offeredSuites: [1], phoneSuites: { offeredSuites: [2, 1], suite: 1 } });
    assert.equal(toldOtherwise.bridgeKeys, undefined);
    const reordered = openTestSession({ offeredSuites: [1, 2], phoneSuites: { offeredSuites: [2, 1], suite: 1 } });
    assert.equal(reordered.bridgeKeys, undefined);
    const notOffered = openTestSession({ offeredSuites: [1], phoneSuites: { offeredSuites: [1], suite: 2 } });
    assert.equal(notOffered.bridgeKeys, undefined);
  });

  it('refuses a share or a nonce that isn\'t valid', () => {
    const pairingKey = readHex(vectors.pairing.pairingKey);
    const { clientId, eA, nonce } = vectors.session;
    const accept = (share, sessionNonce) => acceptSession({
      clientId, pairingKey, share, nonce: sessionNonce, ...SUITE_CHOICE, randomBytes: secureRandomBytes,
    });
    assert.ok(accept(eA, nonce));
    assert.equal(accept(`04${'00'.repeat(64)}`, nonce), undefined);
    assert.equal(accept(eA, nonce.slice(2)), undefined);
    assert.equal(accept(eA, nonce.toUpperCase()), undefined);
  });
});

describe('envelopes, against the vectors', () => {
  const { session, request, response } = vectors;
  const keys = readVectorSessionKeys();

  it('builds the additional data for a request and its answer', () => {
    assert.equal(buildRequestAdditionalData(session.sessionId), request.additionalData);
    assert.equal(buildResponseAdditionalData(session.sessionId, request.nonce), response.additionalData);
  });

  it('encrypts the request and the answer to the same bytes', () => {
    const encryptedRequest = encryptRequest({
      keys,
      sessionId: session.sessionId,
      plaintext: request.plaintext,
      randomBytes: createFixedRandomBytes(readBase64Url(request.nonce)),
    });
    assert.deepEqual(encryptedRequest, { nonce: request.nonce, data: request.data });

    const encryptedResponse = encryptResponse({
      keys,
      sessionId: session.sessionId,
      requestNonce: request.nonce,
      plaintext: response.plaintext,
      randomBytes: createFixedRandomBytes(readBase64Url(response.nonce)),
    });
    assert.deepEqual(encryptedResponse, { nonce: response.nonce, data: response.data });
  });

  it('decrypts the request and the answer', () => {
    assert.equal(decryptRequest({ keys, sessionId: session.sessionId, envelope: request }), request.plaintext);
    assert.equal(
      decryptResponse({
        keys, sessionId: session.sessionId, requestNonce: request.nonce, envelope: response,
      }),
      response.plaintext,
    );
  });
});

describe('envelopes', () => {
  const { bridgeKeys, phoneKeys } = openTestSession();
  const sessionId = createRandomId(secureRandomBytes);
  const message = '{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"read_property"}}';

  it('carries a request from the bridge to the phone, and its answer back', () => {
    const request = encryptRequest({
      keys: bridgeKeys, sessionId, plaintext: message, randomBytes: secureRandomBytes,
    });
    assert.equal(decryptRequest({ keys: phoneKeys, sessionId, envelope: request }), message);

    const answer = encryptResponse({
      keys: phoneKeys, sessionId, requestNonce: request.nonce, plaintext: '[]', randomBytes: secureRandomBytes,
    });
    assert.equal(decryptResponse({
      keys: bridgeKeys, sessionId, requestNonce: request.nonce, envelope: answer,
    }), '[]');
  });

  it('refuses a ciphertext that was changed', () => {
    const request = encryptRequest({
      keys: bridgeKeys, sessionId, plaintext: message, randomBytes: secureRandomBytes,
    });
    assert.equal(decryptRequest({ keys: phoneKeys, sessionId, envelope: tamperWith(request) }), undefined);
  });

  it('refuses a request for another session, and an answer to another request', () => {
    const request = encryptRequest({
      keys: bridgeKeys, sessionId, plaintext: message, randomBytes: secureRandomBytes,
    });
    const otherSessionId = createRandomId(secureRandomBytes);
    assert.equal(decryptRequest({ keys: phoneKeys, sessionId: otherSessionId, envelope: request }), undefined);

    const answer = encryptResponse({
      keys: phoneKeys, sessionId, requestNonce: request.nonce, plaintext: '[]', randomBytes: secureRandomBytes,
    });
    const otherRequestNonce = toBase64Url(secureRandomBytes(12));
    assert.equal(decryptResponse({
      keys: bridgeKeys, sessionId, requestNonce: otherRequestNonce, envelope: answer,
    }), undefined);
  });

  it('refuses an answer encrypted under the request key, and a request sent back as an answer', () => {
    const swappedKeys = { clientKey: phoneKeys.serverKey, serverKey: phoneKeys.clientKey };
    const requestNonce = toBase64Url(secureRandomBytes(12));
    const answerUnderRequestKey = encryptResponse({
      keys: swappedKeys, sessionId, requestNonce, plaintext: '[]', randomBytes: secureRandomBytes,
    });
    assert.equal(decryptResponse({
      keys: bridgeKeys, sessionId, requestNonce, envelope: answerUnderRequestKey,
    }), undefined);

    const request = encryptRequest({
      keys: bridgeKeys, sessionId, plaintext: message, randomBytes: secureRandomBytes,
    });
    assert.equal(decryptResponse({
      keys: bridgeKeys, sessionId, requestNonce: request.nonce, envelope: request,
    }), undefined);
  });

  it('refuses an envelope whose nonce or data isn\'t base64url of the right length', () => {
    const request = encryptRequest({
      keys: bridgeKeys, sessionId, plaintext: message, randomBytes: secureRandomBytes,
    });
    const decrypt = (envelope) => decryptRequest({ keys: phoneKeys, sessionId, envelope });
    assert.equal(decrypt({ ...request, nonce: toBase64Url(secureRandomBytes(11)) }), undefined);
    assert.equal(decrypt({ ...request, nonce: `${request.nonce}=` }), undefined);
    assert.equal(decrypt({ ...request, data: `${request.data}=` }), undefined);
    assert.equal(decrypt({ ...request, data: '' }), undefined);
    assert.equal(decrypt(undefined), undefined);
  });
});
