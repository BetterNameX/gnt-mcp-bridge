import { CodePageView, startCodePage } from './code-page.js';
import {
  DeviceError, isAnswer, isUnreachable, postJson, toDeviceError,
} from './device-http.js';
import { isValidPairingCode, normalisePairingCode } from './pairing-code.js';
import { createPairingProver, isSuiteId } from './pairing-crypto.js';
import { isRandomId, secureRandomBytes } from './pairing-encoding.js';
import { OFFERED_SUITES, isOfferedSuite } from './suites.js';

/*
 * Pairing the app with Zendo. `POST /pair` has Zendo ask the person on the phone or tablet whether to
 * pair the app, by its name, and show a code once they tap Pair, and Zendo answers with the suite the
 * pairing runs under, one of those the bridge offered (`suites.js`); the bridge opens the code page in
 * the browser, and the person types the code there. Each code typed is one try,
 * `POST /pair/<pairingId>/share`, the SPAKE2+ prover's share, unless Zendo isn't showing the code yet;
 * when Zendo's confirmation checks, `POST /pair/<pairingId>/confirm` finishes it, and Zendo gives the
 * app its client id. The client id and the pairing key are kept in the store. While the code page is
 * open, `POST /pair/<pairingId>/status` is asked every second, and the page closes when Zendo answers
 * that the person denied the app or that it has stopped showing the code.
 */

/** How long Zendo shows a code when it doesn't say. */
const DEFAULT_REQUEST_SECONDS = 300;

/** How many codes Zendo takes for one pairing request. */
const MAX_TRIES = 3;

/** How long after the person denied the app the bridge doesn't ask Zendo again. */
const DENIED_QUIET_MS = 10 * 60 * 1000;

/** How long Zendo has to answer each step of pairing. */
const ANSWER_TIMEOUT_MS = 15 * 1000;

/** How often to ask Zendo whether it's still showing the code, while the code page is open. */
const STATUS_CHECK_MS = 1000;

/** How a pairing ended without pairing the app. */
export const PairingEnd = Object.freeze({
  /** The person denied the app in Zendo. */
  Denied: 'denied',
  /** The person denied the app in the last 10 minutes: Zendo isn't asked again yet. */
  DeniedLately: 'deniedLately',
  /** Zendo stopped showing the code: it ran out of time, or the MCP server turned off. */
  Expired: 'expired',
  /** No code typed was Zendo's, and the request ran out of tries. */
  TooManyTries: 'tooManyTries',
  /** Zendo is showing a code for another app, and shows one at a time. */
  Busy: 'busy',
  /** Zendo isn't taking new pairings for a while. */
  NotTakingPairings: 'notTakingPairings',
});

/**
 * Thrown when a pairing ends without pairing the app, with how it ended, `reason` (`PairingEnd`),
 * and for `NotTakingPairings`, when Zendo takes pairings again, `retryAt`, if it said.
 */
export class PairingEndedError extends Error {
  constructor(reason, { retryAt } = {}) {
    super(`Pairing ended: ${reason}`);
    this.name = 'PairingEndedError';
    this.reason = reason;
    this.retryAt = retryAt;
  }
}

const END_VIEWS = {
  [PairingEnd.Denied]: CodePageView.Denied,
  [PairingEnd.Expired]: CodePageView.Expired,
  [PairingEnd.TooManyTries]: CodePageView.TooManyTries,
};

/** How Zendo's answer to a share, a confirmation or a status ends the pairing, if it does. */
const readPairingEnd = (answer) => {
  if (isAnswer(answer, 403, 'denied')) return PairingEnd.Denied;
  if (isAnswer(answer, 403, 'too many tries')) return PairingEnd.TooManyTries;
  if (isAnswer(answer, 404, 'expired')) return PairingEnd.Expired;
  return undefined;
};

const createAbortError = () => Object.assign(new Error('Pairing stopped'), { name: 'AbortError' });

