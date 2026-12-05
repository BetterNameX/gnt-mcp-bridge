import { Buffer } from 'node:buffer';
import http from 'node:http';

import { createRandomId, secureRandomBytes } from './pairing-encoding.js';

/*
 * The page the bridge opens in the browser to pair an app: it asks for the code Zendo shows on the
 * phone or tablet once the person taps Pair there, as a plain form that posts the field `code` back
 * to the same address. Served on 127.0.0.1, on a port the system picks, at a path made for this page.
 * In English.
 */

/** What the page shows after a code is typed. The first four ask for the code again; the others end the page. */
export const CodePageView = Object.freeze({
  NotACode: 'notACode',
  WrongCode: 'wrongCode',
  Unreachable: 'unreachable',
  NotShown: 'notShown',
  Paired: 'paired',
  Denied: 'denied',
  Expired: 'expired',
  TooManyTries: 'tooManyTries',
  Failed: 'failed',
});

const ASKING_VIEWS = new Set([
  CodePageView.NotACode, CodePageView.WrongCode, CodePageView.Unreachable, CodePageView.NotShown,
]);

const TAP_PAIR = 'Tap Pair in Zendo on your phone or tablet to see the code, then type it here.';

const MAX_BODY_BYTES = 1024;

const PAGE_STYLE = 'body{font:17px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;display:flex;'
  + 'min-height:100vh;align-items:center;justify-content:center;margin:0;color:#1c1c1e;background:#f2f2f7}'
  + '@media(prefers-color-scheme:dark){body{color:#f2f2f7;background:#1c1c1e}}'
  + 'main{max-width:28rem;padding:2rem;text-align:center}'
  + 'input{font:inherit;font-size:1.75rem;letter-spacing:.15em;text-align:center;text-transform:uppercase;'
  + 'width:9ch;padding:.5rem;border:1px solid #8e8e93;border-radius:.5rem}'
  + 'button{font:inherit;display:block;margin:1.25rem auto 0;padding:.6rem 2rem;border:0;border-radius:.5rem;'
  + 'color:#fff;background:#007aff;cursor:pointer}.notice{color:#d70015}'
  + '@media(prefers-color-scheme:dark){.notice{color:#ff6961}}';

const HTML_ESCAPES = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
};

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (character) => HTML_ESCAPES[character]);

const writePage = (title, body) => '<!doctype html><html lang="en"><head><meta charset="utf-8">'
  + '<meta name="viewport" content="width=device-width, initial-scale=1">'
  + `<title>${escapeHtml(title)}</title><style>${PAGE_STYLE}</style></head>`
  + `<body><main><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`;

const describeTriesLeft = (triesLeft) => (
  triesLeft === 1 ? 'You have 1 try left.' : `You have ${triesLeft} tries left.`
);

/** The notice above the form when the page asks for the code again. */
const describeNotice = ({ view, triesLeft }) => {
  switch (view) {
    case CodePageView.NotACode:
      return 'That isn\'t a code Zendo shows. It has 6 letters and digits, such as K7R 4XM, and never a 0, an O '
        + 'or an I.';
    case CodePageView.WrongCode:
      return `That isn't the code Zendo shows. ${describeTriesLeft(triesLeft)}`;
    case CodePageView.Unreachable:
      return 'Can\'t reach Zendo. Check that it\'s open on your phone or tablet with the MCP server on, and that '
        + 'this computer is on the same network, then type the code again.';
    case CodePageView.NotShown:
      return 'Zendo isn\'t showing the code yet. Tap Pair on your phone or tablet first.';
    default:
      return undefined;
  }
};

/** The title and text of the page once it has ended. */
const describeEnd = ({ view, failure }, appName) => {
  switch (view) {
    case CodePageView.Paired:
      return [`${appName} is paired with Zendo`, `You can close this tab and go back to ${appName}.`];
    case CodePageView.Denied:
      return [`${appName} wasn't paired`, 'It was denied in Zendo. You can close this tab.'];
    case CodePageView.Expired:
      return ['This pairing has ended', `Zendo has stopped showing its code. To pair ${appName}, connect to Zendo `
        + 'from it again. You can close this tab.'];
    case CodePageView.TooManyTries:
      return ['Too many tries', `That was the last try, so Zendo has ended this pairing. To pair ${appName}, `
        + 'connect to Zendo from it again for a new code. You can close this tab.'];
    case CodePageView.Failed:
    default:
      return [`${appName} wasn't paired`, `Zendo answered with an error: ${failure}. Make sure Zendo is up to date on `
        + `your phone or tablet, then connect to Zendo from ${appName} again.`];
  }
};

