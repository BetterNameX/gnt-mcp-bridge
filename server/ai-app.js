/*
 * Which AI app this copy of the bridge serves. Each app is approved in Zendo and signed in on its
 * own, so Zendo lists it by its own name, and revoking one leaves the others signed in.
 */

/** The name Zendo shows for the Claude Desktop extension, which Claude Desktop doesn't give. */
export const CLAUDE_DESKTOP_NAME = 'Claude Desktop';

/** The name Zendo shows for an app that gives none. */
const UNNAMED_APP = 'AI App';

/**
 * Reads the name Zendo shows for the AI app, from what it gives as it connects (MCP's `clientInfo`),
 * or "Claude Desktop" for the extension.
 */
export const readAppName = ({ isClaudeDesktopExtension, clientInfo }) => {
  if (isClaudeDesktopExtension) return CLAUDE_DESKTOP_NAME;
  const given = clientInfo?.title?.trim() || clientInfo?.name?.trim();
  return given || UNNAMED_APP;
};

/** Turns the app's name into the name of its folder, such as `claude-desktop` or `claude-code`. */
export const toFolderName = (appName) => {
  const folder = appName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return folder || 'ai-app';
};
