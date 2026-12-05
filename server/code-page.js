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

/** The instruction above the field, in the lines it's shown on. */
const TAP_PAIR_LINES = ['Tap Pair in Zendo on your phone or tablet,', 'then type the code here.'];

const MAX_BODY_BYTES = 1024;

// The floorplan editor's full-screen message: a white card on its navy, in its type, so Zendo's pages
// on the computer look alike. Inter when the computer has it: the page loads nothing from elsewhere.
const PAGE_STYLE = 'body{font:16px Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;'
  + '-webkit-font-smoothing:antialiased;display:flex;min-height:100vh;box-sizing:border-box;align-items:center;'
  + 'justify-content:center;margin:0;padding:2rem;background:#1b3644}'
  + 'main{box-sizing:border-box;width:100%;max-width:24rem;padding:2rem;border-radius:1rem;text-align:center;'
  + 'background:#fff;box-shadow:0 4px 12px rgba(0,0,0,.15)}'
  + 'svg{display:block;width:3rem;height:3rem;margin:0 auto 1rem}.paired{color:#00c950}.not-paired{color:#fb2c36}'
  + 'h1{margin:0 0 .5rem;font-size:1.125rem;line-height:1.75rem;font-weight:700;color:#1d293d}'
  + 'p{margin:0 0 1.5rem;font-size:.875rem;line-height:1.625;color:#62748e}p:last-child{margin-bottom:0}'
  + '.notice{color:#e7000b}'
  + 'input{font:inherit;font-size:1.75rem;letter-spacing:.15em;text-align:center;text-transform:uppercase;'
  + 'box-sizing:border-box;width:100%;padding:.5rem;border:1px solid #e2e8f0;border-radius:.5rem;color:#314158;'
  + 'background:#f1f5f9;outline:none}'
  + 'input:focus{border-color:#2691de;box-shadow:0 0 0 3px rgba(38,145,222,.4)}'
  + 'button{font:inherit;font-size:.875rem;font-weight:500;display:block;box-sizing:border-box;width:100%;'
  + 'margin:1rem 0 0;padding:.625rem 1.5rem;border:0;border-radius:.5rem;color:#fff;background:#2691de;'
  + 'cursor:pointer;transition:background-color .15s}button:hover{background:#1e7bc4}';

/** The floorplan editor's icons: a tick once the app is paired, an exclamation mark when it wasn't. */
const PAIRED_ICON = '<svg class="paired" aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M12 0a12 12 0 1 0 '
  + '12 12A12 12 0 0 0 12 0Zm6.93 8.2 -6.85 9.29a1 1 0 0 1 -1.43 0.19l-4.89 -3.91a1 1 0 0 1 -0.15 -1.41A1 1 0 0 1 7 '
  + '12.21l4.08 3.26L17.32 7a1 1 0 0 1 1.39 -0.21 1 1 0 0 1 0.22 1.41Z"/></svg>';
const NOT_PAIRED_ICON = '<svg class="not-paired" aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M12 0a12.24 '
  + '12.24 0 0 0 -8.53 3.65A11.85 11.85 0 0 0 0 12.21 11.78 11.78 0 0 0 11.8 24h0.2a12.11 12.11 0 0 0 12 -12.21A11.77 '
  + '11.77 0 0 0 12 0Zm-1.5 16.54A1.48 1.48 0 0 1 12 15a1.53 1.53 0 0 1 1.52 1.47A1.47 1.47 0 0 1 12.05 18a1.53 1.53 0 '
  + '0 1 -1.55 -1.46Zm0.5 -4v-6a1 1 0 0 1 2 0v6a1 1 0 0 1 -2 0Z"/></svg>';

const HTML_ESCAPES = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
};

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (character) => HTML_ESCAPES[character]);

/** Escapes each line of text, and puts a line break between them. */
const writeLines = (lines) => lines.map(escapeHtml).join('<br>');

/** Writes the name an app gives itself in quotes, as a title shows it. */
const quote = (appName) => `"${appName}"`;

/**
 * Writes a page. `title` is a line, or the lines the heading is shown on. `icon` is markup of the
 * page's own, never anything the app sent.
 */
const writePage = ({ title, body, icon = '' }) => {
  const titleLines = Array.isArray(title) ? title : [title];
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + `<title>${escapeHtml(titleLines.join(' '))}</title><style>${PAGE_STYLE}</style></head>`
    + `<body><main>${icon}<h1>${writeLines(titleLines)}</h1>${body}</main></body></html>`;
};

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
      return [`${quote(appName)} is paired`, `You can close this tab and go back to ${appName}.`];
    case CodePageView.Denied:
      return [`${quote(appName)} wasn't paired`, 'Pairing was stopped in Zendo on your phone or tablet. You can close '
        + 'this tab.'];
    case CodePageView.Expired:
      return ['This pairing has ended', `Zendo has stopped showing its code. To pair ${appName}, connect to Zendo `
        + 'from it again. You can close this tab.'];
    case CodePageView.TooManyTries:
      return ['Too many tries', `That was the last try, so Zendo has ended this pairing. To pair ${appName}, `
        + 'connect to Zendo from it again for a new code. You can close this tab.'];
    case CodePageView.Failed:
    default:
      return [`${quote(appName)} wasn't paired`, `Zendo answered with an error: ${failure}. Make sure Zendo is up to `
        + `date on your phone or tablet, then connect to Zendo from ${appName} again.`];
  }
};

const writeAskingPage = (appName, notice) => writePage({
  title: [`Pair ${quote(appName)}`, 'with Zendo'],
  body: `${notice ? `<p class="notice" role="alert">${escapeHtml(notice)}</p>` : ''}`
    + `<p><label for="code">${writeLines(TAP_PAIR_LINES)}</label></p><form method="post">`
    + '<input id="code" name="code" autocomplete="one-time-code" autocapitalize="characters" autocorrect="off" '
    + 'spellcheck="false" maxlength="20" required autofocus><button type="submit">Pair</button></form>',
});

const writeEndPage = (appName, outcome) => {
  const [title, text] = describeEnd(outcome, appName);
  return writePage({
    title,
    body: `<p>${escapeHtml(text)}</p>`,
    icon: outcome.view === CodePageView.Paired ? PAIRED_ICON : NOT_PAIRED_ICON,
  });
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
