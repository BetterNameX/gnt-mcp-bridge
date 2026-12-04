import net from 'node:net';

/**
 * How long to wait for the Zendo device to answer a connection: for a device that isn't on the
 * network, the system's own timeout is much longer.
 */
const CONNECT_TIMEOUT_MS = 5000;

/**
 * Listens on this computer's loopback address and forwards every connection, byte for byte, to the
 * Zendo device. Resolves with the port it listens on and a function that stops it, once it listens.
 * `onUnreachable` is called when the device can't be reached, with the error, and `onReachable` each
 * time it can.
 */
export const startForwarder = ({
  listenPort, target, onUnreachable = () => {}, onReachable = () => {}, connectTimeoutMs = CONNECT_TIMEOUT_MS,
}) => new Promise((resolve, reject) => {
  const sockets = new Set();

  const server = net.createServer((client) => {
    const upstream = net.connect({ host: target.host, port: target.port });
    sockets.add(client);
    sockets.add(upstream);

    const connectTimer = setTimeout(() => {
      const error = new Error(`No answer in ${connectTimeoutMs} ms`);
      error.code = 'ETIMEDOUT';
      upstream.destroy(error);
    }, connectTimeoutMs);
    upstream.once('connect', () => {
      clearTimeout(connectTimer);
      onReachable();
    });
    upstream.once('close', () => clearTimeout(connectTimer));

    const closeBoth = () => {
      client.destroy();
      upstream.destroy();
    };
    upstream.once('error', (error) => {
      onUnreachable(error);
      closeBoth();
    });
    client.once('error', closeBoth);
    client.once('close', () => sockets.delete(client));
    upstream.once('close', () => sockets.delete(upstream));

    client.pipe(upstream);
    upstream.pipe(client);
  });

  server.once('error', reject);
  server.listen(listenPort, '127.0.0.1', () => {
    server.off('error', reject);
    resolve({
      port: server.address().port,
      close: () => {
        sockets.forEach((socket) => socket.destroy());
        server.close();
      },
    });
  });
});
