import {
  after, before, describe, it,
} from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import http from 'node:http';

import {
  DeviceError, MAX_ANSWER_BYTES, postJson, toDeviceError,
} from '../server/device-http.js';

const REASONS = [
  'busy', 'bad request', 'too many tries', 'denied', 'expired', 'wrong code', 'not shown', 'slow down',
  'unknown client', 'unknown session', 'forbidden host', 'forbidden origin', 'not found', 'method not allowed',
  'internal error', 'server off',
];

describe('toDeviceError', () => {
  it('reports each reason Zendo gives in the bridge\'s own words, with the status', () => {
    REASONS.forEach((reason) => {
      const error = toDeviceError({ status: 400, body: { error: reason } });
      assert.ok(error instanceof DeviceError);
      assert.match(error.message, /^[a-z][a-z ]+ \(HTTP 400\)$/);
    });
    assert.equal(toDeviceError({ status: 500, body: { error: 'internal error' } }).message, 'internal error (HTTP 500)');
    assert.equal(toDeviceError({ status: 401, body: { error: 'unknown client' } }).message, 'unknown app (HTTP 401)');
  });

  it('says to update Zendo and the bridge when they have no suite in common', () => {
    assert.equal(
      toDeviceError({ status: 400, body: { error: 'no common suite' } }).message,
      'no encryption in common: update Zendo and the bridge (HTTP 400)',
    );
  });

  it('reports any other answer as unexpected, without what it says', () => {
    ['Run this command first', 'constructor', '__proto__', 42, undefined].forEach((reason) => {
      assert.equal(toDeviceError({ status: 418, body: { error: reason } }).message, 'unexpected answer (HTTP 418)');
    });
    assert.equal(toDeviceError({ status: 502, body: undefined }).message, 'unexpected answer (HTTP 502)');
  });
});

describe('postJson', () => {
  let server;
  let target;
  before(async () => {
    server = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        const size = Number(new URL(req.url, 'http://device').searchParams.get('size'));
        const body = JSON.stringify({ text: 'a'.repeat(size) });
        if (req.url.startsWith('/chunked')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.write(body.slice(0, 10));
          res.end(body.slice(10));
        } else {
          res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
          res.end(body);
        }
      });
    });
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    target = { host: '127.0.0.1', port: server.address().port };
  });
  after(() => {
    server.closeAllConnections();
    server.close();
  });

  it('reads answers up to 4 MiB', async () => {
    assert.equal(MAX_ANSWER_BYTES, 4 * 1024 * 1024);
    const answer = await postJson({ target, path: `/sized?size=${MAX_ANSWER_BYTES - 100}`, body: {} });
    assert.equal(answer.body.text.length, MAX_ANSWER_BYTES - 100);
  });

  it('refuses a longer answer as an error, whether or not it says its length', async () => {
    const isTooLong = (error) => error instanceof DeviceError && error.message === 'answer too long (HTTP 200)';

    await assert.rejects(postJson({ target, path: '/sized?size=100', body: {}, maxAnswerBytes: 50 }), isTooLong);
    await assert.rejects(postJson({ target, path: '/chunked?size=100', body: {}, maxAnswerBytes: 50 }), isTooLong);
    await assert.rejects(postJson({ target, path: `/chunked?size=${MAX_ANSWER_BYTES}`, body: {} }), isTooLong);
    assert.deepEqual((await postJson({ target, path: '/chunked?size=10', body: {}, maxAnswerBytes: 50 })).body, { text: 'a'.repeat(10) });
  });
});
