import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

/*
 * Bumps the version in package.json, package-lock.json and manifest.json together, and prints the new
 * one: node scripts/bump-version.js <major|minor|patch>
 */

const BUMPS = ['major', 'minor', 'patch'];
const bump = process.argv[2];
if (!BUMPS.includes(bump)) {
  console.error(`Usage: node scripts/bump-version.js <${BUMPS.join('|')}>`);
  process.exit(1);
}

const readVersion = (file) => JSON.parse(fs.readFileSync(file, 'utf8')).version;

const packageVersion = readVersion('package.json');
const manifestVersion = readVersion('manifest.json');
if (packageVersion !== manifestVersion) {
  console.error(`package.json is at ${packageVersion} and manifest.json at ${manifestVersion}: make them match first.`);
  process.exit(1);
}

// npm keeps package.json and its lock file in step; manifest.json is edited in place, so it keeps its layout.
execFileSync('npm', ['version', bump, '--no-git-tag-version'], { stdio: 'ignore' });
const version = readVersion('package.json');

const manifest = fs.readFileSync('manifest.json', 'utf8');
fs.writeFileSync('manifest.json', manifest.replace(/"version": "[^"]*"/, `"version": "${version}"`));
if (readVersion('manifest.json') !== version) {
  console.error('Could not update the version in manifest.json.');
  process.exit(1);
}

console.log(version);
