import fs from 'node:fs';
import path from 'node:path';

/*
 * Keeps the sign-in to Zendo in a file, so every copy of the extension Claude Desktop runs, and every
 * restart, shares it: the client registration, the tokens and the code verifier of a sign-in under
 * way. Each read goes to the file, so a copy sees what another wrote.
 */

/** How long a sign-in may hold the lock: as long as Zendo waits for the person, and a little more. */
const SIGN_IN_LOCK_MS = 6 * 60 * 1000;

const isProcessRunning = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

/** Creates the store in `dir`, made if it doesn't exist. */
export const createSignInStore = (dir, { now = Date.now } = {}) => {
  const statePath = path.join(dir, 'sign-in.json');
  const lockPath = path.join(dir, 'sign-in.lock');

  const ensureDir = () => fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  /** Reads what's kept, or nothing when there's no file or it can't be read. */
  const read = () => {
    try {
      return JSON.parse(fs.readFileSync(statePath, 'utf8'));
    } catch {
      return {};
    }
  };

  /** Changes what's kept, writing the whole file anew so a reader never sees half of it. */
  const update = (change) => {
    ensureDir();
    const next = { ...read(), ...change };
    Object.keys(next).forEach((key) => {
      if (next[key] === undefined) delete next[key];
    });
    const tempPath = `${statePath}.${process.pid}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(next, null, 2), { mode: 0o600 });
    fs.renameSync(tempPath, statePath);
  };

  /** Whether another copy is signing in now: it holds the lock, is still running, and hasn't run out of time. */
  const isLockedElsewhere = () => {
    try {
      const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      return lock.pid !== process.pid && isProcessRunning(lock.pid) && now() - lock.at < SIGN_IN_LOCK_MS;
    } catch {
      return false;
    }
  };

  /**
   * Takes the sign-in lock, so one copy signs in at a time. False when another copy holds it. A lock
   * whose copy has stopped, or that has run out of time, is taken over.
   */
  /** Takes the lock on signing in, unless another copy that's still running has it. */
  const takeSignInLock = () => {
    ensureDir();
    const lock = JSON.stringify({ pid: process.pid, at: now() });
    const writeLockIfFree = () => {
      try {
        fs.writeFileSync(lockPath, lock, { mode: 0o600, flag: 'wx' });
        return true;
      } catch (error) {
        if (error.code === 'EEXIST') return false;
        throw error;
      }
    };
    if (writeLockIfFree()) return true;
    if (isLockedElsewhere()) return false;
    // Left by a copy that stopped or took too long, or by this one.
    fs.rmSync(lockPath, { force: true });
    return writeLockIfFree();
  };

  const releaseSignInLock = () => {
    try {
      const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      if (lock.pid === process.pid) fs.rmSync(lockPath);
    } catch {
      // No lock of ours to release.
    }
  };

  return {
    read, update, takeSignInLock, releaseSignInLock, isLockedElsewhere,
  };
};
