import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { readAppName, readAppVersion, toFolderName } from '../server/ai-app.js';

describe('readAppName', () => {
  it('names the Claude Desktop extension "Claude Desktop", whatever Claude Desktop gives', () => {
    const name = readAppName({ isClaudeDesktopExtension: true, clientInfo: { name: 'local-agent-mode-Zendo' } });

    assert.equal(name, 'Claude Desktop');
  });

  it('names another app as it names itself, by its title when it gives one', () => {
    assert.equal(readAppName({ clientInfo: { name: 'claude-code', version: '2.1.0' } }), 'claude-code');
    assert.equal(readAppName({ clientInfo: { name: 'cursor-vscode', title: 'Cursor' } }), 'Cursor');
  });

  it('names an app by ZENDO_APP_NAME before what it gives, cleaned like any other name', () => {
    const clientInfo = { name: 'cursor-vscode', title: 'Cursor' };

    assert.equal(readAppName({ configuredName: 'Cursor (work)', clientInfo }), 'Cursor (work)');
    assert.equal(readAppName({ configuredName: ' Cursor\n\u200Bat work ', clientInfo }), 'Cursor at work');
    assert.equal(readAppName({ configuredName: 'a'.repeat(60), clientInfo }), 'a'.repeat(50));
    assert.equal(readAppName({ configuredName: 'Cursor (work)' }), 'Cursor (work)');
  });

  it('names an app by what it gives when ZENDO_APP_NAME is empty once cleaned', () => {
    const clientInfo = { name: 'cursor-vscode', title: 'Cursor' };

    assert.equal(readAppName({ configuredName: '', clientInfo }), 'Cursor');
    assert.equal(readAppName({ configuredName: ' \u200B\n', clientInfo }), 'Cursor');
    assert.equal(readAppName({ configuredName: undefined, clientInfo }), 'Cursor');
  });

  it('keeps "Claude Desktop" for the extension, whatever ZENDO_APP_NAME says', () => {
    assert.equal(readAppName({ isClaudeDesktopExtension: true, configuredName: 'Claude (work)' }), 'Claude Desktop');
  });

  it('gives no name to an app that gives none, with no ZENDO_APP_NAME', () => {
    assert.equal(readAppName({ clientInfo: { name: '  ' } }), undefined);
    assert.equal(readAppName({ clientInfo: { name: '', title: '\u200B' } }), undefined);
    assert.equal(readAppName({ configuredName: '  ', clientInfo: {} }), undefined);
    assert.equal(readAppName({}), undefined);
  });

  it('cleans the name as Zendo does: whitespace as one space, no control or format characters, single spaces', () => {
    assert.equal(readAppName({ clientInfo: { name: 'My\u0000 App\n' } }), 'My App');
    assert.equal(readAppName({ clientInfo: { name: 'Cur\u200Bsor\u202E \u2028IDE\u2029' } }), 'Cursor IDE');
    assert.equal(readAppName({ clientInfo: { name: ' \u00A0Claude \t  \u3000Code\uFEFF ' } }), 'Claude Code');
    assert.equal(readAppName({ clientInfo: { name: '\u200B\u200D' } }), undefined);
  });

  it('turns line breaks and line and paragraph separators into spaces, and removes other control characters', () => {
    assert.equal(readAppName({ clientInfo: { name: 'Claude\nCode' } }), 'Claude Code');
    assert.equal(readAppName({ clientInfo: { name: 'Claude\r\n\u2028Code\u2029' } }), 'Claude Code');
    assert.equal(readAppName({ clientInfo: { name: 'Claude\u0007Code' } }), 'ClaudeCode');
    assert.equal(readAppName({ clientInfo: { name: 'Claude \u200B Code' } }), 'Claude Code');
  });

  it('keeps 50 UTF-16 code units of the name at most, cut between characters', () => {
    assert.equal(readAppName({ clientInfo: { name: 'a'.repeat(60) } }), 'a'.repeat(50));
    assert.equal(readAppName({ clientInfo: { name: `${'a'.repeat(49)}\u{1F600}` } }), 'a'.repeat(49));
    assert.equal(readAppName({ clientInfo: { name: `${'a'.repeat(48)}\u{1F600}` } }), `${'a'.repeat(48)}\u{1F600}`);
    assert.equal(readAppName({ clientInfo: { name: `${'a'.repeat(49)} b` } }), 'a'.repeat(49));
  });
});

describe('readAppVersion', () => {
  it('reads the version an app gives, but none for the Claude Desktop extension', () => {
    assert.equal(readAppVersion({ clientInfo: { name: 'claude-code', version: ' 2.1.0 ' } }), '2.1.0');
    assert.equal(readAppVersion({ clientInfo: { name: 'claude-code', version: '2.1.0\u202E (beta)' } }), '2.1.0 (beta)');
    assert.equal(readAppVersion({ clientInfo: { name: 'claude-code', version: '1'.repeat(60) } }), '1'.repeat(50));
    assert.equal(readAppVersion({ clientInfo: { name: 'claude-code' } }), undefined);
    assert.equal(readAppVersion({ isClaudeDesktopExtension: true, clientInfo: { version: '1.0.0' } }), undefined);
  });
});

describe('toFolderName', () => {
  /** The first 16 hex characters of the SHA-256 of `text` as UTF-8. */
  const hashName = (text) => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex').slice(0, 16);

  it('names the folder after the name, then a hyphen and the start of its SHA-256', () => {
    assert.equal(toFolderName('Claude Desktop'), 'claude-desktop-6a7fb1177a81f4cf');
    assert.equal(toFolderName('claude-code'), 'claude-code-28e174396028f226');
    assert.equal(toFolderName('My App (beta)'), 'my-app-beta-996aaef8267c379b');
  });

  it('hashes the exact name, as UTF-8', () => {
    assert.equal(toFolderName('Café Zendo 2.0'), 'caf-zendo-2-0-743b5a1e4980284a');
    assert.equal(toFolderName('\u{1F600} Bot'), 'bot-c4178bac934f954d');
    assert.equal(toFolderName('Claude Code'), `claude-code-${hashName('Claude Code')}`);
  });

  it('gives names that differ only in case or punctuation folders of their own', () => {
    const folders = ['Claude Code', 'claude-code', 'CLAUDE CODE!', 'claude code'].map(toFolderName);

    assert.equal(new Set(folders).size, folders.length);
    folders.forEach((folder) => assert.match(folder, /^claude-code-[0-9a-f]{16}$/));
  });

  it('names the folder "app" before the hash when no letter or digit is left of the name', () => {
    assert.equal(toFolderName('ü'), 'app-607474ca475a9724');
    assert.equal(toFolderName('!!!'), `app-${hashName('!!!')}`);
  });

  it('never leaves the folder it\'s in', () => {
    assert.equal(toFolderName('../..'), 'app-0cfd1c96cbc0c0e0');
    assert.equal(toFolderName('a/../../b'), `a-b-${hashName('a/../../b')}`);
  });
});
