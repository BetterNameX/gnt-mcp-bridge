/*
 * The code Zendo shows on the phone or tablet, which the person types on the computer to pair an
 * app.
 */

/** The upper-case half of the base58 alphabet: no 0, O or I. */
export const PAIRING_CODE_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export const PAIRING_CODE_LENGTH = 6;

/**
 * The largest multiple of the alphabet's length a byte can hold. A byte at or above it is drawn
 * again, so that `byte % alphabet length` makes every character equally likely.
 */
const UNBIASED_BYTE_LIMIT = Math.floor(256 / PAIRING_CODE_ALPHABET.length) * PAIRING_CODE_ALPHABET.length;

/** Makes a new code, as Zendo does: 6 characters from the alphabet, each drawn from one random byte. */
export const createPairingCode = (randomBytes) => {
  let code = '';
  while (code.length < PAIRING_CODE_LENGTH) {
    const [byte] = randomBytes(1);
    if (byte < UNBIASED_BYTE_LIMIT) {
      code += PAIRING_CODE_ALPHABET.charAt(byte % PAIRING_CODE_ALPHABET.length);
    }
  }
  return code;
};

/**
 * Turns what a person typed into the code it stands for: whitespace and hyphens dropped, and ASCII
 * letters in upper case. Only ASCII, so no letter elsewhere becomes one of the code's (`ß` would
 * become `SS`). It doesn't check the result: `isValidPairingCode` does.
 */
export const normalisePairingCode = (typed) => typed
  .replace(/[\s-]/g, '')
  .replace(/[a-z]/g, (letter) => letter.toUpperCase());

/** Whether `code` is a code as Zendo makes them: 6 characters, every one in the alphabet. */
export const isValidPairingCode = (code) => {
  if (code.length !== PAIRING_CODE_LENGTH) return false;
  return Array.from(code).every((character) => PAIRING_CODE_ALPHABET.includes(character));
};
