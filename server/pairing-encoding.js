import crypto from 'node:crypto';

import { bytesToHex, hexToBytes } from '@noble/curves/utils.js';

/*
 * How pairing and sessions write bytes as text. The readers are strict, so every value has exactly
 * one text form: an answer's additional data repeats the request's nonce as text.
 */

/** Gives `length` secure random bytes. */
export const secureRandomBytes = (length) => Uint8Array.from(crypto.randomBytes(length));

/** Writes bytes as lower-case hex. */
export const toHex = (bytes) => bytesToHex(bytes);

/** Reads lower-case hex. `undefined` when it isn't, upper case included. */
export const fromHex = (text) => {
  if (typeof text !== 'string' || !/^(?:[0-9a-f]{2})*$/.test(text)) return undefined;
  return hexToBytes(text);
};

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** The bits one base64url character holds. */
const BITS_PER_CHARACTER = 6;

/** Writes bytes as base64url without padding (RFC 4648, section 5). */
export const toBase64Url = (bytes) => {
  let text = '';
  for (let start = 0; start < bytes.length; start += 3) {
    const group = bytes.subarray(start, start + 3);
    // Up to three bytes make 24 bits, padded with zeros, written as up to four 6-bit characters: one
    // more character than there are bytes.
    const bits = ((group[0] ?? 0) * 2 ** 16) + ((group[1] ?? 0) * 2 ** 8) + (group[2] ?? 0);
    for (let index = 0; index <= group.length; index += 1) {
      const shift = BITS_PER_CHARACTER * (3 - index);
      text += BASE64URL_ALPHABET.charAt(Math.floor(bits / 2 ** shift) % 64);
    }
  }
  return text;
};

/**
 * Reads base64url without padding. `undefined` when it isn't: padding, a character outside the
 * alphabet, a length no bytes give, or bits set past the last byte.
 */
export const fromBase64Url = (text) => {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text)) return undefined;
  // A last group of one character holds 6 bits, less than a byte.
  if (text.length % 4 === 1) return undefined;

  const bytes = [];
  for (let start = 0; start < text.length; start += 4) {
    const group = text.slice(start, start + 4);
    let bits = 0;
    for (let index = 0; index < 4; index += 1) {
      const value = index < group.length ? BASE64URL_ALPHABET.indexOf(group.charAt(index)) : 0;
      bits = (bits * 64) + value;
    }
    const byteCount = group.length - 1;
    const unusedBits = bits % (2 ** (8 * (3 - byteCount)));
    if (unusedBits !== 0) return undefined;
    for (let index = 0; index < byteCount; index += 1) {
      bytes.push(Math.floor(bits / 2 ** (8 * (2 - index))) % 256);
    }
  }
  return Uint8Array.from(bytes);
};

/** The bytes in a pairing request's id, an app's client id or a session's id. */
const ID_BYTES = 16;

/** Makes a new id: 16 random bytes, base64url. */
export const createRandomId = (randomBytes) => toBase64Url(randomBytes(ID_BYTES));

/** Whether `text` is an id as Zendo makes them: 16 bytes, base64url. */
export const isRandomId = (text) => fromBase64Url(text)?.length === ID_BYTES;
