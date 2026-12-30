// Packs the package the way `npm publish` does and runs the helper from the tarball, so a broken
// package or a version that has fallen behind the helper is caught before it is published.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const source = readFileSync(join(root, '../../apps/plugin/local/server.mjs'), 'utf8');
let dir;
let packed;

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'realtimefetch-browser-'));
  const out = execFileSync('npm', ['pack', '--json', '--pack-destination', dir], { cwd: root, encoding: 'utf8' });
  const [{ filename, files }] = JSON.parse(out);
  packed = files.map((file) => file.path).sort();
  execFileSync('tar', ['-xzf', join(dir, filename), '-C', dir]);
});

after(() => rmSync(dir, { recursive: true, force: true }));

test('the package version is the helper version', () => {
  const version = source.match(/^const VERSION = '([^']+)';$/m)?.[1];
  assert.ok(version, 'VERSION was not found in apps/plugin/local/server.mjs');
  assert.equal(manifest.version, version, 'set "version" in sdks/browser/package.json to the helper\'s VERSION');
});

test('the tarball holds the helper, unchanged, and nothing extra', () => {
  assert.deepEqual(packed, ['LICENSE', 'README.md', 'package.json', 'server.mjs']);
  assert.equal(readFileSync(join(dir, 'package', 'server.mjs'), 'utf8'), source);
  assert.equal(manifest.bin['realtimefetch-browser'], 'server.mjs');
});

test('the packed helper answers as an MCP server', async () => {
  const helper = spawn(process.execPath, [join(dir, 'package', 'server.mjs')], {
    env: { ...process.env, REALTIME_LOCAL_DIR: join(dir, 'state'), REALTIME_LOCAL_PORT: String(20000 + Math.floor(Math.random() * 20000)), REALTIME_API_KEY: '' },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  try {
    const replies = new Map();
    const waiting = new Map();
    createInterface({ input: helper.stdout }).on('line', (line) => {
      const message = JSON.parse(line);
      replies.set(message.id, message);
      waiting.get(message.id)?.(message);
    });
    const ask = (id, method, params) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no answer to ${method}`)), 10_000);
        waiting.set(id, (message) => { clearTimeout(timer); resolve(message); });
        helper.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    const hello = await ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'pack-test', version: '0' } });
    assert.equal(hello.result.serverInfo.name, 'realtime-browser');
    assert.equal(hello.result.serverInfo.version, manifest.version);
    const tools = await ask(2, 'tools/list');
    assert.deepEqual(tools.result.tools.map((tool) => tool.name), ['scrape_signed_in', 'download_video']);
  } finally {
    helper.kill();
  }
});
