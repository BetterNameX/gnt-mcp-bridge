# Zendo for Claude Desktop

A Claude Desktop extension that lets Claude set up and manage a property in Zendo: its floors, rooms,
accessories, moods and shortcuts. Claude connects to the MCP server in the Zendo app, on a phone or
tablet on the same network as your computer.

## Download

The latest version is always at
[releases/latest/download/zendo.mcpb](https://github.com/BetterNameX/gnt-claude-desktop-extension/releases/latest/download/zendo.mcpb).

## Setting up

1. In Zendo, open **Settings > MCP Server** and turn it on. Keep Zendo open while you use Claude.
2. Copy the address it shows, such as `http://192.168.1.20:9364/mcp`.
3. Install `zendo.mcpb` in Claude Desktop: double-click it, or drag it into Claude's window. Enter the
   address when it asks for it.
4. The first time Claude connects, your browser opens and Zendo asks you to approve Claude on your phone
   or tablet. Check that both show the same code, then tap **Approve**.

On macOS, Claude may ask to access devices on your local network: allow it, or Claude can't reach Zendo.

Once approved, Claude can connect whenever the MCP server is on, at any property your phone or tablet
opens. You can revoke it in Zendo, in Settings > MCP Server.

## If Claude can't connect

- Check that the MCP server is on in Zendo, and that your computer is on the same network as your phone
  or tablet.
- If Zendo shows a different address, update it in Claude, in the extension's settings.
- Claude Desktop's logs for the extension are in `~/Library/Logs/Claude/` on macOS, and
  `%APPDATA%\Claude\logs\` on Windows.

## How it works

Claude Desktop runs `server/index.js`. It opens port 39364 on this computer, forwarded to the address
you entered, and runs [mcp-remote](https://github.com/geelen/mcp-remote) against it, in the same
process, which speaks MCP to Claude and signs in to Zendo. mcp-remote keeps its sign-in in
`~/.mcp-auth`. Claude Desktop can run a copy of the extension for each kind of session: a copy that
finds the port open uses it, and opens it itself once the other copy stops.

## Building

Requires Node.js 18 or later.

```sh
npm install
npm test
npm run pack    # validates manifest.json, then writes dist/zendo.mcpb
```

## Releasing

Pushing a `vX.Y.Z` tag builds `zendo.mcpb` and attaches it to the release of that name
(`.github/workflows/release.yml`). The tag must match the version in `package.json` and
`manifest.json`: `node scripts/bump-version.js <major|minor|patch>` bumps all three together. In Claude
Code, `/release` does the whole release.

## License

MIT
