#!/usr/bin/env node
// Saves videos through the real extension in a real Chromium, asked for the way an AI tool asks:
// MCP -> local helper -> extension -> page -> Downloads. Not part of CI: it needs ffmpeg and ffprobe
// on the PATH, Node 22+, and a Chromium installed by Playwright (npx playwright install chromium).
//   node apps/extension/test/videos.e2e.mjs
// PLAYWRIGHT_CORE can name a playwright-core folder when apps/api/node_modules has none, and
// CHROMIUM_PATH a Chromium to use in place of the one that Playwright version expects.
//
// The extension under test is a copy with three changes, none of them to the code that saves a
// video: it needs no permit (as on a self-hosted server), it talks to a helper on a port of its
// own, and it holds its permissions from the start, because the browser's own permission prompt
// cannot be answered by a script.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const work = mkdtempSync(join(tmpdir(), 'realtime-videos-'));
const HELPER_PORT = 47_900 + Math.floor(Math.random() * 90);

// ---- The videos: four seconds of test picture with a tone ----

const media = join(work, 'site');
for (const dir of ['ts', 'fmp4', 'aes', 'live']) mkdirSync(join(media, dir), { recursive: true });
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { cwd: media });
ffmpeg('-f', 'lavfi', '-i', 'testsrc=duration=4:size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:v', 'libx264', '-g', '25', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', 'clip.mp4');
ffmpeg('-i', 'clip.mp4', '-c', 'copy', '-hls_time', '1', '-hls_playlist_type', 'vod', '-hls_segment_filename', 'ts/seg%d.ts', 'ts/index.m3u8');
ffmpeg('-i', 'clip.mp4', '-c', 'copy', '-hls_time', '1', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4', '-hls_segment_filename', 'fmp4/seg%d.m4s', 'fmp4/index.m3u8');
writeFileSync(join(media, 'aes', 'clip.key'), Buffer.from('0123456789abcdef'));
writeFileSync(join(media, 'aes', 'keyinfo'), 'clip.key\naes/clip.key\n');
ffmpeg('-i', 'clip.mp4', '-c', 'copy', '-hls_time', '1', '-hls_playlist_type', 'vod', '-hls_key_info_file', 'aes/keyinfo', '-hls_segment_filename', 'aes/seg%d.ts', 'aes/index.m3u8');
// A master playlist: the better rendition is the real one, the other does not exist.
writeFileSync(join(media, 'ts', 'master.m3u8'), '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=200000,RESOLUTION=160x120\nmissing.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=320x240\nindex.m3u8\n');
writeFileSync(join(media, 'live', 'index.m3u8'), readFileSync(join(media, 'ts', 'index.m3u8'), 'utf8').replace('#EXT-X-ENDLIST', '').replace(/seg/g, '../ts/seg'));
writeFileSync(join(media, 'split.m3u8'), '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="en",URI="audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=900000,AUDIO="a"\nts/index.m3u8\n');

const page = (title, body) => `<!doctype html><meta charset="utf-8"><title>${title}</title><h1>${title}</h1>${body}`;
const stream = (src) => `<video controls><source src="${src}" type="application/vnd.apple.mpegurl"></video>`;
const pages = {
  '/file.html': page('Plain: file / one?', '<video controls src="clip.mp4"></video>'),
  '/two.html': page('Two videos', '<video controls src="clip.mp4" width="640"></video><video controls width="100"><source src="ts/index.m3u8" type="application/x-mpegURL"></video>'),
  '/guarded.html': page('Guarded file', '<video controls src="guarded.mp4"></video>'),
  '/ts.html': page('Stream TS', stream('ts/master.m3u8')),
  '/fmp4.html': page('Stream fMP4', stream('fmp4/index.m3u8')),
  '/aes.html': page('Stream AES', stream('aes/index.m3u8')),
  '/live.html': page('Live stream', stream('live/index.m3u8')),
  '/split.html': page('Split stream', stream('split.m3u8')),
  '/none.html': page('No video here', '<p>Words only.</p><iframe src="https://player.vimeo.com/video/1"></iframe>'),
  '/dash.html': page('Dash only', '<video controls><source src="clip.mpd" type="application/dash+xml"></video>'),
};
const TYPES = { '.mp4': 'video/mp4', '.m4s': 'video/iso.segment', '.ts': 'video/mp2t', '.m3u8': 'application/vnd.apple.mpegurl', '.key': 'application/octet-stream' };
const site = createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (pages[path]) return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(pages[path]);
  // A file its site serves only to its own page: what a direct download gets is a refusal page.
  if (path === '/guarded.mp4' && !String(req.headers.referer ?? '').includes('/guarded.html')) {
    return res.writeHead(200, { 'content-type': 'text/html' }).end('<p>Open this video on our site.</p>');
  }
  const file = join(media, path === '/guarded.mp4' ? 'clip.mp4' : path);
  if (!file.startsWith(media) || !existsSync(file) || !statSync(file).isFile()) return res.writeHead(404, { 'content-type': 'text/html' }).end('<p>Not found</p>');
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'content-length': statSync(file).size }).end(readFileSync(file));
});
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${site.address().port}`;

// A stand-in for a self-hosted API without accounts: nothing is counted.
const api = createServer((req, res) => {
  const counting = req.method === 'POST' && req.url === '/v1/local-read';
  res.writeHead(counting ? 200 : 404, { 'content-type': 'application/json' }).end(counting ? '{"success":true,"data":{"counted":false,"free":false}}' : '{}');
});
await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));

// ---- The extension copy, the browser and the helper ----

const extension = join(work, 'extension');
cpSync(join(root, 'apps/extension'), extension, { recursive: true, filter: (src) => !/\/(store|test)$/.test(src) });
const patch = (file, change) => writeFileSync(join(extension, file), change(readFileSync(join(extension, file), 'utf8')));
patch('permit-key.js', (text) => text.replace(/export const PERMIT_KEY = .*;/, 'export const PERMIT_KEY = null;'));
patch('background.js', (text) => text.replace("'ws://127.0.0.1:47821'", `'ws://127.0.0.1:${HELPER_PORT}'`).replace('const MIN_GAP_MS = 3_000;', 'const MIN_GAP_MS = 0;'));
patch('manifest.json', (text) => {
  const manifest = JSON.parse(text);
  manifest.permissions.push(...manifest.optional_permissions);
  manifest.host_permissions = manifest.optional_host_permissions;
  delete manifest.optional_permissions;
  delete manifest.optional_host_permissions;
  return JSON.stringify(manifest);
});

const require = createRequire(join(root, 'apps/api/package.json'));
const { chromium } = process.env.PLAYWRIGHT_CORE ? createRequire(join(process.env.PLAYWRIGHT_CORE, 'package.json'))('./index.js') : require('playwright-core');
const downloads = join(work, 'downloads');
const browser = await chromium.launchPersistentContext(join(work, 'profile'), {
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: !process.env.CHROMIUM_PATH,
  acceptDownloads: true,
  downloadsPath: downloads,
  args: [...(process.env.CHROMIUM_PATH ? ['--headless=new'] : []), `--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
});

