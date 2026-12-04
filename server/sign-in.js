import crypto from 'node:crypto';
import http from 'node:http';

/*
 * The app's side of signing in to Zendo, as the MCP SDK asks for it (its OAuthClientProvider): what
 * it registers as, where Zendo sends the browser back to, and where the tokens are kept. Zendo asks
 * the person to approve the app on their phone or tablet, then sends the browser back here with a
 * code, which the SDK swaps for tokens.
 */

/** How long to wait for the browser to come back: as long as Zendo waits for the person, and a little more. */
const SIGN_IN_WAIT_MS = 6 * 60 * 1000;

const PAGE_STYLE = 'body{font:17px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;display:flex;'
  + 'min-height:100vh;align-items:center;justify-content:center;margin:0;color:#1c1c1e;background:#f2f2f7}'
  + '@media(prefers-color-scheme:dark){body{color:#f2f2f7;background:#1c1c1e}}main{max-width:28rem;padding:2rem;text-align:center}';

const HTML_ESCAPES = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
};

/** Escapes text for a page: the app's name is what the app gives. */
const escapeHtml = (text) => text.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character]);

const writePage = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8">`
  + `<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>`
  + `<style>${PAGE_STYLE}</style></head><body><main><h1>${title}</h1><p>${body}</p></main></body></html>`;

// Each answer closes its connection: a browser that kept it open would bring a later sign-in back to
// this copy of the extension, which has finished its own.
const answerWithPage = (res, status, title, body) => {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', connection: 'close' });
  res.end(writePage(title, body));
};

/** Creates the sign-in, keeping what it shares with other copies of the extension in `store`. */
export const createSignIn = ({
  store, callbackPort, clientName, openBrowser, waitMs = SIGN_IN_WAIT_MS,
}) => {
  const redirectUrl = `http://127.0.0.1:${callbackPort}/callback`;
  const appName = escapeHtml(clientName);
  // Kept in memory, not in the store: each copy's sign-in under way is its own.
  let authorizationUrl;
  let codeVerifier;
  let expectedState;
  // The tokens last read, to tell whether another copy has refreshed them since.
  let lastTokens;

  const provider = {
    get redirectUrl() {
      return redirectUrl;
    },
    get clientMetadata() {
      return {
        client_name: clientName,
        redirect_uris: [redirectUrl],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      };
    },
    state: () => {
      expectedState = crypto.randomBytes(16).toString('base64url');
      return expectedState;
    },
    clientInformation: () => store.read().clientInformation,
    saveClientInformation: (clientInformation) => store.update({ clientInformation }),
    tokens: () => {
      lastTokens = store.read().tokens;
      return lastTokens;
    },
    saveTokens: (tokens) => {
      lastTokens = tokens;
      store.update({ tokens });
    },
    redirectToAuthorization: (url) => {
      authorizationUrl = url;
    },
    saveCodeVerifier: (verifier) => {
      codeVerifier = verifier;
    },
    codeVerifier: () => {
      if (!codeVerifier) throw new Error('No sign-in is under way');
      return codeVerifier;
    },
    invalidateCredentials: (scope) => {
      switch (scope) {
        case 'all':
          store.update({ clientInformation: undefined, tokens: undefined });
          codeVerifier = undefined;
          return;
        case 'client':
          store.update({ clientInformation: undefined });
          return;
        case 'tokens': {
          // Another copy may have refreshed them since this one read them: those still work.
          const isStillTheSame = store.read().tokens?.access_token === lastTokens?.access_token;
          if (isStillTheSame) store.update({ tokens: undefined });
          return;
        }
        case 'verifier':
          codeVerifier = undefined;
          return;
        default:
          // Nothing else is kept.
      }
    },
  };

  /**
   * Listens for the browser coming back from Zendo. Resolves once it listens, with `code`, which
   * resolves with the code the browser brings.
   */
  const listenForCode = () => new Promise((resolveListening, rejectListening) => {
    let resolveCode;
    let rejectCode;
    const code = new Promise((resolve, reject) => {
      resolveCode = resolve;
      rejectCode = reject;
    });
    // Rejected before the caller waits for it when the person answers quickly: it still sees it.
    code.catch(() => {});

    let timer;
    const finish = (settle) => {
      clearTimeout(timer);
      server.close();
      server.closeIdleConnections();
      settle();
    };

    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', redirectUrl);
      if (url.pathname !== '/callback') {
        res.writeHead(404, { connection: 'close' }).end();
        return;
      }
      if (url.searchParams.get('state') !== expectedState) {
        answerWithPage(res, 400, 'This sign-in is out of date', `You can close this tab, and connect again from ${appName}.`);
        return;
      }

      const receivedCode = url.searchParams.get('code');
      if (!receivedCode) {
        answerWithPage(res, 200, `${appName} wasn't connected`, 'It wasn\'t approved in Zendo. You can close this tab.');
        finish(() => rejectCode(new Error(`Sign-in ended without approval: ${url.searchParams.get('error') ?? 'no code'}`)));
        return;
      }
      answerWithPage(res, 200, `${appName} is connected to Zendo`, `You can close this tab and go back to ${appName}.`);
      finish(() => resolveCode(receivedCode));
    });

    server.once('error', rejectListening);
    server.listen(callbackPort, '127.0.0.1', () => {
      server.off('error', rejectListening);
      timer = setTimeout(() => finish(() => rejectCode(new Error('Sign-in timed out'))), waitMs);
      timer.unref();
      resolveListening({ code });
    });
  });

  /**
   * Signs in: opens the browser on the sign-in page the SDK prepared, where Zendo asks the person to
   * approve the app, and resolves with the code the browser comes back with.
   */
  const takeAuthorizationCode = async () => {
    if (!authorizationUrl) throw new Error('No sign-in page to open');
    const { code } = await listenForCode();
    await openBrowser(authorizationUrl.href);
    return code;
  };

  return { provider, takeAuthorizationCode };
};
