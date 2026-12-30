// Tests for the local helper, with a stand-in for the browser extension.
// Run: node --test apps/plugin/local/test/*.test.mjs   (Node 22+, for the built-in WebSocket client)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..', 'server.mjs');
const EXTENSION = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';

const freePort = () =>
  new Promise((resolve) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/**
 * A stand-in for the Realtime Fetch API: the count endpoint, and the OAuth endpoints when
 * `accounts` is on. `refuse` makes the count endpoint answer with that error.
 */
function fakeApi() {
  const api = { accounts: false, refuse: undefined, counts: [], bodies: [], tokens: new Set(['rt_live_key']), registered: 0 };
  const server = createHttpServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, api.url);
    const json = (status, value) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    if (url.pathname === '/.well-known/oauth-authorization-server') {
      if (!api.accounts) return json(404, {});
      return json(200, { authorization_endpoint: `${api.url}/oauth/authorize`, token_endpoint: `${api.url}/oauth/token`, registration_endpoint: `${api.url}/oauth/register` });
    }
    if (url.pathname === '/oauth/register') {
      api.registered++;
      return json(201, { client_id: 'rtc_testclient0001' });
    }
    if (url.pathname === '/oauth/authorize') {
      // The person chooses Allow: back to the helper with a code.
      api.challenge = url.searchParams.get('code_challenge');
      const back = new URL(url.searchParams.get('redirect_uri'));
      back.searchParams.set('code', 'code-1');
      back.searchParams.set('state', url.searchParams.get('state'));
      return res.writeHead(302, { location: back.href }).end();
    }
    if (url.pathname === '/oauth/token') {
      const form = new URLSearchParams(body);
      api.grants = [...(api.grants ?? []), form.get('grant_type')];
      const token = `rt_at_${api.tokens.size}`;
      api.tokens.add(token);
      return json(200, { access_token: token, refresh_token: `rt_rt_${api.tokens.size}`, expires_in: api.expiresIn ?? 3600, token_type: 'Bearer' });
    }
    if (url.pathname === '/v1/local-read' && req.method === 'POST') {
      const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
      if (api.accounts && !api.tokens.has(token)) return json(401, { success: false, error: { code: 'UNAUTHORIZED', message: 'Missing or invalid API key' } });
      if (api.refuse) return json(api.refuse.status, { success: false, error: api.refuse });
      api.counts.push(token);
      api.bodies.push(body);
      // With accounts, the count comes with a permit (the signature is not checked by these tests).
      const permit = `${Buffer.from(JSON.stringify({ v: 1, id: `permit-${api.counts.length}`, exp: Math.floor(Date.now() / 1000) + 86_400 })).toString('base64url')}.c2ln`;
      return json(200, { success: true, data: { counted: api.accounts, free: false, ...(api.accounts ? { permit } : {}) } });
    }
    json(404, {});
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    api.url = `http://127.0.0.1:${server.address().port}`;
    api.close = () => server.close();
    resolve(api);
  }));
}

/** Starts a helper and speaks MCP to it over stdio. */
function startHelper(env) {
  const child = spawn(process.execPath, [SERVER], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map();
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  let next = 1;
  const rpc = (method, params) =>
    new Promise((resolve) => {
      const id = next++;
      waiting.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  return {
    rpc,
    call: async (args) => (await rpc('tools/call', { name: 'scrape_signed_in', arguments: args })).result,
    download: async (args) => (await rpc('tools/call', { name: 'download_video', arguments: args })).result,
    stop: () => child.kill(),
    stderr: () => stderr,
  };
}

/** A stand-in extension: connects like the real one and answers reads and downloads with `answer(request)`. */
function fakeExtension(port, answer, origin = EXTENSION, version = '0.4.0') {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: origin } });
    const seen = { reads: [], downloads: [], token: undefined, close: () => ws.close() };
    ws.onerror = () => reject(new Error('refused'));
    ws.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.type === 'hello') {
        seen.token = message.token;
        ws.send(JSON.stringify({ type: 'hello', version }));
        resolve(seen);
      }
      if (message.type === 'read' || message.type === 'download') {
        (message.type === 'read' ? seen.reads : seen.downloads).push(message);
        ws.send(JSON.stringify({ type: 'result', id: message.id, ...answer(message) }));
      }
    };
  });
}

