import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  createRandomId, fromHex, isRandomId, secureRandomBytes, toHex,
} from './pairing-encoding.js';
import { isOfferedSuite } from './suites.js';

/*
 * Keeps the app's pairing with Zendo in a file, `pairing.json`, so every copy of the bridge an AI
 * app runs, and every restart, shares it: the client id, pairing key and suite, the pairing request
 * Zendo is still showing a code for, and when the person last denied the app. Each read goes to the file,
 * so a copy sees what another wrote.
 *
 * One copy pairs at a time, the one whose lock is in `pairing.lock`. A copy creates the lock file
 * only when there is none. To replace or remove a lock file, a copy first creates its claim on the
 * content it read, `pairing.lock.<hash>.claim`, then checks the lock file still holds that content.
 */

/** How long a pairing may hold the lock: as long as Zendo shows a code, and a little more. */
const PAIRING_LOCK_MS = 6 * 60 * 1000;

/** How long a claim on the lock file is kept before another copy removes it. */
const LOCK_CLAIM_MS = 10 * 1000;

const PAIRING_KEY_BYTES = 32;

/** What the bridge kept before it paired: removed when the store is made. */
const SIGN_IN_FILES = ['sign-in.json', 'sign-in.lock'];

const isProcessRunning = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * Creates the store in `dir`, made with mode 0700 if it doesn't exist. `files` is the file system
 * it uses, `node:fs` unless a test gives another.
 */
export const createPairingStore = (dir, { now = Date.now, files = fs } = {}) => {
  const statePath = path.join(dir, 'pairing.json');
  const lockPath = path.join(dir, 'pairing.lock');
  // Names this copy's lock, apart from other copies', those in this process included.
  const owner = createRandomId(secureRandomBytes);
  // The lock this copy wrote, as its text, while it holds it.
  let heldLock;

  SIGN_IN_FILES.forEach((name) => files.rmSync(path.join(dir, name), { force: true }));

  const ensureDir = () => files.mkdirSync(dir, { recursive: true, mode: 0o700 });

  /** Reads what's kept, or nothing when there's no file or it can't be read. */
  const read = () => {
    try {
      return JSON.parse(files.readFileSync(statePath, 'utf8'));
    } catch {
      return {};
    }
  };

  /** Changes what's kept, writing the whole file anew, mode 0600, so a reader never sees half of it. */
  const update = (change) => {
    ensureDir();
    const next = { ...read(), ...change };
    Object.keys(next).forEach((key) => {
      if (next[key] === undefined) delete next[key];
    });
    const tempPath = `${statePath}.${process.pid}.tmp`;
    files.writeFileSync(tempPath, JSON.stringify(next, null, 2), { mode: 0o600 });
    files.renameSync(tempPath, statePath);
  };

  /**
   * Reads the pairing, `{ clientId, pairingKey, suite }`, the key as bytes. `undefined` when there's
   * none, or it's under a suite the bridge doesn't offer.
   */
  const readPairing = () => {
    const { clientId, pairingKey, suite } = read();
    const key = fromHex(pairingKey);
    if (!isRandomId(clientId) || key?.length !== PAIRING_KEY_BYTES) return undefined;
    if (!isOfferedSuite(suite)) return undefined;
    return { clientId, pairingKey: key, suite };
  };

  const savePairing = ({ clientId, pairingKey, suite }) => update({
    clientId, pairingKey: toHex(pairingKey), suite,
  });

  /** Reads a file as text. `undefined` when there's none, or it can't be read. */
  const readText = (file) => {
    try {
      return files.readFileSync(file, 'utf8');
    } catch {
      return undefined;
    }
  };

  const readLock = () => readText(lockPath);

  /** Whether the lock `text` is another copy's, which is still running and hasn't run out of time. */
  const isHeldElsewhere = (text) => {
    const lock = parseJson(text);
    return lock?.owner !== owner && isProcessRunning(lock?.pid) && now() - lock.at < PAIRING_LOCK_MS;
  };

  /** Creates the lock file with `text`, unless there is one. Whether it did. */
  const createLock = (text) => {
    try {
      files.writeFileSync(lockPath, text, { mode: 0o600, flag: 'wx' });
      return true;
    } catch (error) {
      if (error.code === 'EEXIST') return false;
      throw error;
    }
  };

  const findClaimPath = (text) => `${lockPath}.${createHash('sha256').update(text).digest('hex').slice(0, 32)}.claim`;

  /** Removes the claim at `claimPath` once it has been kept for `LOCK_CLAIM_MS`. */
  const removeOldClaim = (claimPath) => {
    const claim = parseJson(readText(claimPath));
    if (claim && !(now() - claim.at < LOCK_CLAIM_MS)) files.rmSync(claimPath, { force: true });
  };

  /**
   * Replaces the lock file holding `seen` with `next`, or removes it when `next` is undefined.
   * Changes nothing, and gives false, when another copy holds the claim on `seen`, or the lock file
   * no longer holds it.
   */
  const replaceLock = (seen, next) => {
    const claimPath = findClaimPath(seen);
    try {
      files.writeFileSync(claimPath, JSON.stringify({ at: now() }), { mode: 0o600, flag: 'wx' });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      removeOldClaim(claimPath);
      return false;
    }
    try {
      if (readLock() !== seen) return false;
      if (next === undefined) {
        files.rmSync(lockPath, { force: true });
      } else {
        const tempPath = `${lockPath}.${owner}.tmp`;
        files.writeFileSync(tempPath, next, { mode: 0o600 });
        files.renameSync(tempPath, lockPath);
      }
      return true;
    } finally {
      files.rmSync(claimPath, { force: true });
    }
  };

  /** Whether another copy is pairing now: it holds the lock, is still running, and hasn't run out of time. */
  const isLockedElsewhere = () => {
    const text = readLock();
    return text !== undefined && isHeldElsewhere(text);
  };

  /**
   * Takes the lock on pairing, so one copy pairs at a time. False when another copy that's still
   * running holds it, or takes it first. A lock whose copy has stopped, or that has run out of time,
   * is taken over.
   */
  const takePairingLock = () => {
    ensureDir();
    const lock = JSON.stringify({ pid: process.pid, owner, at: now() });
    const seen = readLock();
    const isTaken = seen === undefined ? createLock(lock) : !isHeldElsewhere(seen) && replaceLock(seen, lock);
    if (isTaken) heldLock = lock;
    return isTaken;
  };

  /** Releases this copy's lock, if it holds it. */
  const releasePairingLock = () => {
    if (heldLock === undefined) return;
    const lock = heldLock;
    heldLock = undefined;
    try {
      replaceLock(lock, undefined);
    } catch {
      // The next copy takes it over once this one has stopped.
    }
  };

  return {
    read, update, readPairing, savePairing, takePairingLock, releasePairingLock, isLockedElsewhere,
  };
};
