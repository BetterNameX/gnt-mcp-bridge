# Zendo for Claude Desktop

A Claude Desktop extension (MCPB): `server/index.js` forwards a port on the computer to the Zendo
device and runs mcp-remote against it. The MCP server and its sign-in live in the Zendo app
(elderflower-app, `docs/mcp-server.md`).

- `npm test` runs the tests (`node --test`). `npm run pack` validates `manifest.json` and writes
  `dist/zendo.mcpb`.
- Releases: `/release` (`.claude/skills/release/SKILL.md`), only when the person asks. A pushed
  `vX.Y.Z` tag builds the release on GitHub (`.github/workflows/release.yml`).
- This repo is public. Comments, docs and commit messages say what the code does, and stay short.
- Copy works at homes and at commercial properties alike: say "property", never "home" or "house".
- Keep `mcp-remote` on a current version.