const page = (request) => ({
  ok: true,
  url: request.url,
  title: 'Saved listings',
  markdown: `Hello from ${request.url}. `.repeat(40),
  readAt: '2026-12-10T12:00:00.000Z',
  looksLikeLogin: false,
});

/** What the extension answers once a video is saved. */
const savedVideo = (request) => ({
  ok: true,
  url: request.url,
  title: 'Launch day',
  readAt: '2026-12-30T12:00:00.000Z',
  video: { url: 'https://cdn.example.com/launch.mp4', kind: 'file', format: 'mp4', path: '/Users/me/Downloads/Launch day.mp4', complete: true, bytes: 5 * 1024 ** 2, seconds: 61, width: 1280, height: 720 },
  videos: [
    { index: 1, url: 'https://cdn.example.com/launch.mp4', kind: 'file', seconds: 61, width: 1280, height: 720 },
    { index: 2, url: 'https://cdn.example.com/teaser/master.m3u8', kind: 'hls' },
  ],
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function connectWhenUp(port, answer, origin, version) {
  for (let i = 0; i < 50; i++) {
    try {
      return await fakeExtension(port, answer, origin, version);
    } catch {
      await sleep(100);
    }
  }
  throw new Error('the helper never accepted a connection');
}

let port;
let dir;
let helper;
let extension;
let api;
let env;

before(async () => {
  port = await freePort();
  dir = mkdtempSync(join(tmpdir(), 'realtime-local-'));
  api = await fakeApi();
  env = {
    REALTIME_LOCAL_PORT: String(port),
    REALTIME_LOCAL_DIR: dir,
    REALTIME_LOCAL_CONNECT_WAIT_MS: '1500',
    REALTIME_LOCAL_NO_BROWSER: '1',
    REALTIME_API_URL: api.url,
    REALTIME_API_KEY: '',
  };
  helper = startHelper(env);
  extension = await connectWhenUp(port, page);
});

after(() => {
  extension?.close();
  helper?.stop();
  api?.close();
});

test('speaks MCP and lists its two tools: one that reads, one that saves a video', async () => {
  const init = await helper.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'realtime-browser');
  const { tools } = (await helper.rpc('tools/list')).result;
  assert.deepEqual(tools.map((t) => t.name), ['scrape_signed_in', 'download_video']);
  assert.equal(tools[0].annotations.readOnlyHint, true);
  assert.equal(tools[1].annotations.readOnlyHint, false);
});

test('reads a page through the extension and formats it', async () => {
  const result = await helper.call({ url: 'https://example.com/saved?x=1', includeLinks: true });
  assert.equal(result.isError, undefined);
  const text = result.content[0].text;
  assert.match(text, /^# Saved listings\nSource: https:\/\/example\.com\/saved\?x=1\nRead: 2026-12-10T12:00:00\.000Z/);
  // This server keeps no accounts (a self-hosted one), so there is nothing to count.
  assert.match(text, /Not counted, and not sent to Realtime Fetch/);
  assert.deepEqual(
    { url: extension.reads.at(-1).url, onlyMainContent: extension.reads.at(-1).onlyMainContent, includeLinks: extension.reads.at(-1).includeLinks },
    { url: 'https://example.com/saved?x=1', onlyMainContent: true, includeLinks: true },
  );
});

test('passes how many times to scroll on to the extension, and leaves it out when not given', async () => {
  await helper.call({ url: 'https://example.com/feed', scroll: 50 });
  assert.equal(extension.reads.at(-1).scroll, 50);
  await helper.call({ url: 'https://example.com/feed', scroll: 0 });
  assert.equal(extension.reads.at(-1).scroll, 0);
  await helper.call({ url: 'https://example.com/feed', scroll: 500 });
  assert.equal(extension.reads.at(-1).scroll, 100);
  await helper.call({ url: 'https://example.com/feed' });
  assert.equal('scroll' in extension.reads.at(-1), false);
});

test('truncates to maxChars and says so', async () => {
  const text = (await helper.call({ url: 'https://example.com/long', maxChars: 500 })).content[0].text;
  assert.match(text, /\[Truncated: showing 500 of \d+ characters/);
});

test('refuses anything that is not an http(s) URL without asking the browser', async () => {
  const before = extension.reads.length;
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'not a url']) {
    assert.equal((await helper.call({ url })).isError, true);
  }
  assert.equal(extension.reads.length, before);
});

test('keeps its state file private and remembers the extension it paired with', () => {
  const file = join(dir, 'local.json');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const state = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(state.extensionOrigin, EXTENSION);
  assert.equal(state.token, extension.token);
});

test('turns away web pages and extensions other than the paired one', async () => {
  await assert.rejects(fakeExtension(port, page, 'https://evil.example'));
  await assert.rejects(fakeExtension(port, page, 'chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz'));
});

test('the HTTP side needs the token and refuses browsers', async () => {
  const post = (headers) =>
    fetch(`http://127.0.0.1:${port}/read`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{"url":"https://example.com/"}' });
  assert.equal((await post({})).status, 403);
  assert.equal((await post({ 'x-realtime-token': 'wrong' })).status, 403);
  assert.equal((await post({ 'x-realtime-token': extension.token, origin: 'https://evil.example' })).status, 403);
  assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 404);
});

test('a second helper sends its reads through the first', async () => {
  const second = startHelper(env);
  try {
    const result = await second.call({ url: 'https://example.com/from-second' });
    assert.match(result.content[0].text, /Hello from https:\/\/example\.com\/from-second/);
  } finally {
    second.stop();
  }
});

test('counts each delivered page on the account, and tells the API nothing about the page', async () => {
  api.accounts = true;
  const keyed = startHelper({ ...env, REALTIME_API_KEY: 'rt_live_key' });
  try {
    const before = api.counts.length;
    const text = (await keyed.call({ url: 'https://example.com/private?secret=1' })).content[0].text;
    assert.match(text, /Counted as one scrape; the page itself was not sent to Realtime Fetch/);
    assert.match(text, /Hello from https:\/\/example\.com\/private/);
    assert.deepEqual(api.counts.slice(before), ['rt_live_key']);
    assert.equal(api.bodies.at(-1), '{}');
    // The extension is handed the permit that the count came with.
    assert.equal(JSON.parse(Buffer.from(extension.reads.at(-1).permit.split('.')[0], 'base64url').toString()).id, `permit-${api.counts.length}`);
  } finally {
    keyed.stop();
    api.accounts = false;
  }
});

test('withholds the page when the account may not read any more', async () => {
  api.accounts = true;
  api.refuse = { status: 402, code: 'TRIAL_ENDED', message: 'Your 100 free scrapes are used up.' };
  const keyed = startHelper({ ...env, REALTIME_API_KEY: 'rt_live_key' });
  try {
    const result = await keyed.call({ url: 'https://example.com/private' });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /TRIAL_ENDED: Your 100 free scrapes are used up/);
    assert.doesNotMatch(result.content[0].text, /Hello from/);
  } finally {
    keyed.stop();
    api.accounts = false;
    api.refuse = undefined;
  }
});

