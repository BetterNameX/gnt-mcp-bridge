# Zendo MCP Bridge

Connects AI apps on your computer, such as Claude, ChatGPT Codex or Gemini, to the MCP server
in the Zendo app, so they can set up and manage a property in Zendo: its floors, rooms, accessories,
moods and shortcuts. Zendo runs on a phone or tablet on the same network as your computer.

It comes two ways:

- **Claude Desktop:** as Zendo's extension, `zendo.mcpb`.
- **Claude Code and other AI apps:** as the npm package `@myzendo/mcp-bridge`, which the AI app
  runs.

## Before you start

1. Open Zendo on a phone or tablet on the same network as this computer.
2. Go to **Settings > MCP Server** and turn it on. Keep Zendo open while you use your AI app.
3. Note the address it shows, such as `192.168.1.20`, and use it as Zendo shows it.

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
claude mcp add zendo -- npx -y @myzendo/mcp-bridge 192.168.1.20
```

Or add it to a project's `.mcp.json`:

```json
{
  "mcpServers": {
    "zendo": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@myzendo/mcp-bridge", "192.168.1.20"]
    }
  }
}
```

If Zendo can't be reached as Claude Code starts, `/mcp` shows Zendo as failed: turn the MCP server on,
then reconnect Zendo in `/mcp`.

## Other AI apps

Any AI app that runs MCP servers as commands on your computer can use the bridge: give it the command
`npx -y @myzendo/mcp-bridge <address>`, with the address Zendo shows. The address can also come
from the `ZENDO_ADDRESS` environment variable. Requires Node.js 20.19 or later.

## Pairing your AI app

The first time an AI app connects, your browser opens a page on this computer, and Zendo asks on your
phone or tablet whether to pair it. Tap **Pair** there to see a 6-character code, such as `K7R 4XM`,
and type it in the page, in upper or lower case, with or without the space. You have 3 tries.

Once paired, the app can connect whenever the MCP server is on, at any property your phone or tablet
opens. Zendo lists each app under the name it gives, in **Settings > MCP Server**, where you can revoke
it. An app you revoke asks to pair again the next time it connects.

To name an app that doesn't give its own name, or to keep two copies of the same app apart, set
`ZENDO_APP_NAME` in its MCP config:

```json
"env": { "ZENDO_APP_NAME": "Claude Code (work)" }
```

Each name pairs on its own. The bridge doesn't connect for an app with no name.

If you don't type the code in time, the app stops connecting, but Zendo keeps asking for 5 minutes:
reconnect the app (in Claude Desktop, turn the Zendo extension off and on), and the page opens again
for the same pairing. If you stop pairing an app on your phone or tablet, the page doesn't open for it again for
10 minutes. Zendo pairs one app at a time, and after too many wrong codes it doesn't take new pairings
for a while: your AI app says when to try again.

## If your AI app can't connect

- Check that the MCP server is on in Zendo, and that your computer is on the same network as your phone
  or tablet.
- If another AI app is pairing, finish pairing it, or tap **Deny** or **Cancel** on your phone or tablet,
  then connect again.
- If your AI app says Zendo isn't taking new pairings, connect again once the time it gives is up.
- If your AI app says it doesn't give its name, set `ZENDO_APP_NAME` in its MCP config.
- If your AI app says Zendo and the bridge have no encryption in common, update Zendo on your phone or
  tablet, and the bridge: in Claude Desktop, the Zendo extension.
- If Zendo shows a different address, update it in your AI app: for Claude Desktop, in the extension's
  settings.
- Claude Desktop's logs for the extension are in `~/Library/Logs/Claude/` on macOS, and
  `%APPDATA%\Claude\logs\` on Windows.

## How it works

The AI app runs the bridge, `server/index.js`, and talks to it over stdio. The bridge connects to Zendo's
MCP server at the address you entered, with the
[MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk), over an encrypted session. The AI
app gets Zendo's own tools and instructions, and only those: Zendo decides which tools there are.

Claude Desktop gives chats the tools an extension lists as it starts, and doesn't take up a list that
changes later. So the bridge starts only once Zendo is connected, keeping the AI app waiting while you
type the code the first time. When Zendo can't be reached, it stops (`server/session-start.js`). When
Zendo goes during a session, Zendo's tools say what to do, and connect again the next time they're
called. Zendo says when each session ends, and the bridge opens a new one before it does. If a session
ends as a tool is called all the same, the bridge opens a new one for the next call, and the AI app is
told the call may not have run, to check before trying it again.

Pairing (`server/pairing.js`) is a SPAKE2+ exchange over the code, which gives the bridge and Zendo the
same pairing key without the code being sent. The page that asks for the code is served by the bridge
on 127.0.0.1, on a port the system picks (`server/code-page.js`). Each time the bridge connects, it
opens a session (`server/encrypted-transport.js`): an ECDH exchange on P-256, confirmed with the pairing
key, and every MCP message and answer is then encrypted with AES-256-GCM. The cryptography is in
`server/pairing-crypto.js`. As it pairs and as it opens each session, the bridge offers Zendo the cipher
suites it has (`server/suites.js`), and both run the one Zendo answers with: a session runs under the
suite the app paired with.

Each app's pairing is kept in its own folder in `~/.zendo`, named after the app's exact name, such as
`~/.zendo/claude-desktop-6a7fb1177a81f4cf/pairing.json`, readable only by you. An app Zendo no longer
knows keeps its pairing there until it pairs again. An AI app can run several copies of the bridge at
once, such as one for each session: the copies share the pairing, and one pairs at a time while the
others wait for it.

The bridge reports Zendo's errors in its own words, and reads answers of up to 4 MiB.

## Building

Requires Node.js 20.19 or later.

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