/**
 * Creates the pairing for the app `app` (`{ name, version }`) with the Zendo device at `target`,
 * keeping what it shares with other copies of the bridge in `store`. `openBrowser(url)` opens the
 * code page. `statusCheckMs` is how often Zendo is asked whether it's still showing the code.
 */
export const createPairing = ({
  store,
  target,
  app,
  openBrowser,
  log,
  now = Date.now,
  randomBytes = secureRandomBytes,
  post = postJson,
  statusCheckMs = STATUS_CHECK_MS,
}) => {
  /** Whether a kept request's suites can be used: those offered, and one of them this bridge offers too. */
  const hasUsableSuites = ({ suites, suite }) => (
    Array.isArray(suites) && suites.every(isSuiteId) && suites.includes(suite) && isOfferedSuite(suite)
  );

  /** Whether a kept request has the app's name and version as they were sent, which the pairing binds. */
  const hasSentApp = ({ app: sentApp }) => (
    typeof sentApp?.name === 'string' && (sentApp.version === undefined || typeof sentApp.version === 'string')
  );

  /**
   * The pairing request kept in the store, unless it has run out of time, its suites can't be used, or
   * it doesn't say what was sent.
   */
  const readOpenRequest = () => {
    const { pairingRequest } = store.read();
    const isOpen = isRandomId(pairingRequest?.pairingId) && now() < pairingRequest.expiresAt;
    return isOpen && hasUsableSuites(pairingRequest) && hasSentApp(pairingRequest) ? pairingRequest : undefined;
  };

  /** Whether the person denied the app in the last 10 minutes. */
  const hasDeniedLately = () => {
    const { deniedAt } = store.read();
    return deniedAt !== undefined && now() - deniedAt < DENIED_QUIET_MS;
  };

  const postToRequest = (request, step, body, signal) => post({
    target, path: `/pair/${request.pairingId}/${step}`, body, signal, answerTimeoutMs: ANSWER_TIMEOUT_MS,
  });

  /**
   * Ends `request` in the store, recording when the person denied the app for `PairingEnd.Denied`,
   * unless the store now keeps another request.
   */
  const endRequest = (request, reason) => {
    if (store.read().pairingRequest?.pairingId !== request.pairingId) return;
    const change = { pairingRequest: undefined };
    if (reason === PairingEnd.Denied) change.deniedAt = now();
    store.update(change);
  };

  /** When Zendo takes pairings again, from the seconds it gave, `retryAfter`. */
  const readRetryAt = (retryAfter) => (
    Number.isFinite(retryAfter) && retryAfter > 0 ? now() + retryAfter * 1000 : undefined
  );

  /**
   * Asks Zendo to ask the person to pair the app, offering the bridge's suites, and keeps the request
   * it makes, with the suites offered and the one Zendo chose.
   */
  const requestPairing = async (signal) => {
    const suites = [...OFFERED_SUITES];
    // Kept with the request: the pairing binds the name and version exactly as they were sent.
    const sentApp = { name: app.name, version: app.version };
    const answer = await post({
      target,
      path: '/pair',
      body: { app: sentApp, suites },
      signal,
      answerTimeoutMs: ANSWER_TIMEOUT_MS,
    });
    if (isAnswer(answer, 409, 'busy')) throw new PairingEndedError(PairingEnd.Busy);
    if (isAnswer(answer, 429, 'slow down')) {
      throw new PairingEndedError(PairingEnd.NotTakingPairings, { retryAt: readRetryAt(answer.body.retryAfter) });
    }
    if (answer.status !== 200) throw toDeviceError(answer);
    const { pairingId, suite, expiresIn } = answer.body ?? {};
    if (!isRandomId(pairingId)) throw new DeviceError(answer.status, 'no pairing id');
    if (!isOfferedSuite(suite)) throw new DeviceError(answer.status, 'no suite the bridge offered');

    const seconds = Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : DEFAULT_REQUEST_SECONDS;
    const request = {
      pairingId, app: sentApp, suites, suite, expiresAt: now() + seconds * 1000, triesUsed: 0,
    };
    store.update({ pairingRequest: request, deniedAt: undefined });
    return request;
  };

  /**
   * Asks Zendo about the request kept in the store, if it's still open, and resolves with it while
   * Zendo still has it. Forgets a request Zendo has ended, and rejects with `PairingEndedError` when
   * the person denied the app.
   */
  const checkKeptRequest = async (signal) => {
    const request = readOpenRequest();
    if (!request) return undefined;
    const answer = await postToRequest(request, 'status', {}, signal);
    if (isAnswer(answer, 404, 'expired')) {
      endRequest(request, PairingEnd.Expired);
      return undefined;
    }
    if (isAnswer(answer, 403, 'denied')) {
      endRequest(request, PairingEnd.Denied);
      throw new PairingEndedError(PairingEnd.Denied);
    }
    if (answer.status !== 200) throw toDeviceError(answer);
    return request;
  };

  /**
   * Serves the code page for `request`, opens the browser on it, and resolves with the pairing once
   * the person has typed the code. Rejects with `PairingEndedError` when the request ends otherwise.
   */
  const askForCode = (request, { signal, onCodePageOpen }) => new Promise((resolve, reject) => {
    let { triesUsed = 0 } = request;
    let hasEnded = false;
    let isTryingCode = false;
    let page;
    let timer;
    let statusTimer;

    const postStep = (step, body) => postToRequest(request, step, body, signal);

    const createProver = (code) => createPairingProver({
      code,
      identity: { pairingId: request.pairingId, appName: request.app.name, appVersion: request.app.version },
      offeredSuites: request.suites,
      suite: request.suite,
      randomBytes,
    });

    function finish(settle) {
      if (hasEnded) return;
      hasEnded = true;
      clearTimeout(timer);
      clearTimeout(statusTimer);
      signal?.removeEventListener('abort', stop);
      settle();
    }

    function stop() {
      page?.close();
      finish(() => reject(createAbortError()));
    }

    /** Ends the request: Zendo has stopped showing its code. */
    const end = (reason) => {
      endRequest(request, reason);
      finish(() => reject(new PairingEndedError(reason)));
    };

    const countTry = () => {
      triesUsed += 1;
      if (store.read().pairingRequest?.pairingId === request.pairingId) {
        store.update({ pairingRequest: { ...request, triesUsed } });
      }
    };

    /** Tries `code`: resolves with `{ pairing }`, `{ end }`, `{ isWrong: true }` or `{ isNotShown: true }`. */
    const tryCode = async (code) => {
      const prover = createProver(code);
      const shared = await postStep('share', { share: prover.share });
      if (isAnswer(shared, 409, 'not shown')) return { isNotShown: true };
      countTry();
      const endedOnShare = readPairingEnd(shared);
      if (endedOnShare) return { end: endedOnShare };
      if (shared.status !== 200) throw toDeviceError(shared);
      const result = prover.finish(shared.body);
      if (!result) return { isWrong: true };

      const confirmed = await postStep('confirm', { confirm: result.confirm });
      const endedOnConfirm = readPairingEnd(confirmed);
      if (endedOnConfirm) return { end: endedOnConfirm };
      if (isAnswer(confirmed, 403, 'wrong code')) return { isWrong: true };
      if (confirmed.status !== 200) throw toDeviceError(confirmed);
      if (!isRandomId(confirmed.body?.clientId)) throw new DeviceError(confirmed.status, 'no client id');
      const pairing = { clientId: confirmed.body.clientId, pairingKey: result.pairingKey, suite: request.suite };
      return { pairing };
    };

    /** Sends one more share once the tries are used up, which Zendo answers by ending the request. */
    const endRequestInZendo = async (code) => {
      try {
        await postStep('share', { share: createProver(code).share });
      } catch {
        // Zendo ends the request at its time anyway.
      }
    };

    const onCode = async (typed) => {
      const code = normalisePairingCode(typed);
      if (!isValidPairingCode(code)) return { view: CodePageView.NotACode };
      isTryingCode = true;
      try {
        return await answerCode(code);
      } finally {
        isTryingCode = false;
      }
    };

    const answerCode = async (code) => {
      let outcome;
      try {
        outcome = await tryCode(code);
      } catch (error) {
        if (hasEnded) return { view: CodePageView.Expired };
        if (isUnreachable(error)) return { view: CodePageView.Unreachable };
        finish(() => reject(error));
        return { view: CodePageView.Failed, failure: error.message };
      }

      if (outcome.pairing) {
        store.savePairing(outcome.pairing);
        store.update({ pairingRequest: undefined, deniedAt: undefined });
        log('Paired with Zendo.');
        finish(() => resolve(outcome.pairing));
        return { view: CodePageView.Paired };
      }
      if (outcome.end) {
        end(outcome.end);
        return { view: END_VIEWS[outcome.end] };
      }
      if (outcome.isNotShown) return { view: CodePageView.NotShown };
      const triesLeft = MAX_TRIES - triesUsed;
      if (triesLeft > 0) return { view: CodePageView.WrongCode, triesLeft };
      await endRequestInZendo(code);
      end(PairingEnd.TooManyTries);
      return { view: CodePageView.TooManyTries };
    };

    /**
     * Asks Zendo whether it's still showing the code, one check at a time, until the pairing ends.
     * An answer that ends the request closes the page, unless a code is being tried, whose own answer
     * says how it went. Any other answer, or none, waits for the next check.
     */
    const checkStatus = async () => {
      let answer;
      try {
        answer = await postStep('status', {});
      } catch {
        answer = undefined;
      }
      if (hasEnded) return;
      const ended = answer && !isTryingCode ? readPairingEnd(answer) : undefined;
      if (ended) {
        page?.close();
        end(ended);
        return;
      }
      statusTimer = setTimeout(checkStatus, statusCheckMs);
      statusTimer.unref();
    };

    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }
    signal?.addEventListener('abort', stop, { once: true });
    timer = setTimeout(() => {
      page?.close();
      end(PairingEnd.Expired);
    }, Math.max(0, request.expiresAt - now()));
    timer.unref();

    startCodePage({ appName: app.name, onCode }).then(async (started) => {
      if (hasEnded) {
        started.close();
        return;
      }
      page = started;
      log(`Pairing with Zendo: tap Pair in Zendo to see the code, and type it in ${page.url}`);
      try {
        await openBrowser(page.url);
      } catch (error) {
        log(`Can't open the browser (${error.message}): open ${page.url} to type the code.`);
      }
      if (hasEnded) return;
      onCodePageOpen?.();
      statusTimer = setTimeout(checkStatus, statusCheckMs);
      statusTimer.unref();
    }, (error) => finish(() => reject(error)));
  });

  /**
   * Pairs the app with Zendo, and resolves with the pairing, `{ clientId, pairingKey, suite }`, once
   * it's kept in the store. While Zendo still has a request, as its status says, picks it up, opening
   * the code page on it again, as Zendo has one at a time; otherwise asks Zendo for a new one, unless
   * the person denied the app lately. Rejects with `PairingEndedError` when the pairing ends without
   * pairing the app. `onCodePageOpen` is called once the code page is open.
   */
  const pair = async ({ signal, onCodePageOpen } = {}) => {
    let request = await checkKeptRequest(signal);
    if (request) {
      log('Zendo still has a pairing request for this app: opening the code page on it again.');
    } else if (hasDeniedLately()) {
      throw new PairingEndedError(PairingEnd.DeniedLately);
    } else {
      request = await requestPairing(signal);
    }
    return askForCode(request, { signal, onCodePageOpen });
  };

  return { pair, hasDeniedLately };
};