test('a page that failed, or a sign-in page, leaves its permit for the next page', async () => {
  api.accounts = true;
  extension.close();
  await sleep(100);
  let mode = 'broken';
  extension = await connectWhenUp(port, (request) =>
    mode === 'ok' ? page(request) : request.url.includes('login') ? { ...page(request), looksLikeLogin: true } : { ok: false, code: 'LOAD_FAILED', message: 'no' });
  const keyed = startHelper({ ...env, REALTIME_API_KEY: 'rt_live_key' });
  try {
    const before = api.counts.length;
    // One page is counted up front. Neither of these two reads spends it.
    assert.equal((await keyed.call({ url: 'https://example.com/broken' })).isError, true);
    const login = (await keyed.call({ url: 'https://example.com/login' })).content[0].text;
    assert.match(login, /looks like a sign-in page/);
    assert.match(login, /Not counted/);
    assert.equal(api.counts.length, before + 1);
    const saved = JSON.parse(readFileSync(join(dir, 'local.json'), 'utf8')).accounts[api.url].permit;
    assert.equal(extension.reads.at(-1).permit, saved);

    // The next real page is read with that same permit, and nothing more is counted.
    mode = 'ok';
    assert.match((await keyed.call({ url: 'https://example.com/fine' })).content[0].text, /Counted as one scrape/);
    assert.equal(extension.reads.at(-1).permit, saved);
    assert.equal(api.counts.length, before + 1);
    assert.equal(JSON.parse(readFileSync(join(dir, 'local.json'), 'utf8')).accounts[api.url].permit, undefined);

    // The page after that is counted afresh.
    await keyed.call({ url: 'https://example.com/another' });
    assert.equal(api.counts.length, before + 2);
    assert.notEqual(extension.reads.at(-1).permit, saved);
  } finally {
    keyed.stop();
    api.accounts = false;
    extension.close();
    await sleep(100);
    extension = await connectWhenUp(port, page);
  }
});

