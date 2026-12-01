import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';

import { startForwarder } from '../server/forwarder.js';

/** A stand-in for the Zendo device: answers each connection with what it received, then closes it. */
const startDevice = () => new Promise((resolve) => {
  const server = net.createServer((socket) => {
    socket.once('data', (data) => {
      const body = data.toString('latin1');
      socket.end(`HTTP/1.1 200 \r\ncontent-length: ${Buffer.byteLength(body, 'latin1')}\r\nconnection: close\r\n\r\n${body}`);
    });
  });
  server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, close: () => server.close() }));
});

const send = (port, request) => new Promise((resolve, reject) => {
  const socket = net.connect({ host: '127.0.0.1', port });
  let received = '';
  socket.on('data', (data) => { received += data.toString('latin1'); });
  socket.on('end', () => resolve(received));
  socket.on('error', reject);
  socket.write(request);
});

describe('startForwarder', () => {
  it('passes a request to the device as it is, Host included, and its answer back', async () => {
    const device = await startDevice();
    const forwarder = await startForwarder({ listenPort: 0, target: { host: '127.0.0.1', port: device.port } });

    const request = `GET /.well-known/oauth-authorization-server HTTP/1.1\r\nHost: 127.0.0.1:${forwarder.port}\r\n\r\n`;
    const answer = await send(forwarder.port, request);

    assert.match(answer, /^HTTP\/1\.1 200 /);
    assert.ok(answer.endsWith(request));
    forwarder.close();
    device.close();
  });

  it('says when the device can\'t be reached, and closes the connection', async () => {
    const closedPort = await new Promise((resolve) => {
      const server = net.createServer();
      server.listen(0, '127.0.0.1', () => {
        const { port } = server.address();
        server.close(() => resolve(port));
      });
    });
    const errors = [];
    const forwarder = await startForwarder({
      listenPort: 0,
      target: { host: '127.0.0.1', port: closedPort },
      onUnreachable: (error) => errors.push(error.code),
    });

    const answer = await send(forwarder.port, 'GET /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n').catch(() => '');
    assert.equal(answer, '');
    assert.deepEqual(errors, ['ECONNREFUSED']);
    forwarder.close();
  });
});
