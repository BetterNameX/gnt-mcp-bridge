# Zendo for Claude Desktop

A Claude Desktop extension (MCPB): `server/index.js` forwards a port on the computer to the Zendo
device, connects to Zendo's MCP server through it with the MCP SDK, and passes Zendo's tools on to
Claude (`server/bridge.js`). The MCP server and its sign-in live in the Zendo app (elderflower-app,
`docs/mcp-server.md`).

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
  `vX.Y.Z` tag builds the release on GitHub (`.github/workflows/release.yml`).
- This repo is public. Comments, docs and commit messages say what the code does, and stay short.
- Copy works at homes and at commercial properties alike: say "property", never "home" or "house".
- Keep `@modelcontextprotocol/sdk` on a current version.
