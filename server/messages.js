import { PairingEnd } from './pairing.js';
import { ConnectionState } from './zendo-connection.js';

/** Says how long until `retryAt`, in minutes, rounded up: "in 3 minutes". */
const describeRetryWait = (retryAt, now) => {
  if (retryAt === undefined) return 'in a few minutes';
  const minutes = Math.max(1, Math.ceil((retryAt - now) / (60 * 1000)));
  return minutes === 1 ? 'in 1 minute' : `in ${minutes} minutes`;
};

/** Tells the model a tool call may not have run, as Zendo's connection restarted while it was sent. */
export const describeConnectionRestarted = () => 'Zendo\'s connection restarted, so this request may not have run. '
  + 'Check whether it did before trying it again.';

/**
 * Tells the model what the person needs to do when one of Zendo's tools is called while Zendo isn't
 * connected, from the state it's in, the app's name, how the last pairing ended (`pairingEnd`), and
 * when Zendo takes pairings again (`retryAt`).
 */
export const describeNotConnected = (state, {
  address, appName, failure, pairingEnd, retryAt, now = Date.now(),
}) => {
  switch (state) {
    case ConnectionState.Failed:
      return `Zendo answered with an error: ${failure}. Ask the person to check that Zendo is up to date on their `
        + 'phone or tablet, then try again.';
    case ConnectionState.Pairing:
      return `${appName} isn't paired with Zendo yet. The browser has opened a page on this computer that asks for `
        + 'the code Zendo shows on the person\'s phone or tablet once they tap Pair there. Ask them to tap Pair and '
        + 'type the code in that page, then try again.';
    case ConnectionState.NeedsPairing:
      if (pairingEnd === PairingEnd.Busy) {
        return 'Zendo is pairing another AI app, and pairs one at a time. Ask the person to finish pairing it, or to '
          + 'stop it on their phone or tablet, then try again.';
      }
      if (pairingEnd === PairingEnd.Denied || pairingEnd === PairingEnd.DeniedLately) {
        return `The person stopped pairing ${appName} in Zendo, so Zendo isn't asked again for 10 minutes after that. If they `
          + 'want to use Zendo here, try again once the 10 minutes are up.';
      }
      if (pairingEnd === PairingEnd.NotTakingPairings) {
        return `Zendo isn't taking new pairings for a while, so ${appName} can't pair with it yet. Try again `
          + `${describeRetryWait(retryAt, now)}.`;
      }
      return `Zendo can be reached, but ${appName} isn't paired with it. Try again: the browser opens a page on this `
        + 'computer, and Zendo asks on the person\'s phone or tablet. Once they tap Pair there, Zendo shows a code '
        + 'for them to type in the page.';
    case ConnectionState.Offline:
    default:
      return `Zendo can't be reached at ${address}. Ask the person to open Zendo on their phone or tablet, `
        + 'turn on the MCP server in Settings > MCP Server, and keep Zendo open, with this computer on the same '
        + 'network. Then try again.';
  }
};

/** Says why the bridge doesn't start for an AI app that gives no name, and how to give it one, for the person. */
export const describeUnnamedApp = () => 'This AI app doesn\'t give its name, so it can\'t pair with Zendo. Set '
  + 'ZENDO_APP_NAME in its MCP config to give it one, such as "env": { "ZENDO_APP_NAME": "My AI app" }. Then '
  + 'connect to Zendo again from your AI app.';

/** Tells the person how to connect again, for the start failure. */
const describeConnectingAgain = (isClaudeDesktopExtension) => (isClaudeDesktopExtension
  ? 'turn the Zendo extension off and on in Claude\'s Settings > Extensions'
  : 'connect to Zendo again from your AI app, such as with /mcp in Claude Code');

/** How the person pairs the app once it connects again. */
const TYPE_THE_CODE = 'tap Pair in Zendo on your phone or tablet to see the code, and type it in the page your '
  + 'browser opens';

/**
 * Says why the bridge couldn't start, for the person: the AI app shows it in its logs. Claude Desktop
 * starts the extension again by itself after a while; other apps connect again when asked.
 */
export const describeStartFailure = (state, address, {
  appName, isClaudeDesktopExtension, failure, pairingEnd, retryAt, now = Date.now(),
}) => {
  const tryAgain = isClaudeDesktopExtension
    ? 'Claude tries again by itself after a few minutes. To try straight away, turn the Zendo extension off and '
      + 'on in Claude\'s Settings > Extensions.'
    : 'Then connect to Zendo again from your AI app, such as with /mcp in Claude Code.';
  const connectAgain = describeConnectingAgain(isClaudeDesktopExtension);

  switch (state) {
    case ConnectionState.Failed:
      return `Zendo at ${address} answered with an error: ${failure}. Make sure Zendo is up to date on your phone `
        + `or tablet. ${tryAgain}`;
    case ConnectionState.Offline:
      return `Can't reach Zendo at ${address}. Open Zendo on your phone or tablet, turn on Settings > MCP Server, `
        + `and keep Zendo open, on the same network as this computer. ${tryAgain}`;
    case ConnectionState.Pairing:
      return `${appName} isn't paired with Zendo yet. Tap Pair in Zendo on your phone or tablet to see the code, and `
        + `type it in the page your browser opened. If that page has closed, ${connectAgain}: it opens again, and `
        + 'Zendo keeps the same code for 5 minutes.';
    default:
      break;
  }

  if (pairingEnd === PairingEnd.Busy) {
    return 'Zendo is pairing another AI app, and pairs one at a time. Finish pairing it, or stop it on your phone or '
      + `tablet. ${tryAgain}`;
  }
  if (pairingEnd === PairingEnd.Denied || pairingEnd === PairingEnd.DeniedLately) {
    return `Pairing ${appName} was stopped in Zendo, so Zendo isn't asked again for 10 minutes. To pair it after that, `
      + `${connectAgain}, then ${TYPE_THE_CODE}.`;
  }
  if (pairingEnd === PairingEnd.NotTakingPairings) {
    return `Zendo isn't taking new pairings for a while, so ${appName} can't pair with it yet. Try again `
      + `${describeRetryWait(retryAt, now)}: ${connectAgain}.`;
  }
  return `${appName} isn't paired with Zendo. To pair it, ${connectAgain}, then ${TYPE_THE_CODE}.`;
};
