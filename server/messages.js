import { ConnectionState } from './zendo-connection.js';

/**
 * Tells Claude what the person needs to do when one of Zendo's tools is called while Zendo isn't
 * connected, from the state it's in. Written for the model.
 */
export const describeNotConnected = (state, address, failure) => {
  switch (state) {
    case ConnectionState.Failed:
      return `Zendo answered with an error: ${failure}. Ask the person to check that Zendo is up to date on their `
        + 'phone or tablet, then try again.';
    case ConnectionState.SigningIn:
      return 'The browser has opened on Zendo\'s sign-in, and Zendo is asking the person, on their phone or tablet, '
        + 'to approve Claude. Ask them to check that their computer shows the same code and tap Approve, then try '
        + 'again.';
    case ConnectionState.NeedsSignIn:
      return 'Zendo can be reached, but Claude has to be approved again. Try again: the browser opens, and Zendo '
        + 'asks the person to approve Claude on their phone or tablet.';
    case ConnectionState.Offline:
    default:
      return `Zendo can't be reached at ${address}. Ask the person to open Zendo on their phone or tablet, `
        + 'turn on the MCP server in Settings > MCP Server, and keep Zendo open, with this computer on the same '
        + 'network. Then try again.';
  }
};

/**
 * Says why the bridge couldn't start, for the person: the AI app shows it in its logs. Claude Desktop
 * starts the extension again by itself after a while; other apps connect again when asked.
 */
export const describeStartFailure = (state, address, { appName, isClaudeDesktopExtension, failure }) => {
  const tryAgain = isClaudeDesktopExtension
    ? 'Claude tries again by itself after a few minutes. To try straight away, turn the Zendo extension off and '
      + 'on in Claude\'s Settings > Extensions.'
    : 'Then connect to Zendo again from your AI app, such as with /mcp in Claude Code.';
  if (state === ConnectionState.Failed) {
    return `Zendo at ${address} answered with an error: ${failure}. Make sure Zendo is up to date on your phone `
      + `or tablet. ${tryAgain}`;
  }
  if (state === ConnectionState.Offline) {
    return `Can't reach Zendo at ${address}. Open Zendo on your phone or tablet, turn on Settings > MCP Server, `
      + `and keep Zendo open, on the same network as this computer. ${tryAgain}`;
  }
  const askAgain = isClaudeDesktopExtension
    ? 'Turn the Zendo extension off and on in Claude\'s Settings > Extensions,'
    : 'Connect to Zendo again from your AI app, such as with /mcp in Claude Code,';
  return `${appName} isn't approved in Zendo. ${askAgain} then approve it on your phone or tablet: Zendo `
    + 'asks again, or goes on asking if it still is. After you deny it, Zendo isn\'t asked again for 10 minutes.';
};
