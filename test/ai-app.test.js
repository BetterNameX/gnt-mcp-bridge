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

  it('gives a name to an app that gives none', () => {
    assert.equal(readAppName({ clientInfo: { name: '  ' } }), 'AI App');
    assert.equal(readAppName({}), 'AI App');
  });

  it('cleans the name as Zendo does: whitespace as one space, no control or format characters, single spaces', () => {
    assert.equal(readAppName({ clientInfo: { name: 'My\u0000 App\n' } }), 'My App');
    assert.equal(readAppName({ clientInfo: { name: 'Cur\u200Bsor\u202E \u2028IDE\u2029' } }), 'Cursor IDE');
    assert.equal(readAppName({ clientInfo: { name: ' \u00A0Claude \t  \u3000Code\uFEFF ' } }), 'Claude Code');
    assert.equal(readAppName({ clientInfo: { name: '\u200B\u200D' } }), 'AI App');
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
  it('turns a name into a folder name', () => {
    assert.equal(toFolderName('Claude Desktop'), 'claude-desktop');
    assert.equal(toFolderName('claude-code'), 'claude-code');
    assert.equal(toFolderName('  My App (beta) '), 'my-app-beta');
  });

  it('never leaves the folder it\'s in', () => {
    assert.equal(toFolderName('../..'), 'ai-app');
    assert.equal(toFolderName('a/../../b'), 'a-b');
  });
});
