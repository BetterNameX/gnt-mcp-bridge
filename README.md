# Zendo MCP Bridge

Connects AI apps on your computer, such as Claude, to the MCP server in the Zendo app, so they can set
up and manage a property in Zendo: its floors, rooms, accessories, moods and shortcuts. Zendo runs on a
phone or tablet on the same network as your computer.

It comes two ways:

- **Claude Desktop:** as Zendo's extension, `zendo.mcpb`.
- **Claude Code and other AI apps:** as the npm package `@betternamex/mcp-bridge`, which the AI app
  runs.

## Before you start

1. Open Zendo on a phone or tablet on the same network as this computer.
2. Go to **Settings > MCP Server** and turn it on. Keep Zendo open while you use your AI app.
3. Copy the address it shows, such as `http://192.168.1.20:9364/mcp`.

## Claude Desktop

1. Download the latest extension:
   [zendo.mcpb](https://github.com/BetterNameX/gnt-mcp-bridge/releases/latest/download/zendo.mcpb).
2. Double-click it, or drag it into Claude's window. Enter the address Zendo shows when it asks for it.
3. On macOS, allow Claude to access devices on your local network if it asks.

Turn the MCP server on before you open Claude. If it's off when Claude starts, the extension stops, and
Claude Desktop shows it as failed. Claude Desktop starts it again by itself after a while: to connect
straight away once the server is on, turn the Zendo extension off and on in Claude's
**Settings > Extensions**.

## Claude Code

Add Zendo with the address Zendo shows:

```sh
claude mcp add zendo -- npx -y @betternamex/mcp-bridge http://192.168.1.20:9364/mcp
```

Or add it to a project's `.mcp.json`:

```json
{
  "mcpServers": {
    "zendo": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@betternamex/mcp-bridge", "http://192.168.1.20:9364/mcp"]
    }
  }
}
```

If Zendo can't be reached as Claude Code starts, `/mcp` shows Zendo as failed: turn the MCP server on,
then reconnect Zendo in `/mcp`.

## Other AI apps

Any AI app that runs MCP servers as commands on your computer can use the bridge: give it the command
`npx -y @betternamex/mcp-bridge <address>`, with the address Zendo shows. The address can also come
from the `ZENDO_ADDRESS` environment variable. Requires Node.js 20 or later.

## Approving your AI app

The first time an AI app connects, your browser opens and Zendo asks you to approve the app on your
phone or tablet. Check that your computer shows the same code, then tap **Approve**.

Once approved, the app can connect whenever the MCP server is on, at any property your phone or tablet
opens. Zendo lists each app under the name it gives, in **Settings > MCP Server**, where you can revoke
it.

If you don't approve in time, the app stops connecting, but Zendo keeps asking for 5 minutes: reconnect
the app (in Claude Desktop, turn the Zendo extension off and on), and the browser opens on the same
request, so approving it there still counts. If you deny an app, the browser doesn't open for it again
for 10 minutes.

## If your AI app can't connect

- Check that the MCP server is on in Zendo, and that your computer is on the same network as your phone
  or tablet.
- If Zendo shows a different address, update it in your AI app: for Claude Desktop, in the extension's
  settings.
- Claude Desktop's logs for the extension are in `~/Library/Logs/Claude/` on macOS, and
  `%APPDATA%\Claude\logs\` on Windows.

## How it works

The AI app runs the bridge, `server/index.js`, and talks to it over stdio. The bridge opens port 39364
on this computer, forwarded to the address you entered, and connects to Zendo's MCP server through it
with the [MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk). MCP clients may refuse to
sign in over plain HTTP anywhere but the computer itself, and Zendo, on a local network, can't offer
HTTPS: through the port, the sign-in stays on this computer. The AI app gets Zendo's own tools and
instructions, and only those: Zendo decides which tools there are.

Claude Desktop gives chats the tools an extension lists as it starts, and doesn't take up a list that
changes later. So the bridge starts only once Zendo is connected, keeping the AI app waiting while you
approve it the first time. When Zendo can't be reached, it stops (`server/session-start.js`). When Zendo
goes during a session, Zendo's tools say what to do, and connect again the next time they're called.

The first sign-in opens your browser, which comes back to port 39365 on this computer once you approve
the app in Zendo. Each app's sign-in is kept in its own folder in `~/.zendo`, such as
`~/.zendo/claude-desktop` or `~/.zendo/claude-code`. An AI app can run several copies of the bridge at
once, such as one for each session: the copies share the sign-in, and a copy that finds the port open
uses it, and opens it itself once the other copy stops.

## Building

Requires Node.js 20 or later.

```sh
npm install
npm test
npm run pack    # validates manifest.json, then writes dist/zendo.mcpb
```

## Releasing

Pushing a `vX.Y.Z` tag builds `zendo.mcpb` and attaches it to the release of that name, then publishes
the npm package (`.github/workflows/release.yml`). The tag must match the version in `package.json` and
`manifest.json`: `node scripts/bump-version.js <major|minor|patch>` bumps all three together. In Claude
Code, `/release` does the whole release.

The workflow publishes to npm with npm's trusted publishing, so no npm token is kept. npm only takes a
trusted publisher for a package that's already there, so the first version is published by hand
(`npm publish --provenance=false`), and the workflow is then added as the package's trusted publisher
on npmjs.com.

## License

MIT
