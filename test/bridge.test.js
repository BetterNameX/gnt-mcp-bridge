import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { createBridge } from '../server/bridge.js';
import { ConnectionState, NotConnectedError } from '../server/zendo-connection.js';

const ZENDO_TOOL = { name: 'get_property', inputSchema: { type: 'object', properties: {} } };
const ADDRESS = '192.168.1.20:9364';

/** A stand-in for the connection to Zendo, whose state the test sets. */
const createFakeConnection = ({ state = ConnectionState.Connected, onTryConnect = async () => {} } = {}) => {
  const listeners = new Set();
  const fake = {
    state,
    calls: [],
    tryConnect: (options) => {
      fake.calls.push(['tryConnect', options]);
      return onTryConnect(fake, options);
    },
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    listTools: async () => {
      if (fake.state !== ConnectionState.Connected) throw new NotConnectedError(fake.state);
      return { tools: [ZENDO_TOOL] };
    },
    callTool: async (params) => {
      if (fake.state !== ConnectionState.Connected) throw new NotConnectedError(fake.state);
      return { content: [{ type: 'text', text: `Zendo ran ${params.name}` }] };
    },
    setState: (next) => {
      fake.state = next;
      listeners.forEach((listener) => listener(next));
    },
  };
  return fake;
};

const connectClaude = async (connection) => {
  const bridge = createBridge({
    connection, version: '1.1.0', address: ADDRESS, instructions: 'Call get_property first.',
  });
  const [claudeTransport, bridgeTransport] = InMemoryTransport.createLinkedPair();
  const claude = new Client({ name: 'claude', version: '1.0.0' }, { capabilities: {} });
  await Promise.all([bridge.connect(bridgeTransport), claude.connect(claudeTransport)]);
  return claude;
};

const readText = (result) => result.content.map((part) => part.text).join('\n');

describe('createBridge', () => {
  it('passes on Zendo\'s instructions and tools', async () => {
    const claude = await connectClaude(createFakeConnection());

    assert.equal(claude.getInstructions(), 'Call get_property first.');
    assert.deepEqual((await claude.listTools()).tools.map((tool) => tool.name), ['get_property']);
  });

  it('passes a tool call on to Zendo', async () => {
    const claude = await connectClaude(createFakeConnection());

    const result = await claude.callTool({ name: 'get_property', arguments: {} });

    assert.equal(readText(result), 'Zendo ran get_property');
  });

  it('connects again when a tool is called after Zendo went, then passes the call on', async () => {
    const connection = createFakeConnection({
      onTryConnect: async (fake, options) => {
        if (options?.canSignIn) fake.setState(ConnectionState.Connected);
      },
    });
    const claude = await connectClaude(connection);
    connection.setState(ConnectionState.Offline);

    const result = await claude.callTool({ name: 'get_property', arguments: {} });

    assert.equal(readText(result), 'Zendo ran get_property');
    assert.deepEqual(connection.calls, [['tryConnect', { canSignIn: true }]]);
  });

  it('says how to turn the MCP server on when a tool is called and Zendo can\'t be reached', async () => {
    const connection = createFakeConnection();
    const claude = await connectClaude(connection);
    connection.setState(ConnectionState.Offline);

    const result = await claude.callTool({ name: 'get_property', arguments: {} });

    assert.equal(result.isError, true);
    assert.match(readText(result), /can't be reached at 192\.168\.1\.20:9364/);
    assert.match(readText(result), /turn on the MCP server in Settings > MCP Server/);
  });

  it('says to approve Claude as soon as the sign-in starts, without waiting for the person', async () => {
    const connection = createFakeConnection({
      onTryConnect: (fake, options) => {
        if (!options?.canSignIn) return Promise.resolve();
        setTimeout(() => fake.setState(ConnectionState.SigningIn), 10);
        return new Promise(() => {});
      },
    });
    const claude = await connectClaude(connection);
    connection.setState(ConnectionState.NeedsSignIn);

    const result = await claude.callTool({ name: 'get_property', arguments: {} });

    assert.equal(result.isError, true);
    assert.match(readText(result), /tap Approve, then try again/);
  });

  it('waits for an approval under way, then passes the call on', async () => {
    const connection = createFakeConnection();
    const claude = await connectClaude(connection);
    connection.setState(ConnectionState.SigningIn);
    setTimeout(() => connection.setState(ConnectionState.Connected), 10);

    const result = await claude.callTool({ name: 'get_property', arguments: {} });

    assert.equal(readText(result), 'Zendo ran get_property');
  });

  it('says Zendo answered with an error, and what it said, rather than that the app isn\'t approved', async () => {
    const connection = createFakeConnection();
    const claude = await connectClaude(connection);
    connection.lastFailure = 'Parse error';
    connection.setState(ConnectionState.Failed);

    const result = await claude.callTool({ name: 'get_property', arguments: {} });

    assert.equal(result.isError, true);
    assert.match(readText(result), /^Zendo answered with an error: Parse error\. .*up to date/);
  });

  it('answers a tool list with an error while Zendo isn\'t connected', async () => {
    const connection = createFakeConnection();
    const claude = await connectClaude(connection);
    connection.setState(ConnectionState.Offline);

    await assert.rejects(claude.listTools(), /can't be reached at 192\.168\.1\.20:9364/);
  });
});
