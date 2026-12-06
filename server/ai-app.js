import { createHash } from 'node:crypto';

/*
 * Which AI app this copy of the bridge serves. Each app is paired with Zendo on its own, so Zendo
 * lists it by its own name, and removing one leaves the others paired.
 */

/** The name Zendo shows for the Claude Desktop extension, which Claude Desktop doesn't give. */
export const CLAUDE_DESKTOP_NAME = 'Claude Desktop';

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
 * Reads the name Zendo shows for the AI app: "Claude Desktop" for the extension; otherwise the name
 * set in the app's MCP config (`configuredName`, from `ZENDO_APP_NAME`), or the one it gives as it
 * connects (MCP's `clientInfo`). `undefined` when the app has none.
 */
export const readAppName = ({ isClaudeDesktopExtension, configuredName, clientInfo }) => {
  if (isClaudeDesktopExtension) return CLAUDE_DESKTOP_NAME;
  return cleanText(configuredName) || cleanText(clientInfo?.title) || cleanText(clientInfo?.name) || undefined;
};

/**
 * Reads the version Zendo shows for the AI app, from its `clientInfo`. None for the extension, whose
 * `clientInfo` names a client inside Claude Desktop (`local-agent-mode-Zendo`), not Claude Desktop.
 */
export const readAppVersion = ({ isClaudeDesktopExtension, clientInfo }) => {
  if (isClaudeDesktopExtension) return undefined;
  return cleanText(clientInfo?.version) || undefined;
};

/** The number of hex characters of the name's SHA-256 a folder name ends with. */
const FOLDER_HASH_LENGTH = 16;

/**
 * Turns the app's name, exactly as the bridge sends it to Zendo, into the name of its folder: the name
 * in lower case, each run of anything but letters and digits a hyphen, none at the ends, or `app` when
 * nothing is left; then a hyphen and the first `FOLDER_HASH_LENGTH` hex characters of the SHA-256 of
 * the name's UTF-8, such as `claude-desktop-6a7fb1177a81f4cf`. So names that differ only in case or
 * punctuation get folders of their own.
 */
export const toFolderName = (appName) => {
  const slug = appName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'app';
  const hash = createHash('sha256').update(appName, 'utf8').digest('hex').slice(0, FOLDER_HASH_LENGTH);
  return `${slug}-${hash}`;
};
