import { ConnectionState } from './zendo-connection.js';

/**
 * Tells Claude what the person needs to do when one of Zendo's tools is called while Zendo isn't
 * connected, from the state it's in. Written for the model.
 */
export const describeNotConnected = (state, address) => {
  switch (state) {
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
 * Says why the extension couldn't start, for the person: Claude Desktop shows it in its logs. It
 * starts again by itself after a while.
 */
export const describeStartFailure = (state, address) => {
  const startAgain = 'Claude tries again by itself after a few minutes. To try straight away, turn the Zendo '
    + 'extension off and on in Claude\'s Settings > Extensions.';
  if (state === ConnectionState.Offline) {
    return `Can't reach Zendo at ${address}. Open Zendo on your phone or tablet, turn on Settings > MCP Server, `
      + `and keep Zendo open, on the same network as this computer. ${startAgain}`;
  }
  return 'Claude isn\'t approved in Zendo. When Claude starts, your browser opens and Zendo asks you to approve it '
    + 'on your phone or tablet, at most once every 10 minutes. To ask again, turn the Zendo extension off and on '
    + 'in Claude\'s Settings > Extensions.';
};
