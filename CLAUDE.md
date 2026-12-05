# Zendo MCP Bridge

The bridge between AI apps on a computer and the MCP server in the Zendo app: `server/index.js`
connects to the Zendo device at the address the person gave, with the MCP SDK over an encrypted
session (`server/encrypted-transport.js`), pairing the app first if it has to (`server/pairing.js`),
and passes Zendo's tools on (`server/bridge.js`). It ships two ways from this one codebase and version:
Claude Desktop's extension, `zendo.mcpb` (`manifest.json`, which runs it with
`--claude-desktop-extension`), and the npm package `@myzendo/mcp-bridge`, which other AI apps run
with the device's address as its argument, such as `192.168.1.20` (`server/address.js`: a port can be
added when it isn't 9364, such as `192.168.1.20:9365`, and a full `http://<address>:<port>/mcp` URL
works too). The MCP server and its pairing live in the Zendo app
(elderflower-app, `docs/mcp-server.md`); the pairing and session protocol is elderflower-app's
`docs/architecture-decisions/mcp-pairing.md`.

- Each AI app pairs on its own, under the name and version it gives as it connects, cleaned as Zendo
  cleans them (50 UTF-16 code units at most), or "Claude Desktop" for the extension
  (`server/ai-app.js`), in its own folder in `~/.zendo` (`pairing.json`, `server/pairing-store.js`).
  Keep the extension's `~/.zendo/claude-desktop`: moving it makes everyone pair Claude again.
- Pairing: `POST /pair` makes Zendo ask the person on the phone or tablet, and show a code once they
  tap Pair; the bridge opens its code page (`server/code-page.js`, on 127.0.0.1, on a port the system
  picks) with `open`. The page is a plain form that posts the field `code` back to its own address.
  Each code typed is one SPAKE2+ try (`/share`, then `/confirm`), except one Zendo answers with
  `409 not shown`: the page says to tap Pair, and counts no try. Before picking up a request it kept,
  the bridge asks its `/status`: `404 expired` asks for a new one, `403 denied` ends as denied. It
  doesn't ask again for 10 minutes after a denial, and a `429 slow down` on `/pair` ends the pairing
  with when to try again, from `retryAfter`. Only a request this copy made or picked up is cleared
  from the store when it ends.
- Cipher suites (`server/suites.js`): the bridge offers `OFFERED_SUITES`, in its order of preference,
  on `POST /pair` and `POST /session`, and Zendo answers with the suite to run under; an answer naming
  a suite the bridge didn't offer is an error. The pairing request and the pairing keep their suite in
  `pairing.json`, and a pairing under a suite the bridge no longer offers reads as none, so the app
  pairs again. Zendo's `no common suite` reads as telling the person to update Zendo and the bridge.
- `server/device-http.js` reports the reasons Zendo gives in its own words, and only those it knows:
  any other answer is `unexpected answer (HTTP <status>)`. An answer over 4 MiB is an error. Messages,
  the code page and the logs never quote the device's text.
- Sessions (`server/encrypted-transport.js`): when `/mcp` answers `unknown session` or
  `unknown client`, a notification or a request in `REPEATABLE_METHODS` is sent again in a new session.
  Any other request, `tools/call` above all, rejects with `SessionRestartedError`, which the bridge
  answers as a tool result saying it may not have run; the next request opens a new session. Only
  `POST /session` says Zendo doesn't know the app, and the old pairing stays in `pairing.json` until a
  new one takes its place.
- The cryptography (`server/pairing-crypto.js`, `pairing-code.js`, `pairing-encoding.js`) is a port of
  elderflower-app's `src/mcp-server/` files of the same names, and must agree with them byte for byte.
  `test/fixtures/mcp-pairing-vectors.json` is a copy of elderflower-app's
  `docs/architecture-decisions/mcp-pairing-vectors.json`: change both together. `@noble/curves`,
  `@noble/hashes` and `@noble/ciphers` are pinned to the versions elderflower-app uses.
- Claude Desktop gives chats the tools an extension lists as it starts, and never takes up a changed
  list. So the session starts only once Zendo is connected, and the extension stops when it can't
  connect, for Claude Desktop to start it again (`server/session-start.js`). Never list a tool Zendo
  hasn't just listed itself: no cached or bundled tools, and no tools of the extension's own.
- Claude Desktop runs it in its own Node.js, which refuses to start Node.js processes: `server/` never spawns
  `node` or `process.execPath` (only the tests do). Other commands, such as the one `open` runs, are fine.
- Claude Desktop runs several copies at once, one per kind of session: they share the pairing
  (`server/pairing-store.js`), and only one pairs at a time, through a lock file the others wait on.
  A copy creates the lock file only when there's none, and replaces or removes one only while it holds
  the claim on the content it read, a file it creates exclusively: two copies can't both take over the
  same stale lock. The connection releases its lock as it closes, before `index.js` exits.
- `npm test` runs the tests (`node --test`). `test/fake-device.js` stands in for Zendo's side of the
  network, and `test/index.test.js` runs the bridge over stdio, with a script in place of the browser
  (on the PATH as `open`, and as `$BROWSER` for Linux). `npm run pack` validates `manifest.json` and
  writes `dist/zendo.mcpb`.
- Releases: `/release` (`.claude/skills/release/SKILL.md`), only when the person asks. A pushed
  `vX.Y.Z` tag builds the release on GitHub and publishes to npm (`.github/workflows/release.yml`).
- This repo is public. Comments, docs and commit messages say what the code does, and stay short,
  never why a check is there or what it protects against. That reasoning, and why the bridge works as
  it does, is in elderflower-app's `docs/mcp-server.md`: write it there.
- Copy works at homes and at commercial properties alike: say "property", never "home" or "house".
- Keep `@modelcontextprotocol/sdk` on a current version.