test('gets a new permit when the extension says the saved one is spent', async () => {
  api.accounts = true;
  extension.close();
  await sleep(100);
  const refused = new Set();
  extension = await connectWhenUp(port, (request) => {
    if (refused.size === 0) {
      refused.add(request.permit);
      return { ok: false, code: 'PERMIT_INVALID', message: 'The permit for this page has already been used' };
    }
    return page(request);
  });
  const keyed = startHelper({ ...env, REALTIME_API_KEY: 'rt_live_key' });
  try {
    const before = api.counts.length;
    const result = await keyed.call({ url: 'https://example.com/private' });
    assert.match(result.content[0].text, /Counted as one scrape/);
    assert.equal(api.counts.length, before + 2);
    assert.ok(!refused.has(extension.reads.at(-1).permit));
  } finally {
    keyed.stop();
    api.accounts = false;
    extension.close();
    await sleep(100);
    extension = await connectWhenUp(port, page);
  }
});

test('signs in through the browser when there is no API key, and keeps the sign-in', async () => {
  api.accounts = true;
  const fresh = mkdtempSync(join(tmpdir(), 'realtime-local-'));
  const ownPort = await freePort();
  const signedOut = startHelper({ ...env, REALTIME_LOCAL_DIR: fresh, REALTIME_LOCAL_PORT: String(ownPort), REALTIME_LOCAL_SIGN_IN_WAIT_MS: '300' });
  const own = await connectWhenUp(ownPort, page);
  try {
    // Nobody is signed in: the tool gives the link and does not open the page.
    const first = await signedOut.call({ url: 'https://example.com/private' });
    assert.equal(first.isError, true);
    const link = /SIGN_IN_NEEDED: .*?(http:\/\/127\.0\.0\.1:\d+\/oauth\/authorize\?\S+?)\. /.exec(first.content[0].text)?.[1];
    assert.ok(link, first.content[0].text);
    assert.equal(new URL(link).searchParams.get('code_challenge_method'), 'S256');

    // The person follows the link and chooses Allow.
    const done = await fetch(link);
    assert.match(await done.text(), /Signed in to Realtime Fetch/);
    assert.deepEqual(api.grants, ['authorization_code']);

    const state = JSON.parse(readFileSync(join(fresh, 'local.json'), 'utf8'));
    assert.equal(statSync(join(fresh, 'local.json')).mode & 0o777, 0o600);
    assert.equal(state.accounts[api.url].clientId, 'rtc_testclient0001');
    assert.match(state.accounts[api.url].accessToken, /^rt_at_/);

    // Signed in: the page is read, and counted with the token from the sign-in.
    const before = api.counts.length;
    const second = await signedOut.call({ url: 'https://example.com/private' });
    assert.match(second.content[0].text, /Counted as one scrape/);
    assert.deepEqual(api.counts.slice(before), [state.accounts[api.url].accessToken]);
    assert.equal(own.reads.length, 1);
    assert.equal(api.registered, 1);
  } finally {
    own?.close();
    signedOut.stop();
    api.accounts = false;
  }
});