const writeAskingPage = (appName, notice) => writePage(
  `Pair ${appName} with Zendo`,
  `${notice ? `<p class="notice" role="alert">${escapeHtml(notice)}</p>` : ''}`
    + `<form method="post"><p><label for="code">${escapeHtml(TAP_PAIR)}</label></p>`
    + '<input id="code" name="code" autocomplete="one-time-code" autocapitalize="characters" autocorrect="off" '
    + 'spellcheck="false" maxlength="20" required autofocus><button type="submit">Pair</button></form>',
);

const writeEndPage = (appName, outcome) => {
  const [title, text] = describeEnd(outcome, appName);
  return writePage(title, `<p>${escapeHtml(text)}</p>`);
};

// Each answer closes its connection, so the server stops as soon as the page ends.
const answerWithPage = (res, status, html) => {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': 'default-src \'none\'; style-src \'unsafe-inline\'; form-action \'self\'; '
      + 'frame-ancestors \'none\'',
    connection: 'close',
  });
  res.end(html);
};

const answerEmpty = (res, status) => res.writeHead(status, { connection: 'close' }).end();

/** Reads a form's body, up to `MAX_BODY_BYTES`. `undefined` when it's longer. */
const readForm = (req) => new Promise((resolve, reject) => {
  const chunks = [];
  let length = 0;
  req.on('data', (chunk) => {
    length += chunk.length;
    if (length <= MAX_BODY_BYTES) chunks.push(chunk);
  });
  req.once('error', reject);
  req.once('end', () => {
    resolve(length > MAX_BODY_BYTES ? undefined : new URLSearchParams(Buffer.concat(chunks).toString('utf8')));
  });
});

/**
 * Starts the code page for `appName`. `onCode(typed)` is called with each code posted, one at a
 * time, and resolves with what the page shows next: `{ view, triesLeft, failure }`. Once it's a
 * view that ends the page, the page answers with it and stops. Resolves once the page is served,
 * with its address, `url`, and `close`, which stops it.
 */
export const startCodePage = ({ appName, onCode }) => new Promise((resolve, reject) => {
  const pagePath = `/pair/${createRandomId(secureRandomBytes)}`;
  let origins;
  let hasEnded = false;
  let queue = Promise.resolve();

  const server = http.createServer();
  const close = () => {
    hasEnded = true;
    server.close();
    server.closeIdleConnections();
  };

  /** Runs `task` once the codes posted before it have been answered. */
  const enqueue = (task) => {
    const run = queue.then(task);
    queue = run.catch(() => {});
    return run;
  };

  const answerCode = async (typed) => {
    if (hasEnded) return writeEndPage(appName, { view: CodePageView.Expired });
    const outcome = await onCode(typed);
    if (ASKING_VIEWS.has(outcome.view)) return writeAskingPage(appName, describeNotice(outcome));
    close();
    return writeEndPage(appName, outcome);
  };

  server.on('request', async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== pagePath || !origins.hosts.includes(req.headers.host)) {
      answerEmpty(res, 404);
      return;
    }
    if (req.method === 'GET') {
      answerWithPage(res, 200, writeAskingPage(appName));
      return;
    }
    if (req.method !== 'POST') {
      answerEmpty(res, 405);
      return;
    }
    const { origin } = req.headers;
    if (origin !== undefined && !origins.pages.includes(origin)) {
      answerEmpty(res, 403);
      return;
    }

    try {
      const form = await readForm(req);
      if (!form) {
        answerEmpty(res, 413);
        return;
      }
      answerWithPage(res, 200, await enqueue(() => answerCode(form.get('code') ?? '')));
    } catch {
      answerEmpty(res, 500);
    }
  });

  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    server.off('error', reject);
    const { port } = server.address();
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    origins = { hosts, pages: hosts.map((host) => `http://${host}`) };
    resolve({ url: `http://127.0.0.1:${port}${pagePath}`, close });
  });
});
