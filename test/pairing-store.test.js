import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createHash } from 'node:crypto';

import { createPairingStore } from '../server/pairing-store.js';
import { secureRandomBytes } from '../server/pairing-encoding.js';
import { CipherSuite } from '../server/suites.js';

const LOCK_MS = 6 * 60 * 1000;
const CLIENT_ID = 'mJolfmTNNh06kMFX0lvF7Q';
// Above any process id macOS or Linux gives.
const STOPPED_PID = 2 ** 22 + 1;
const STORE_MODULE = new URL('../server/pairing-store.js', import.meta.url).href;

let dir;
beforeEach(() => {
  dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zendo-pairing-')), 'claude-code');
});

const writeLock = (lock) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'pairing.lock'), JSON.stringify(lock));
};

describe('createPairingStore', () => {
  it('keeps what it is given, and forgets what is set to undefined, in a file only its owner can read', () => {
    const store = createPairingStore(dir);

    store.update({ deniedAt: 1, pairingRequest: { pairingId: 'a' } });
    store.update({ pairingRequest: undefined });

    assert.deepEqual(createPairingStore(dir).read(), { deniedAt: 1 });
    assert.equal(fs.statSync(path.join(dir, 'pairing.json')).mode & 0o777, 0o600);
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  });

  it('reads as empty before anything is kept', () => {
    assert.deepEqual(createPairingStore(path.join(dir, 'missing')).read(), {});
    assert.equal(createPairingStore(path.join(dir, 'missing')).readPairing(), undefined);
  });

  it('keeps the client id, the pairing key and the suite, and reads back only a whole pairing', () => {
    const store = createPairingStore(dir);
    const pairingKey = secureRandomBytes(32);

    store.savePairing({ clientId: CLIENT_ID, pairingKey, suite: CipherSuite.P256Sha256Aes256Gcm });

    assert.deepEqual(store.readPairing(), { clientId: CLIENT_ID, pairingKey, suite: CipherSuite.P256Sha256Aes256Gcm });
    assert.equal(store.read().suite, CipherSuite.P256Sha256Aes256Gcm);
    store.update({ suite: 2 });
    assert.equal(store.readPairing(), undefined, 'a suite the bridge doesn\'t offer');
    store.update({ suite: undefined });
    assert.equal(store.readPairing(), undefined);
    store.update({ suite: CipherSuite.P256Sha256Aes256Gcm, pairingKey: 'not hex' });
    assert.equal(store.readPairing(), undefined);
  });

  it('removes what the bridge kept before it paired', () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'sign-in.json'), '{"tokens":{}}');
    fs.writeFileSync(path.join(dir, 'sign-in.lock'), '{}');

    createPairingStore(dir);

    assert.deepEqual(fs.readdirSync(dir), []);
  });

  it('lets one copy pair at a time', () => {
    const store = createPairingStore(dir);

    assert.equal(store.takePairingLock(), true);
    assert.equal(store.isLockedElsewhere(), false);
    store.releasePairingLock();
    assert.equal(fs.existsSync(path.join(dir, 'pairing.lock')), false);
  });

  it('waits for another copy that is pairing', () => {
    writeLock({ pid: process.ppid, at: Date.now() });
    const store = createPairingStore(dir);

    assert.equal(store.isLockedElsewhere(), true);
    assert.equal(store.takePairingLock(), false);
    store.releasePairingLock();
    assert.equal(fs.existsSync(path.join(dir, 'pairing.lock')), true);
  });

  it('takes over from a copy that stopped, or that has been pairing for too long', () => {
    writeLock({ pid: process.ppid, at: Date.now() - LOCK_MS - 1 });
    assert.equal(createPairingStore(dir).takePairingLock(), true);

    writeLock({ pid: STOPPED_PID, at: Date.now() });
    assert.equal(createPairingStore(dir).takePairingLock(), true);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['pairing.lock']);
  });

  it('tells copies in one process apart', () => {
    const first = createPairingStore(dir);
    const second = createPairingStore(dir);

    assert.equal(first.takePairingLock(), true);
    assert.equal(second.isLockedElsewhere(), true);
    assert.equal(second.takePairingLock(), false);
    second.releasePairingLock();
    assert.equal(second.isLockedElsewhere(), true);
    first.releasePairingLock();
    assert.equal(second.takePairingLock(), true);
  });

  it('lets one of two copies take over a lock they both read, when the first finishes before the second goes on', () => {
    writeLock({ pid: STOPPED_PID, at: Date.now() });
    const lockPath = path.join(dir, 'pairing.lock');
    const first = createPairingStore(dir);
    let tookFirst;
    const files = {
      ...fs,
      readFileSync: (file, ...rest) => {
        const text = fs.readFileSync(file, ...rest);
        if (file === lockPath && tookFirst === undefined) tookFirst = first.takePairingLock();
        return text;
      },
    };
    const second = createPairingStore(dir, { files });

    const tookSecond = second.takePairingLock();

    assert.equal(tookFirst, true);
    assert.equal(tookSecond, false);
    assert.equal(second.isLockedElsewhere(), true);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['pairing.lock']);
  });

  it('lets one of two copies take over a lock they both read, when the second is taking it over meanwhile', () => {
    writeLock({ pid: STOPPED_PID, at: Date.now() });
    const first = createPairingStore(dir);
    let tookFirst;
    const files = {
      ...fs,
      writeFileSync: (file, ...rest) => {
        fs.writeFileSync(file, ...rest);
        if (String(file).endsWith('.claim') && tookFirst === undefined) tookFirst = first.takePairingLock();
      },
    };
    const second = createPairingStore(dir, { files });

    const tookSecond = second.takePairingLock();

    assert.equal(tookFirst, false);
    assert.equal(tookSecond, true);
    assert.equal(first.isLockedElsewhere(), true);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['pairing.lock']);
  });

  it('lets one of several copies started at once take over a lock that has run out', async () => {
    writeLock({ pid: STOPPED_PID, at: Date.now() });
    const startAt = Date.now() + 300;
    const script = `
      const { createPairingStore } = await import(${JSON.stringify(STORE_MODULE)});
      const store = createPairingStore(${JSON.stringify(dir)});
      while (Date.now() < ${startAt});
      process.stdout.write(String(store.takePairingLock()));
      setTimeout(() => {}, 300);
    `;
    const runCopy = () => new Promise((resolve, reject) => {
      const copy = spawn(process.execPath, ['--input-type=module', '--eval', script]);
      let output = '';
      copy.stdout.on('data', (chunk) => { output += chunk; });
      copy.once('error', reject);
      copy.once('close', (code) => (code === 0 ? resolve(output) : reject(new Error(`exited with ${code}`))));
    });

    const results = await Promise.all(Array.from({ length: 6 }, runCopy));

    assert.equal(results.filter((result) => result === 'true').length, 1);
    assert.equal(results.filter((result) => result === 'false').length, 5);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['pairing.lock']);
  });

  it('removes a claim on the lock left by a copy that stopped while taking it over', () => {
    let now = Date.now();
    writeLock({ pid: STOPPED_PID, at: now });
    const store = createPairingStore(dir, { now: () => now });
    const lockText = fs.readFileSync(path.join(dir, 'pairing.lock'), 'utf8');
    const claim = `pairing.lock.${createHash('sha256').update(lockText).digest('hex').slice(0, 32)}.claim`;
    fs.writeFileSync(path.join(dir, claim), JSON.stringify({ at: now }));

    assert.equal(store.takePairingLock(), false);
    now += 11 * 1000;
    assert.equal(store.takePairingLock(), false);
    assert.equal(fs.existsSync(path.join(dir, claim)), false);
    assert.equal(store.takePairingLock(), true);
  });

  it('releases only its own lock', () => {
    const store = createPairingStore(dir);
    assert.equal(store.takePairingLock(), true);
    writeLock({ pid: process.ppid, at: Date.now() });

    store.releasePairingLock();

    assert.equal(fs.existsSync(path.join(dir, 'pairing.lock')), true);
  });
});
