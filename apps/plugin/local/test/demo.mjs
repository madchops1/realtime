#!/usr/bin/env node
// Asks the browser extension for one page, the way an AI tool would, and prints the result.
// For trying the extension without an AI tool (and for the Chrome Web Store reviewers).
//   node apps/plugin/local/test/demo.mjs https://example.com/
//   node apps/plugin/local/test/demo.mjs https://example.com/ --key=rt_live_...
//   node apps/plugin/local/test/demo.mjs https://example.com/ --no-account
// It starts the helper, waits for the extension to connect (up to 40 seconds) and reads the page.
// With --no-account the helper is pointed at a stand-in for a self-hosted server without accounts,
// started here, so no Realtime Fetch sign-in is asked for and nothing is counted. That only works
// with an extension loaded without a permit key (SELF_HOST.md): the published extension reads a page
// only when the hosted service has counted it. With --key the helper signs in with that API key
// instead of opening the sign-in page in the browser.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const url = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
if (!url) {
  console.error('Usage: node demo.mjs <url> [--key=<API key> | --no-account]');
  process.exit(2);
}

const env = { ...process.env };
const key = process.argv.find((arg) => arg.startsWith('--key='))?.slice('--key='.length);
if (key) env.REALTIME_API_KEY = key;
if (process.argv.includes('--no-account')) {
  const standIn = createServer((req, res) => {
    const counting = req.method === 'POST' && req.url === '/v1/local-read';
    res.writeHead(counting ? 200 : 404, { 'content-type': 'application/json' });
    res.end(counting ? '{"success":true,"data":{"counted":false,"free":false}}' : '{}');
  });
  await new Promise((resolve) => standIn.listen(0, '127.0.0.1', resolve));
  env.REALTIME_API_URL = `http://127.0.0.1:${standIn.address().port}`;
  env.REALTIME_API_KEY = '';
}

const helper = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), '..', 'server.mjs')], { env, stdio: ['pipe', 'pipe', 'inherit'] });
createInterface({ input: helper.stdout }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.id !== 1) return;
  console.log(message.result?.content?.[0]?.text ?? JSON.stringify(message, null, 2));
  helper.kill();
  process.exit(message.result?.isError ? 1 : 0);
});
console.error(`Asking the Realtime Fetch extension for ${url} ...`);
helper.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'scrape_signed_in', arguments: { url } } })}\n`);