test('saves a video through the extension, counts it once and says where the file is', async () => {
  api.accounts = true;
  const keyed = startHelper({ ...env, REALTIME_API_KEY: 'rt_live_key' });
  extension.close();
  await sleep(100);
  extension = await connectWhenUp(port, (request) => (request.type === 'download' ? savedVideo(request) : page(request)));
  try {
    const before = api.counts.length;
    const result = await keyed.download({ url: 'https://example.com/launch', index: 1 });
    assert.equal(result.isError, undefined);
    const text = result.content[0].text;
    assert.match(text, /^# Saved a video from Launch day\nFile: \/Users\/me\/Downloads\/Launch day\.mp4\nSize: 5\.0 MB \(mp4, file, 1280x720, 61 s\)/);
    assert.match(text, /Counted as one scrape; the video and its address were not sent to Realtime Fetch/);
    assert.match(text, /## Other videos on this page[\s\S]*index 2: stream: https:\/\/cdn\.example\.com\/teaser\/master\.m3u8/);
    assert.equal(api.counts.length, before + 1);
    // The count says nothing about the page or the video.
    assert.equal(api.bodies.at(-1), '{}');
    const sent = extension.downloads.at(-1);
    assert.deepEqual({ url: sent.url, index: sent.index, permit: typeof sent.permit }, { url: 'https://example.com/launch', index: 1, permit: 'string' });
    // A download that is still running is reported as such.
    extension.close();
    await sleep(100);
    extension = await connectWhenUp(port, (request) => ({ ...savedVideo(request), video: { ...savedVideo(request).video, complete: false, bytes: 1024 ** 2, totalBytes: 5 * 1024 ** 2 } }));
    const running = (await keyed.download({ url: 'https://example.com/launch' })).content[0].text;
    assert.match(running, /Size: 1\.0 MB of 5\.0 MB so far/);
    assert.match(running, /still running in the user's browser/);
  } finally {
    keyed.stop();
    api.accounts = false;
  }
});

test('a video that could not be saved is not counted, and the answer says what to do', async () => {
  api.accounts = true;
  const keyed = startHelper({ ...env, REALTIME_API_KEY: 'rt_live_key' });
  extension.close();
  await sleep(100);
  let answers = [{ ok: false, code: 'DRM_PROTECTED', message: 'The video on this page is protected by DRM, so it cannot be saved' }];
  extension = await connectWhenUp(port, (request) => answers.shift() ?? savedVideo(request));
  try {
    const before = api.counts.length;
    const refused = await keyed.download({ url: 'https://example.com/film' });
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /Could not save a video from https:\/\/example\.com\/film\. DRM_PROTECTED/);
    assert.match(refused.content[0].text, /Do not look for another way/);
    // The permit bought for it pays for the next video.
    const next = await keyed.download({ url: 'https://example.com/launch' });
    assert.match(next.content[0].text, /Counted as one scrape/);
    assert.equal(api.counts.length, before + 1);
    assert.equal(extension.downloads[0].permit, extension.downloads[1].permit);
    assert.equal((await keyed.download({ url: 'ftp://example.com/a.mp4' })).isError, true);
    assert.equal(extension.downloads.length, 2);
  } finally {
    keyed.stop();
    api.accounts = false;
  }
});

test('an extension too old to save videos is not asked to', async () => {
  extension.close();
  await sleep(100);
  extension = await connectWhenUp(port, savedVideo, undefined, '0.3.0');
  const result = await helper.download({ url: 'https://example.com/launch' });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /EXTENSION_OUTDATED: Saving videos needs version 0\.4\.0 or newer/);
  assert.equal(extension.downloads.length, 0);
  // It still reads pages.
  assert.equal((await helper.call({ url: 'https://example.com/' })).isError, undefined);
});

test('passes on the extension\'s refusal with what to do next', async () => {
  extension.close();
  await sleep(100);
  extension = await connectWhenUp(port, () => ({ ok: false, code: 'BLOCKED_SITE', message: 'chase.com is a banking or money site, which is blocked by default' }));
  const result = await helper.call({ url: 'https://chase.com/' });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /BLOCKED_SITE: chase\.com is a banking or money site/);
  assert.match(result.content[0].text, /Do not look for another way/);
});

test('says how to set up when no extension is connected', async () => {
  extension.close();
  await sleep(100);
  const result = await helper.call({ url: 'https://example.com/' });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /NO_EXTENSION/);
  assert.match(result.content[0].text, /realtimefetch\.com\/docs#signed-in/);
});
