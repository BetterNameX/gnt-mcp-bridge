import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { readAppName, toFolderName } from '../server/ai-app.js';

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
