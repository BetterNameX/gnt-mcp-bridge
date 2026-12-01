import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { ZENDO_PORT, readZendoAddress } from '../server/address.js';

describe('readZendoAddress', () => {
  it('reads the address Zendo shows', () => {
    assert.deepEqual(readZendoAddress('http://192.168.1.20:9364/mcp'), { host: '192.168.1.20', port: 9364 });
  });

  it('takes an IP address alone, or with a port, and trims spaces', () => {
    assert.deepEqual(readZendoAddress(' 192.168.1.20 '), { host: '192.168.1.20', port: ZENDO_PORT });
    assert.deepEqual(readZendoAddress('192.168.1.20:9365'), { host: '192.168.1.20', port: 9365 });
    assert.deepEqual(readZendoAddress('localhost'), { host: 'localhost', port: ZENDO_PORT });
  });

  it('takes an IPv6 address', () => {
    assert.deepEqual(readZendoAddress('http://[fe80::1]:9364/mcp'), { host: 'fe80::1', port: 9364 });
  });

  it('says where to find the address when there is none, or it can\'t be used', () => {
    assert.throws(() => readZendoAddress(''), /Settings > MCP Server/);
    assert.throws(() => readZendoAddress(undefined), /Settings > MCP Server/);
    assert.throws(() => readZendoAddress('https://192.168.1.20:9364/mcp'), /isn't a Zendo address/);
    assert.throws(() => readZendoAddress('http://'), /isn't a Zendo address/);
  });
});
