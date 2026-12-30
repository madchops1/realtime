#!/usr/bin/env node
// Builds the zip of apps/extension to upload to the Chrome Web Store, with manifest.json at its root.
// Left out: the store listing folder, the tests and the README, which are not part of the extension.
//   node scripts/package-extension.mjs     writes dist/realtime-fetch-extension-<version>.zip
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'apps/extension');
const manifest = JSON.parse(readFileSync(join(src, 'manifest.json'), 'utf8'));
if (manifest.description.length > 132) throw new Error(`The description is ${manifest.description.length} characters; the store allows 132.`);

const out = join(root, 'dist', `realtime-fetch-extension-${manifest.version}.zip`);
mkdirSync(dirname(out), { recursive: true });
rmSync(out, { force: true });
execFileSync('zip', ['-r', '-X', '-q', out, '.', '-x', 'store/*', 'test/*', 'README.md', '*.DS_Store'], { cwd: src });
const listing = execFileSync('unzip', ['-Z1', out], { encoding: 'utf8' }).trim().split('\n');
if (!listing.includes('manifest.json')) throw new Error('manifest.json is not at the root of the zip');
console.log(`Wrote ${out} (${listing.filter((f) => !f.endsWith('/')).length} files, version ${manifest.version})`);
