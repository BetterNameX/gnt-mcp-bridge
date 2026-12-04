# Zendo for Claude Desktop

A Claude Desktop extension that lets Claude set up and manage a property in Zendo: its floors, rooms,
accessories, moods and shortcuts. Claude connects to the MCP server in the Zendo app, on a phone or
tablet on the same network as your computer.

## Download

The latest version is always at
[releases/latest/download/zendo.mcpb](https://github.com/BetterNameX/gnt-claude-desktop-extension/releases/latest/download/zendo.mcpb).

## Setting up

1. Open Zendo on a phone or tablet on the same network as this computer.
2. Go to **Settings > MCP Server** and turn it on.
3. Install `zendo.mcpb` in Claude Desktop: double-click it, or drag it into Claude's window. Enter the
   address Zendo shows when it asks for it, such as `http://192.168.1.20:9364/mcp`.
4. The first time Claude connects, your browser opens and Zendo asks you to approve Claude. Check that
   your computer shows the same code, then tap **Approve**.

On macOS, Claude may ask to access devices on your local network: allow it, or Claude can't reach Zendo.

Once approved, Claude can connect whenever the MCP server is on, at any property your phone or tablet
opens. You can revoke it in Zendo, in Settings > MCP Server.

Turn the MCP server on before you open Claude, and keep Zendo open while you use it. If it's off when
Claude starts, the extension stops, and Claude Desktop shows it as failed. Claude Desktop starts it again
by itself after a while: to connect straight away once the server is on, turn the Zendo extension off and
on in Claude's **Settings > Extensions**.

## If Claude can't connect

- Check that the MCP server is on in Zendo, and that your computer is on the same network as your phone
  or tablet.
- If Zendo shows a different address, update it in Claude, in the extension's settings.
- Once it's fixed, turn the Zendo extension off and on in Claude's **Settings > Extensions** to connect
  straight away, or wait for Claude Desktop to start it again.
- If Claude isn't approved in Zendo, the browser opens to approve it when the extension starts, at most
  once every 10 minutes.
- Claude Desktop's logs for the extension are in `~/Library/Logs/Claude/` on macOS, and
  `%APPDATA%\Claude\logs\` on Windows.

## How it works

Claude Desktop runs `server/index.js`. It opens port 39364 on this computer, forwarded to the address
you entered, and connects to Zendo's MCP server through it with the
[MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk). Claude gets Zendo's own tools and
instructions, and only those: Zendo decides which tools there are.

Claude Desktop gives chats the tools an extension lists as it starts, and doesn't take up a list that
changes later. So the extension starts only once Zendo is connected, keeping Claude Desktop waiting
while you approve Claude the first time. When Zendo can't be reached, it stops, and Claude Desktop starts
it again after a while (`server/session-start.js`). When Zendo goes during a session, Zendo's tools say
what to do, and connect again the next time they're called.

The first sign-in opens your browser, which comes back to port 39365 on this computer once you approve
Claude in Zendo. The sign-in is kept in `~/.zendo/claude-desktop`. Claude Desktop can run a copy of
the extension for each kind of session: the copies share the sign-in, and a copy that finds the port
open uses it, and opens it itself once the other copy stops.

## Building

Requires Node.js 20 or later.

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
