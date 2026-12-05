/*
 * The cipher suites pairing and sessions can run under. The bridge offers the ones it has, in its
 * order of preference, on `POST /pair` and `POST /session`, and Zendo answers with the one they run
 * under, which must be one offered.
 */

/** A cipher suite, by its id on the wire. */
export const CipherSuite = Object.freeze({
  /** SPAKE2+ on P-256 with SHA-256, HKDF-SHA-256 and HMAC-SHA-256; ECDH on P-256; AES-256-GCM. */
  P256Sha256Aes256Gcm: 1,
});

/** The suites the bridge offers, in its order of preference. */
export const OFFERED_SUITES = Object.freeze([CipherSuite.P256Sha256Aes256Gcm]);

/** Whether `suite` is one the bridge offers. */
export const isOfferedSuite = (suite) => OFFERED_SUITES.includes(suite);
