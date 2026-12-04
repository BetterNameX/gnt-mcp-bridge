import { startForwarder } from './forwarder.js';

/** How often a copy of the extension that shares the port tries to open it itself. */
const RETAKE_INTERVAL_MS = 1000;

/**
 * Opens the port on this computer that leads to the Zendo device. When another copy of this
 * extension already has it, such as the one Claude Desktop runs for other sessions, uses that one and
 * keeps trying to open it, so the port stays open when that copy stops. Resolves with whether this
 * copy opened it.
 */
export const openSharedPort = async ({ port, target, log }) => {
  // Logged once until it changes, as Zendo is tried again every few seconds.
  let lastError;
  const open = () => startForwarder({
    listenPort: port,
    target,
    onUnreachable: (error) => {
      const described = error.code ?? error.message;
      if (described !== lastError) log(`Can't reach Zendo at ${target.host}:${target.port} (${described}).`);
      lastError = described;
    },
    onReachable: () => {
      lastError = undefined;
    },
  });

  try {
    await open();
    return true;
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
  }

  log(`Port ${port} is already open, most likely by another Claude session's copy of this extension: using it.`);
  let isTrying = false;
  const timer = setInterval(async () => {
    if (isTrying) return;
    isTrying = true;
    try {
      await open();
      clearInterval(timer);
    } catch {
      // Still open elsewhere: try again.
    }
    isTrying = false;
  }, RETAKE_INTERVAL_MS);
  timer.unref();
  return false;
};
