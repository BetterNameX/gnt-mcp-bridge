/*
 * Which AI app this copy of the bridge serves. Each app is paired with Zendo on its own, so Zendo
 * lists it by its own name, and removing one leaves the others paired.
 */

/** The name Zendo shows for the Claude Desktop extension, which Claude Desktop doesn't give. */
export const CLAUDE_DESKTOP_NAME = 'Claude Desktop';

/** The name Zendo shows for an app that gives none. */
const UNNAMED_APP = 'AI App';

/** The longest name or version Zendo keeps, in UTF-16 code units. */
const MAX_TEXT_LENGTH = 50;

/**
 * Cleans a name or version the app gives, as Zendo does, in this order: each run of whitespace, line
 * breaks and line and paragraph separators included, becomes one space; control and format characters
 * are removed; each run of spaces left becomes one space, and the ends are trimmed. Then it keeps no
 * more than Zendo does, cut between characters.
 */
const cleanText = (text) => {
  const cleaned = (typeof text === 'string' ? text : '')
    .replace(/\s+/g, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/ {2,}/g, ' ')
    .trim();
  let kept = '';
  Array.from(cleaned).every((character) => {
    if (kept.length + character.length > MAX_TEXT_LENGTH) return false;
    kept += character;
    return true;
  });
  return kept.trim();
};

/**
 * Reads the name Zendo shows for the AI app, from what it gives as it connects (MCP's `clientInfo`),
 * or "Claude Desktop" for the extension.
 */
export const readAppName = ({ isClaudeDesktopExtension, clientInfo }) => {
  if (isClaudeDesktopExtension) return CLAUDE_DESKTOP_NAME;
  return cleanText(clientInfo?.title) || cleanText(clientInfo?.name) || UNNAMED_APP;
};

/**
 * Reads the version Zendo shows for the AI app, from its `clientInfo`. None for the extension, whose
 * `clientInfo` names a client inside Claude Desktop (`local-agent-mode-Zendo`), not Claude Desktop.
 */
export const readAppVersion = ({ isClaudeDesktopExtension, clientInfo }) => {
  if (isClaudeDesktopExtension) return undefined;
  return cleanText(clientInfo?.version) || undefined;
};

/** Turns the app's name into the name of its folder, such as `claude-desktop` or `claude-code`. */
export const toFolderName = (appName) => {
  const folder = appName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return folder || 'ai-app';
};
