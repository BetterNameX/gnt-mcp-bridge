import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createSignInStore } from '../server/sign-in-store.js';

const LOCK_MS = 6 * 60 * 1000;

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zendo-sign-in-'));
});

const writeLock = (lock) => fs.writeFileSync(path.join(dir, 'sign-in.lock'), JSON.stringify(lock));

describe('createSignInStore', () => {
  it('keeps what it is given, and forgets what is set to undefined', () => {
    const store = createSignInStore(dir);

    store.update({ clientInformation: { client_id: 'zendo1_abc' }, tokens: { access_token: 'a' } });
    store.update({ tokens: undefined });

    assert.deepEqual(createSignInStore(dir).read(), { clientInformation: { client_id: 'zendo1_abc' } });
    assert.equal(fs.statSync(path.join(dir, 'sign-in.json')).mode & 0o777, 0o600);
  });

  it('reads as empty before anything is kept', () => {
    assert.deepEqual(createSignInStore(path.join(dir, 'missing')).read(), {});
  });

  it('lets one copy sign in at a time', () => {
    const store = createSignInStore(dir);

    assert.equal(store.takeSignInLock(), true);
    assert.equal(store.isLockedElsewhere(), false);
    store.releaseSignInLock();
    assert.equal(fs.existsSync(path.join(dir, 'sign-in.lock')), false);
  });

  it('waits for another copy that is signing in', () => {
    writeLock({ pid: process.ppid, at: Date.now() });
    const store = createSignInStore(dir);

    assert.equal(store.isLockedElsewhere(), true);
    assert.equal(store.takeSignInLock(), false);
    store.releaseSignInLock();
    assert.equal(fs.existsSync(path.join(dir, 'sign-in.lock')), true);
  });

  it('takes over from a copy that stopped, or that has been signing in for too long', () => {
    writeLock({ pid: process.ppid, at: Date.now() - LOCK_MS - 1 });
    assert.equal(createSignInStore(dir).takeSignInLock(), true);

    writeLock({ pid: 2 ** 22 + 1, at: Date.now() });
    assert.equal(createSignInStore(dir).takeSignInLock(), true);
  });
});
