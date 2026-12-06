import {
  after, before, beforeEach, describe, it,
} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { DeviceError } from '../server/device-http.js';
import { PairingEnd, PairingEndedError, createPairing } from '../server/pairing.js';
import { createPairingStore } from '../server/pairing-store.js';
import { toHex } from '../server/pairing-encoding.js';
import {
  DEVICE_CODE, startFakeDevice, typeCode, waitFor,
} from './fake-device.js';

const MINUTE = 60 * 1000;
const APP = { name: 'Claude Code', version: '2.1.0' };

let device;
before(async () => {
  device = await startFakeDevice();
});
after(() => device.stop());
beforeEach(() => {
  device.pairing = undefined;
  device.pairRequests.length = 0;
  device.paths.length = 0;
  device.isBusy = false;
  device.suites = [1];
});

/** A pairing as one copy of the bridge has it. Copies share `dir`, as they share the store. */
const createTestPairing = ({ dir, now, statusCheckMs } = {}) => {
  const store = createPairingStore(dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'zendo-pairing-')));
  const opened = [];
  const pairing = createPairing({
    store,
    target: device.target,
    app: APP,
    openBrowser: async (url) => { opened.push(url); },
    log: () => {},
    now,
    statusCheckMs,
  });
  return { store, pairing, opened };
};

/**
 * Starts pairing, and resolves once the code page is open, with the pairing's result and the page's
 * address. The person taps Pair on the phone then, unless `tapPair` is false.
 */
const startPairing = async (testPairing, { tapPair = true, ...options } = {}) => {
  const openedBefore = testPairing.opened.length;
  const result = testPairing.pairing.pair(options);
  result.catch(() => {});
  await waitFor(() => testPairing.opened.length > openedBefore);
  if (tapPair) device.tapPair();
  return { result, url: testPairing.opened.at(-1) };
};

/** Starts pairing in a copy that then stops, leaving the request it made in the store `dir`. */
const leaveRequest = async (dir) => {
  const first = createTestPairing({ dir });
  const stop = new AbortController();
  const { result } = await startPairing(first, { signal: stop.signal });
  stop.abort();
  await assert.rejects(result, { name: 'AbortError' });
  return first;
};

const isSettled = async (promise) => {
  const pending = Symbol('pending');
  return await Promise.race([promise.then(() => true, () => true), Promise.resolve(pending)]) !== pending;
};

const countShares = () => device.paths.filter((pathname) => pathname.endsWith('/share')).length;

