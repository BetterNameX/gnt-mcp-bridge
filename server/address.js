/** The port Zendo's MCP server listens on. */
export const ZENDO_PORT = 9364;

const EXAMPLE_ADDRESS = '192.168.1.20';

const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

const describeWhereToFindIt = () => `Copy it from Zendo, in Settings > MCP Server, such as ${EXAMPLE_ADDRESS}.`;

/**
 * Reads the Zendo device's host and port from the address the person entered: the one Zendo shows in
 * Settings > MCP Server, such as `192.168.1.20`, on port 9364, or with a port, such as
 * `192.168.1.20:9365`, or a full URL, such as `http://192.168.1.20:9364/mcp`. Throws an error worded
 * for the person when it can't be used.
 */
export const readZendoAddress = (text) => {
  const trimmed = (text ?? '').trim();
  if (trimmed === '') {
    throw new Error(`No Zendo address is set. ${describeWhereToFindIt()}`);
  }

  const withScheme = HAS_SCHEME.test(trimmed) ? trimmed : `http://${trimmed}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(`"${trimmed}" isn't a Zendo address. ${describeWhereToFindIt()}`);
  }

  if (url.protocol !== 'http:' || url.hostname === '' || url.username !== '' || url.password !== '') {
    throw new Error(`"${trimmed}" isn't a Zendo address. ${describeWhereToFindIt()}`);
  }

  const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
  const port = url.port === '' ? ZENDO_PORT : Number(url.port);
  return { host, port };
};
