---
description: Release a new version of the Zendo MCP Bridge. Asks for the bump (major, minor or patch), then bumps the version, tests, commits, tags and pushes; GitHub Actions builds zendo.mcpb, attaches it to the release and publishes the npm package. Only when the person asks.
disable-model-invocation: true
allowed-tools:
  - Bash
  - Read
  - AskUserQuestion
---

# Release

A release is a `vX.Y.Z` tag on `master`. Pushing it runs `.github/workflows/release.yml`, which builds
`zendo.mcpb`, attaches it to the GitHub release of that name and publishes `@betternamex/mcp-bridge` to
npm. The latest extension is always at:

https://github.com/BetterNameX/gnt-mcp-bridge/releases/latest/download/zendo.mcpb

Stop and tell the person at the first step that fails. Never force-push, never move or delete a tag
that has been pushed, and never add a `Co-Authored-By` line to the commit or the tag.

## 1. Check the repo is ready

- On `master`, with nothing uncommitted: `git status --porcelain` prints nothing.
- Up to date: after `git fetch origin --tags`, `git rev-parse HEAD` equals `git rev-parse origin/master`.
- Commits go out as Zendo: `git config user.email` is `code@myzendo.com`. If not, stop: the person sets
  it (`git config --local user.name zendo` and `git config --local user.email code@myzendo.com`).

## 2. Read where things stand

- The version: `node -p "require('./package.json').version"` and
  `node -p "require('./manifest.json').version"`. They must match; if not, stop.
- The last release: `git tag --list 'v*' --sort=-v:refname | head -1`. None means this is the first.
- Whether the current version is already released: `git tag --list "v<version>"`.
- What changed since the last release: `git log <last tag>..HEAD --format=%s`, or `git log --format=%s`
  for the first. If nothing changed since the last release, say so and stop.

## 3. Ask for the bump

Use `AskUserQuestion` with these options, each showing the version it leads to:

- **Patch** (fixes): `X.Y.Z+1`
- **Minor** (new things, nothing removed): `X.Y+1.0`
- **Major** (anything that changes how it's installed or set up): `X+1.0.0`
- Only when the current version has no tag yet: **Release vX.Y.Z as it is**, with no bump.

## 4. Bump, test and build

Skip the bump when releasing the current version as it is.

```sh
node scripts/bump-version.js <major|minor|patch>   # prints the new version
npm ci
npm test
npm run pack                                       # validates manifest.json, writes dist/zendo.mcpb
```

If a test or the pack fails, undo the bump (`git checkout -- package.json package-lock.json manifest.json`)
and stop.

## 5. Commit, tag and push

The release notes are the commit subjects from step 2, one per line, each starting with `- `. Keep them
as they are: this repo is public, and they say what changed.

```sh
git commit -am "Release v<version>"                       # skipped when releasing as it is
git tag -a v<version> -m "v<version>" -m "<release notes>"
git push --atomic origin master v<version>
```

If the push is refused, say why, and leave the local commit and tag for the person to decide on.

## 6. Report

- Give the person the release, `https://github.com/BetterNameX/gnt-mcp-bridge/releases/tag/v<version>`,
  the stable link above, the run, `https://github.com/BetterNameX/gnt-mcp-bridge/actions`, and the npm
  package, `https://www.npmjs.com/package/@betternamex/mcp-bridge`. If the run warns that the package
  isn't on npm yet, tell them its first version is published by hand: see "Releasing" in the README.
- If the repo is public, follow the build: poll
  `https://api.github.com/repos/BetterNameX/gnt-mcp-bridge/releases/tags/v<version>` every
  15 seconds, for up to 5 minutes, until it lists a `zendo.mcpb` asset, then say the release is out. A
  404 for longer than that, or from the start while the repo is private, means: ask the person to check
  the run in Actions.