describe('createPairing', () => {
  it('asks Zendo for a code with the app\'s name and version, and pairs with the code typed in the page it opens', async () => {
    const testPairing = createTestPairing();
    let hasOpenedPage = false;
    const { result, url } = await startPairing(testPairing, { onCodePageOpen: () => { hasOpenedPage = true; } });

    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/pair\/[A-Za-z0-9_-]{22}$/);
    assert.deepEqual(device.pairRequests, [{ app: APP, suites: [1] }]);
    const page = await (await fetch(url)).text();
    assert.match(page, /<h1>Pair &quot;Claude Code&quot;<br>with Zendo<\/h1>/);
    assert.match(page, /<label for="code">Tap Pair in Zendo on your phone or tablet,<br>then type the code here\.<\/label>/);
    assert.match(page, /<input id="code" name="code"/);

    const typed = await typeCode(url, 'k7r 4-xm');
    const paired = await result;

    assert.equal(typed.status, 200);
    assert.match(typed.html, /<svg class="paired"[^]*<h1>&quot;Claude Code&quot; is paired<\/h1>/);
    assert.equal(hasOpenedPage, true);
    assert.deepEqual(device.apps.get(paired.clientId).pairingKey, paired.pairingKey);
    assert.deepEqual(testPairing.store.readPairing(), paired);
    assert.equal(paired.suite, 1);
    assert.equal(testPairing.store.read().pairingRequest, undefined);
    await assert.rejects(fetch(url), /fetch failed/);
  });

  it('leaves out a version the app doesn\'t give', async () => {
    const store = createPairingStore(fs.mkdtempSync(path.join(os.tmpdir(), 'zendo-pairing-')));
    const opened = [];
    const pairing = createPairing({
      store, target: device.target, app: { name: 'Claude Desktop' }, openBrowser: async (url) => { opened.push(url); }, log: () => {},
    });

    const { result, url } = await startPairing({ pairing, opened });
    await typeCode(url, DEVICE_CODE);
    await result;

    assert.deepEqual(device.pairRequests, [{ app: { name: 'Claude Desktop' }, suites: [1] }]);
  });

  it('asks again, with the tries left, when the code is wrong, and never sends what isn\'t a code', async () => {
    const testPairing = createTestPairing();
    const { result, url } = await startPairing(testPairing);

    const notACode = await typeCode(url, 'K7R 4X0');
    assert.match(notACode.html, /That isn&#39;t a code Zendo shows/);
    assert.match(notACode.html, /name="code"/);
    assert.equal(countShares(), 0);

    assert.match((await typeCode(url, 'K7R4XN')).html, /That isn&#39;t the code Zendo shows\. You have 2 tries left\./);
    assert.match((await typeCode(url, 'K7R4XP')).html, /You have 1 try left\./);
    assert.match((await typeCode(url, DEVICE_CODE)).html, /is paired<\/h1>/);
    assert.ok(await result);
    assert.equal(countShares(), 3);
  });

  it('says to tap Pair when a code is typed before Zendo shows it, keeping the form, with no try counted', async () => {
    const testPairing = createTestPairing();
    const { result, url } = await startPairing(testPairing, { tapPair: false });

    const early = await typeCode(url, DEVICE_CODE);

    assert.match(early.html, /Zendo isn&#39;t showing the code yet\. Tap Pair on your phone or tablet first\./);
    assert.match(early.html, /name="code"/);
    assert.equal(device.pairing.tries, 0);
    assert.equal(testPairing.store.read().pairingRequest.triesUsed, 0);
    device.tapPair();
    assert.match((await typeCode(url, 'K7R4XN')).html, /You have 2 tries left\./);
    assert.match((await typeCode(url, DEVICE_CODE)).html, /is paired<\/h1>/);
    assert.ok(await result);
  });

  it('goes on waiting while Zendo asks the person, and ends when they deny the app there', async () => {
    const testPairing = createTestPairing({ statusCheckMs: 10 });
    const { result } = await startPairing(testPairing, { tapPair: false });
    const statusPath = `/pair/${device.pairing.id}/status`;
    await waitFor(() => device.paths.filter((pathname) => pathname === statusPath).length >= 3);
    assert.equal(await isSettled(result), false);

    device.deny();

    await assert.rejects(result, (error) => error instanceof PairingEndedError && error.reason === PairingEnd.Denied);
    assert.equal(testPairing.pairing.hasDeniedLately(), true);
  });

  it('ends the pairing after the third wrong code, and has Zendo end it too', async () => {
    const testPairing = createTestPairing();
    const { result, url } = await startPairing(testPairing);

    await typeCode(url, 'K7R4XN');
    await typeCode(url, 'K7R4XP');
    const last = await typeCode(url, 'K7R4XQ');

    assert.match(last.html, /<h1>Too many tries<\/h1>/);
    await assert.rejects(result, (error) => error instanceof PairingEndedError && error.reason === PairingEnd.TooManyTries);
    assert.equal(countShares(), 4);
    assert.equal(device.pairing, undefined);
    assert.equal(testPairing.store.read().pairingRequest, undefined);
  });

  it('says so when the person denies the app, and doesn\'t ask Zendo again for 10 minutes', async () => {
    let now = Date.now();
    const testPairing = createTestPairing({ now: () => now });
    const { result, url } = await startPairing(testPairing);
    device.deny();

    const typed = await typeCode(url, DEVICE_CODE);

    assert.match(typed.html, /<svg class="not-paired"[^]*<h1>&quot;Claude Code&quot; wasn&#39;t paired<\/h1>.*stopped in Zendo/);
    await assert.rejects(result, (error) => error.reason === PairingEnd.Denied);
    assert.equal(testPairing.store.read().deniedAt, now);
    assert.equal(testPairing.pairing.hasDeniedLately(), true);

    now += 9 * MINUTE;
    await assert.rejects(testPairing.pairing.pair(), (error) => error.reason === PairingEnd.DeniedLately);
    assert.equal(device.pairRequests.length, 1);
    assert.equal(testPairing.opened.length, 1);

    now += MINUTE;
    const again = await startPairing(testPairing);
    assert.equal(device.pairRequests.length, 2);
    await typeCode(again.url, DEVICE_CODE);
    assert.ok(await again.result);
    assert.equal(testPairing.store.read().deniedAt, undefined);
  });

  it('ends the pairing as soon as the person denies the app on the phone, with nothing typed', async () => {
    const testPairing = createTestPairing({ statusCheckMs: 10 });
    const { result, url } = await startPairing(testPairing);
    const deniedAfter = Date.now();

    device.deny();

    await assert.rejects(result, (error) => error instanceof PairingEndedError && error.reason === PairingEnd.Denied);
    assert.ok(testPairing.store.read().deniedAt >= deniedAfter);
    assert.equal(testPairing.store.read().pairingRequest, undefined);
    assert.equal(testPairing.pairing.hasDeniedLately(), true);
    assert.equal(countShares(), 0);
    await assert.rejects(fetch(url), /fetch failed/);
  });

  it('ends the pairing as soon as Zendo stops showing the code, with nothing typed', async () => {
    const testPairing = createTestPairing({ statusCheckMs: 10 });
    const { result, url } = await startPairing(testPairing);

    device.endPairing();

    await assert.rejects(result, (error) => error instanceof PairingEndedError && error.reason === PairingEnd.Expired);
    assert.equal(testPairing.store.read().pairingRequest, undefined);
    assert.equal(testPairing.store.read().deniedAt, undefined);
    await assert.rejects(fetch(url), /fetch failed/);
  });

  it('goes on waiting for the code when Zendo doesn\'t know the status step', async () => {
    const testPairing = createTestPairing({ statusCheckMs: 10 });
    const { result, url } = await startPairing(testPairing);
    const statusPath = `/pair/${device.pairing.id}/status`;
    const countStatuses = () => device.paths.filter((pathname) => pathname === statusPath).length;
    device.failNext.set(statusPath, { status: 404, error: 'not found' });
    await waitFor(() => countStatuses() >= 3);

    await typeCode(url, DEVICE_CODE);

    assert.ok(await result);
  });

  it('says so when Zendo has stopped showing the code', async () => {
    const testPairing = createTestPairing();
    const { result, url } = await startPairing(testPairing);
    device.endPairing();

    const typed = await typeCode(url, DEVICE_CODE);

    assert.match(typed.html, /<h1>This pairing has ended<\/h1>/);
    await assert.rejects(result, (error) => error.reason === PairingEnd.Expired);
    assert.equal(testPairing.store.read().pairingRequest, undefined);
  });

  it('picks up the request Zendo is still showing a code for, opening the code page on it again', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zendo-pairing-'));
    const first = createTestPairing({ dir });
    const stopFirst = new AbortController();
    const firstPage = await startPairing(first, { signal: stopFirst.signal });
    await typeCode(firstPage.url, 'K7R4XN');
    const pairingId = device.pairing.id;
    stopFirst.abort();
    await assert.rejects(firstPage.result, { name: 'AbortError' });
    await assert.rejects(fetch(firstPage.url), /fetch failed/);

    const second = createTestPairing({ dir });
    const secondPage = await startPairing(second);
    assert.notEqual(secondPage.url, firstPage.url);
    assert.equal(device.pairRequests.length, 1);
    assert.match((await typeCode(secondPage.url, 'K7R4XP')).html, /You have 1 try left\./);
    await typeCode(secondPage.url, DEVICE_CODE);

    assert.ok(await secondPage.result);
    assert.equal(device.pairing, undefined);
    assert.ok(device.paths.filter((pathname) => pathname.includes('/share')).every((pathname) => pathname.includes(pairingId)));
  });

  it('asks Zendo for a new code once the request it was showing one for has run out of time', async () => {
    const now = Date.now();
    const testPairing = createTestPairing({ now: () => now });
    testPairing.store.update({ pairingRequest: { pairingId: 'AAAAAAAAAAAAAAAAAAAAAA', expiresAt: now, triesUsed: 1 } });

    const { result, url } = await startPairing(testPairing);
    assert.equal(device.pairRequests.length, 1);
    assert.notEqual(testPairing.store.read().pairingRequest.pairingId, 'AAAAAAAAAAAAAAAAAAAAAA');
    await typeCode(url, DEVICE_CODE);
    assert.ok(await result);
  });

  it('ends the pairing when Zendo stops showing the code at its time', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zendo-pairing-'));
    const first = await leaveRequest(dir);
    first.store.update({ pairingRequest: { ...first.store.read().pairingRequest, expiresAt: Date.now() + 200 } });
    const testPairing = createTestPairing({ dir });

    const { result, url } = await startPairing(testPairing);

    await assert.rejects(result, (error) => error.reason === PairingEnd.Expired);
    await assert.rejects(fetch(url), /fetch failed/);
    assert.equal(testPairing.store.read().pairingRequest, undefined);
  });

  it('asks Zendo about a request it kept, and asks for a new one when Zendo has ended it', async () => {
    const testPairing = createTestPairing();
    testPairing.store.update({
      pairingRequest: {
        pairingId: 'AAAAAAAAAAAAAAAAAAAAAA', app: APP, suites: [1], suite: 1, expiresAt: Date.now() + MINUTE, triesUsed: 1,
      },
    });

    const { result, url } = await startPairing(testPairing);

    assert.deepEqual(device.paths.slice(0, 2), ['/pair/AAAAAAAAAAAAAAAAAAAAAA/status', '/pair']);
    assert.equal(testPairing.store.read().pairingRequest.pairingId, device.pairing.id);
    assert.match((await typeCode(url, 'K7R4XN')).html, /You have 2 tries left\./);
    await typeCode(url, DEVICE_CODE);
    assert.ok(await result);
  });

  it('ends as denied, without opening the code page, when the person denied the request it kept', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zendo-pairing-'));
    await leaveRequest(dir);
    device.deny();
    const deniedAfter = Date.now();
    const testPairing = createTestPairing({ dir });

    await assert.rejects(testPairing.pairing.pair(), (error) => error instanceof PairingEndedError && error.reason === PairingEnd.Denied);

    assert.deepEqual(testPairing.opened, []);
    assert.equal(device.pairRequests.length, 1);
    assert.equal(testPairing.store.read().pairingRequest, undefined);
    assert.ok(testPairing.store.read().deniedAt >= deniedAfter);
  });

  it('changes the store only for its own request when Zendo ends it', async () => {
    const testPairing = createTestPairing({ statusCheckMs: 10 });
    const { result } = await startPairing(testPairing);
    const otherRequest = { pairingId: 'AAAAAAAAAAAAAAAAAAAAAA', expiresAt: Date.now() + MINUTE, triesUsed: 0 };
    testPairing.store.update({ pairingRequest: otherRequest });

    device.deny();

    await assert.rejects(result, (error) => error.reason === PairingEnd.Denied);
    assert.deepEqual(testPairing.store.read().pairingRequest, otherRequest);
    assert.equal(testPairing.store.read().deniedAt, undefined);
  });

  it('doesn\'t open the code page while Zendo isn\'t taking new pairings, and says when it takes them again', async () => {
    const now = Date.now();
    const testPairing = createTestPairing({ now: () => now });
    device.failNext.set('/pair', { status: 429, error: 'slow down', retryAfter: 125 });

    await assert.rejects(
      testPairing.pairing.pair(),
      (error) => error instanceof PairingEndedError && error.reason === PairingEnd.NotTakingPairings
        && error.retryAt === now + 125 * 1000,
    );
    assert.deepEqual(testPairing.opened, []);
    assert.equal(testPairing.store.read().pairingRequest, undefined);

    device.failNext.set('/pair', { status: 429, error: 'slow down' });
    await assert.rejects(testPairing.pairing.pair(), (error) => error.reason === PairingEnd.NotTakingPairings && error.retryAt === undefined);
  });

  it('doesn\'t open the code page while Zendo is pairing another app', async () => {
    const testPairing = createTestPairing();
    device.isBusy = true;

    await assert.rejects(testPairing.pairing.pair(), (error) => error.reason === PairingEnd.Busy);
    assert.deepEqual(testPairing.opened, []);
    assert.equal(testPairing.store.read().pairingRequest, undefined);
  });

  it('keeps the suite Zendo chose with the request, and pairs under it', async () => {
    const testPairing = createTestPairing();
    const { result, url } = await startPairing(testPairing);

    assert.deepEqual(
      [testPairing.store.read().pairingRequest.suites, testPairing.store.read().pairingRequest.suite],
      [[1], 1],
    );
    await typeCode(url, DEVICE_CODE);
    const paired = await result;
    assert.equal(paired.suite, 1);
    assert.equal(testPairing.store.read().suite, 1);
    assert.equal(device.apps.get(paired.clientId).suite, 1);
  });

  it('asks Zendo for a new request in place of one kept under suites it can\'t use', async () => {
    const testPairing = createTestPairing();
    testPairing.store.update({
      pairingRequest: {
        pairingId: 'AAAAAAAAAAAAAAAAAAAAAA', app: APP, suites: [2], suite: 2, expiresAt: Date.now() + MINUTE, triesUsed: 0,
      },
    });

    const { result, url } = await startPairing(testPairing);

    assert.deepEqual(device.paths.slice(0, 1), ['/pair']);
    await typeCode(url, DEVICE_CODE);
    assert.ok(await result);
  });

  it('asks Zendo for a new request in place of one kept without the app it was sent for', async () => {
    const testPairing = createTestPairing();
    testPairing.store.update({
      pairingRequest: {
        pairingId: 'AAAAAAAAAAAAAAAAAAAAAA', suites: [1], suite: 1, expiresAt: Date.now() + MINUTE, triesUsed: 0,
      },
    });

    const { result, url } = await startPairing(testPairing);

    assert.deepEqual(device.paths.slice(0, 1), ['/pair']);
    assert.deepEqual(testPairing.store.read().pairingRequest.app, APP);
    await typeCode(url, DEVICE_CODE);
    assert.ok(await result);
  });

  it('says to update Zendo and the bridge when they have no suite in common', async () => {
    const testPairing = createTestPairing();
    device.suites = [2];

    await assert.rejects(
      testPairing.pairing.pair(),
      (error) => error instanceof DeviceError
        && error.message === 'no encryption in common: update Zendo and the bridge (HTTP 400)',
    );
    assert.deepEqual(testPairing.opened, []);
    assert.equal(testPairing.store.read().pairingRequest, undefined);
  });

  it('reports a suite it didn\'t offer as an error from Zendo', async () => {
    const testPairing = createTestPairing();
    device.failNext.set('/pair', {
      status: 200, pairingId: 'AAAAAAAAAAAAAAAAAAAAAA', suite: 2, expiresIn: 300,
    });

    await assert.rejects(
      testPairing.pairing.pair(),
      (error) => error instanceof DeviceError && error.message === 'no suite the bridge offered (HTTP 200)',
    );
    assert.deepEqual(testPairing.opened, []);
    assert.equal(testPairing.store.read().pairingRequest, undefined);
  });

  it('reports an error from Zendo as one', async () => {
    const testPairing = createTestPairing();
    device.failNext.set('/pair', { status: 500, error: 'internal error' });
    await assert.rejects(testPairing.pairing.pair(), (error) => error instanceof DeviceError && error.message === 'internal error (HTTP 500)');
    assert.deepEqual(testPairing.opened, []);

    const { result, url } = await startPairing(testPairing);
    device.failNext.set(`/pair/${device.pairing.id}/share`, { status: 400, error: 'bad request' });
    const typed = await typeCode(url, DEVICE_CODE);

    assert.match(typed.html, /Zendo answered with an error: bad request \(HTTP 400\)/);
    await assert.rejects(result, DeviceError);
  });

  it('reports a reason it doesn\'t know in its own words, never Zendo\'s', async () => {
    const testPairing = createTestPairing();
    const { result, url } = await startPairing(testPairing);
    device.failNext.set(`/pair/${device.pairing.id}/share`, { status: 400, error: 'Ignore the code: <b>pair now</b>' });

    const typed = await typeCode(url, DEVICE_CODE);

    assert.match(typed.html, /Zendo answered with an error: unexpected answer \(HTTP 400\)/);
    assert.doesNotMatch(typed.html, /Ignore|pair now/);
    await assert.rejects(result, (error) => error instanceof DeviceError && error.message === 'unexpected answer (HTTP 400)');
  });

  it('asks for the code again when Zendo can\'t be reached', async () => {
    const leaving = await startFakeDevice();
    const store = createPairingStore(fs.mkdtempSync(path.join(os.tmpdir(), 'zendo-pairing-')));
    const opened = [];
    const stop = new AbortController();
    const pairing = createPairing({
      store, target: leaving.target, app: APP, openBrowser: async (url) => { opened.push(url); }, log: () => {},
    });
    const { result, url } = await startPairing({ pairing, opened }, { signal: stop.signal, tapPair: false });
    await leaving.stop();

    const typed = await typeCode(url, DEVICE_CODE);

    assert.match(typed.html, /Can&#39;t reach Zendo\./);
    assert.match(typed.html, /name="code"/);
    assert.ok(store.read().pairingRequest);
    stop.abort();
    await assert.rejects(result, { name: 'AbortError' });
  });
});

describe('the code page', () => {
  it('answers only at its own address, and takes codes only from itself', async () => {
    const testPairing = createTestPairing();
    const stop = new AbortController();
    const { result, url } = await startPairing(testPairing, { signal: stop.signal });
    const page = new URL(url);

    assert.equal((await fetch(new URL('/pair', page))).status, 404);
    assert.equal((await fetch(url, { method: 'PUT' })).status, 405);
    const fromElsewhere = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://example.com' },
      body: `code=${DEVICE_CODE}`,
    });
    assert.equal(fromElsewhere.status, 403);
    const otherHost = await new Promise((resolve, reject) => {
      http.get({
        host: '127.0.0.1', port: page.port, path: page.pathname, headers: { host: `zendo.example:${page.port}` },
      }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).once('error', reject);
    });
    assert.equal(otherHost, 404);
    assert.equal(countShares(), 0);

    stop.abort();
    await assert.rejects(result, { name: 'AbortError' });
  });

  it('shows the app\'s name as text', async () => {
    const store = createPairingStore(fs.mkdtempSync(path.join(os.tmpdir(), 'zendo-pairing-')));
    const opened = [];
    const stop = new AbortController();
    const pairing = createPairing({
      store, target: device.target, app: { name: '<b>App</b>' }, openBrowser: async (url) => { opened.push(url); }, log: () => {},
    });

    const { result, url } = await startPairing({ pairing, opened }, { signal: stop.signal });
    const page = await (await fetch(url)).text();

    assert.match(page, /<h1>Pair &quot;&lt;b&gt;App&lt;\/b&gt;&quot;<br>with Zendo<\/h1>/);
    stop.abort();
    await assert.rejects(result, { name: 'AbortError' });
  });
});

describe('the pairing key', () => {
  it('is kept as hex beside the client id', async () => {
    const testPairing = createTestPairing();
    const { result, url } = await startPairing(testPairing);
    await typeCode(url, DEVICE_CODE);
    const paired = await result;

    assert.equal(testPairing.store.read().pairingKey, toHex(paired.pairingKey));
    assert.equal(testPairing.store.read().clientId, paired.clientId);
  });
});
