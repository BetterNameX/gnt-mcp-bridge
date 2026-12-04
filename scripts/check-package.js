import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/*
 * Checks the built extension holds what it runs: its manifest, its server, and every JavaScript file
 * and package.json under node_modules. Run by `npm run pack`: node scripts/check-package.js [file]
 */

const PACKAGE = process.argv[2] ?? 'dist/zendo.mcpb';
const RUNTIME_FILE = /(\.c?m?js|(^|\/)package\.json)$/;

const listFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const entryPath = path.posix.join(dir, entry.name);
  return entry.isDirectory() ? listFiles(entryPath) : [entryPath];
});

const packaged = new Set(execFileSync('unzip', ['-Z1', PACKAGE], { encoding: 'utf8' }).split('\n'));
const required = [
  'manifest.json',
  ...listFiles('server'),
  ...listFiles('node_modules').filter((file) => RUNTIME_FILE.test(file)),
];

const missing = required.filter((file) => !packaged.has(file));
if (missing.length > 0) {
  console.error(`${PACKAGE} is missing ${missing.length} files the extension runs, such as:`);
  missing.slice(0, 10).forEach((file) => console.error(`  ${file}`));
  process.exit(1);
}

console.log(`${PACKAGE} holds the manifest, the server and the ${required.length} files it runs.`);
