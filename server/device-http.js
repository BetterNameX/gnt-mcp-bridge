import { Buffer } from 'node:buffer';
import http from 'node:http';

/*
 * Requests to the Zendo device: JSON over HTTP, straight to the address the person gave. Every
 * answer that isn't 200 is `{ "error": "<reason>" }`. The bridge reports a reason in its own words,
 * and only one it knows.
 */

/** How long to wait for the device to take a connection. */
const CONNECT_TIMEOUT_MS = 5000;

/** The longest answer read from the device. */
export const MAX_ANSWER_BYTES = 4 * 1024 * 1024;

/** The reasons Zendo gives for an answer that isn't 200, and how the bridge reports each. */
const DEVICE_REASONS = Object.freeze({
  busy: 'busy with another pairing',
  'bad request': 'bad request',
  'no common suite': 'no encryption in common: update Zendo and the bridge',
  'too many tries': 'too many tries',
  denied: 'pairing denied',
  expired: 'pairing ended',
  'wrong code': 'wrong code',
  'not shown': 'code not shown yet',
  'slow down': 'not taking new pairings for a while',
  'unknown client': 'unknown app',
  'unknown session': 'unknown session',
  'forbidden host': 'forbidden host',
  'forbidden origin': 'forbidden origin',
  'not found': 'not found',
  'method not allowed': 'method not allowed',
  'internal error': 'internal error',
  'server off': 'server turned off',
});

/**
 * Thrown when Zendo answers with a status it isn't expected to, or with what isn't an answer.
 * `description` is the bridge's own text.
 */
export class DeviceError extends Error {
  constructor(status, description = 'unexpected answer') {
    super(`${description} (HTTP ${status})`);
    this.name = 'DeviceError';
    this.status = status;
  }
}

/** Makes the error for an answer the caller doesn't expect, in the bridge's words for the reason Zendo gave. */
export const toDeviceError = (answer) => {
  const reason = answer.body?.error;
  const isKnown = typeof reason === 'string' && Object.hasOwn(DEVICE_REASONS, reason);
  return new DeviceError(answer.status, isKnown ? DEVICE_REASONS[reason] : undefined);
};

/** Whether Zendo answered `status` with the reason `reason`. */
export const isAnswer = (answer, status, reason) => answer.status === status && answer.body?.error === reason;

/** Whether an error says Zendo couldn't be reached, rather than that it answered with an error. */
export const isUnreachable = (error) => {
  const code = error?.cause?.code ?? error?.code;
  return typeof code === 'string' && /^(ECONN|EHOST|ENET|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN)/.test(code);
};

const createTimeoutError = (what, ms) => Object.assign(new Error(`${what} in ${ms} ms`), { code: 'ETIMEDOUT' });

/**
 * Posts `body` as JSON to `path` on the device at `target` (`{ host, port }`), and resolves with
 * `{ status, body }`, `body` being the answer's JSON, or undefined when it isn't JSON. Rejects when
 * the device can't be reached, with the system's error code, or when `signal` aborts. With
 * `answerTimeoutMs`, rejects when there's no answer by then. Rejects with `DeviceError` when the
 * answer is longer than `maxAnswerBytes`.
 */
export const postJson = ({
  target,
  path,
  body,
  headers = {},
  signal,
  answerTimeoutMs,
  connectTimeoutMs = CONNECT_TIMEOUT_MS,
  maxAnswerBytes = MAX_ANSWER_BYTES,
}) => new Promise((resolve, reject) => {
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  const timers = [];
  const clearTimers = () => timers.splice(0).forEach(clearTimeout);

  const request = http.request({
    hostname: target.host,
    port: target.port,
    path,
    method: 'POST',
    agent: false,
    signal,
    headers: {
      ...headers,
      'content-type': 'application/json',
      'content-length': payload.length,
      accept: 'application/json',
    },
  }, (response) => {
    clearTimers();
    const refuseAsTooLong = () => {
      reject(new DeviceError(response.statusCode, 'answer too long'));
      request.destroy();
    };
    if (Number(response.headers['content-length']) > maxAnswerBytes) {
      refuseAsTooLong();
      return;
    }
    const chunks = [];
    let length = 0;
    response.on('data', (chunk) => {
      length += chunk.length;
      if (length > maxAnswerBytes) {
        refuseAsTooLong();
        return;
      }
      chunks.push(chunk);
    });
    response.once('error', reject);
    response.once('end', () => {
      let parsed;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        parsed = undefined;
      }
      resolve({ status: response.statusCode, body: parsed });
    });
  });

  const connectTimer = setTimeout(
    () => request.destroy(createTimeoutError('No connection', connectTimeoutMs)),
    connectTimeoutMs,
  );
  timers.push(connectTimer);
  request.once('socket', (socket) => {
    if (socket.connecting) {
      socket.once('connect', () => clearTimeout(connectTimer));
    } else {
      clearTimeout(connectTimer);
    }
  });
  if (answerTimeoutMs !== undefined) {
    timers.push(setTimeout(() => request.destroy(createTimeoutError('No answer', answerTimeoutMs)), answerTimeoutMs));
  }
  request.once('error', (error) => {
    clearTimers();
    reject(error);
  });
  request.once('close', clearTimers);
  request.end(payload);
});
