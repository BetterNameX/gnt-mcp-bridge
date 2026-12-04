# Zendo MCP Bridge

The bridge between AI apps on a computer and the MCP server in the Zendo app: `server/index.js`
forwards a port on the computer to the Zendo device, connects to Zendo's MCP server through it with
the MCP SDK, and passes Zendo's tools on (`server/bridge.js`). It ships two ways from this one codebase
and version: Claude Desktop's extension, `zendo.mcpb` (`manifest.json`, which runs it with
`--claude-desktop-extension`), and the npm package `@betternamex/mcp-bridge`, which other AI apps run
with the address as its argument. The MCP server and its sign-in live in the Zendo app
(elderflower-app, `docs/mcp-server.md`).

- Each AI app signs in on its own, under the name it gives as it connects, or "Claude Desktop" for the
  extension (`server/ai-app.js`), in its own folder in `~/.zendo`. Keep the extension's
  `~/.zendo/claude-desktop`: moving it makes everyone approve Claude again.
- Claude Desktop gives chats the tools an extension lists as it starts, and never takes up a changed
  list. So the session starts only once Zendo is connected, and the extension stops when it can't
  connect, for Claude Desktop to start it again (`server/session-start.js`). Never list a tool Zendo
  hasn't just listed itself: no cached or bundled tools, and no tools of the extension's own.
- Claude Desktop runs it in its own Node.js, which refuses to start Node.js processes: never spawn
  `node` or `process.execPath`. Other commands, such as the one `open` runs, are fine.
- Claude Desktop runs several copies at once, one per kind of session: they share port 39364 and the
  sign-in (`server/sign-in-store.js`), and only one signs in at a time.
- `npm test` runs the tests (`node --test`). `npm run pack` validates `manifest.json` and writes
  `dist/zendo.mcpb`.
- Releases: `/release` (`.claude/skills/release/SKILL.md`), only when the person asks. A pushed
  `vX.Y.Z` tag builds the release on GitHub and publishes to npm (`.github/workflows/release.yml`).
- This repo is public. Comments, docs and commit messages say what the code does, and stay short,
  never why a check is there or what it protects against. That reasoning, and why the bridge works as
  it does, is in elderflower-app's `docs/mcp-server.md`: write it there.
- Copy works at homes and at commercial properties alike: say "property", never "home" or "house".
- Keep `@modelcontextprotocol/sdk` on a current version.