const helper = spawn(process.execPath, [join(root, 'apps/plugin/local/server.mjs')], {
  env: { ...process.env, REALTIME_LOCAL_PORT: String(HELPER_PORT), REALTIME_LOCAL_DIR: join(work, 'state'), REALTIME_API_URL: `http://127.0.0.1:${api.address().port}`, REALTIME_API_KEY: '', REALTIME_LOCAL_NO_BROWSER: '1' },
  stdio: ['pipe', 'pipe', 'inherit'],
});
const waiting = new Map();
createInterface({ input: helper.stdout }).on('line', (line) => {
  const message = JSON.parse(line);
  waiting.get(message.id)?.(message.result);
  waiting.delete(message.id);
});
let nextId = 1;
const download = (path, index) =>
  new Promise((resolve) => {
    const id = nextId++;
    waiting.set(id, resolve);
    helper.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'download_video', arguments: { url: `${origin}${path}`, ...(index ? { index } : {}) } } })}\n`);
  });

/** What ffprobe makes of a saved file: its container, its streams and its length. */
function probe(file) {
  const out = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=format_name,duration:stream=codec_type', '-of', 'json', file], { encoding: 'utf8' }));
  return { format: out.format.format_name, seconds: Number(out.format.duration), streams: out.streams.map((s) => s.codec_type).sort().join('+') };
}

const results = [];
async function check(name, run) {
  try {
    await run();
    results.push(`ok      ${name}`);
  } catch (err) {
    results.push(`FAILED  ${name}\n        ${String(err.message).split('\n').join('\n        ')}`);
    process.exitCode = 1;
  }
}

async function saved(path, index) {
  const result = await download(path, index);
  const text = result.content[0].text;
  assert.equal(result.isError, undefined, text);
  const file = /^File: (.+)$/m.exec(text)?.[1];
  assert.ok(file && existsSync(file), `no file at ${file}\n${text}`);
  return { text, file, ...probe(file) };
}
async function refused(path, code) {
  const result = await download(path);
  assert.equal(result.isError, true, result.content[0].text);
  assert.match(result.content[0].text, new RegExp(code), result.content[0].text);
  return result.content[0].text;
}
const whole = (got) => {
  assert.equal(got.streams, 'audio+video', got.text);
  assert.ok(Math.abs(got.seconds - 4) < 0.3, `${got.seconds} s long, expected 4\n${got.text}`);
};

try {
  await check('a plain video file is downloaded by the browser', async () => {
    const got = await saved('/file.html');
    whole(got);
    assert.match(got.format, /mp4/);
    assert.match(got.text, /\(mp4, file/);
    assert.equal(statSync(got.file).size, statSync(join(media, 'clip.mp4')).size);
  });
  await check('the main player is saved by default, and index picks another', async () => {
    const first = await saved('/two.html');
    assert.match(first.format, /mp4/);
    assert.match(first.text, /## Other videos on this page[\s\S]*index 2: stream/);
    const second = await saved('/two.html', 2);
    assert.match(second.format, /mpegts/);
    whole(second);
  });
  await check('a file served only to its own page is fetched inside the page', async () => {
    const got = await saved('/guarded.html');
    whole(got);
    assert.match(got.format, /mp4/);
  });
  await check('an HLS stream of TS pieces is joined, from the best rendition', async () => {
    const got = await saved('/ts.html');
    whole(got);
    assert.match(got.format, /mpegts/);
    assert.match(got.text, /MPEG-TS file/);
  });
  await check('an HLS stream of fragmented MP4 is joined into an MP4', async () => {
    const got = await saved('/fmp4.html');
    whole(got);
    assert.match(got.format, /mp4/);
  });
  await check('an HLS stream encrypted with a plain AES-128 key is decoded', async () => {
    const got = await saved('/aes.html');
    whole(got);
  });
  await check('a live stream is refused', () => refused('/live.html', 'LIVE_STREAM'));
  await check('a stream with separate sound is refused', () => refused('/split.html', 'STREAM_NOT_SUPPORTED'));
  await check('a DASH-only page is refused', () => refused('/dash.html', 'STREAM_NOT_SUPPORTED'));
  await check('a page without a video says so, and names an embedded player', async () => {
    assert.match(await refused('/none.html', 'NO_VIDEO'), /player\.vimeo\.com/);
  });
  await check('no tab is left open', async () => {
    assert.deepEqual(browser.pages().map((p) => p.url()).filter((url) => url.startsWith(origin)), []);
  });
} finally {
  console.log(results.join('\n'));
  helper.kill();
  await browser.close().catch(() => {});
  site.close();
  api.close();
  if (!process.env.KEEP) rmSync(work, { recursive: true, force: true });
  else console.log(`Kept ${work}`);
}
