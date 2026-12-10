// The local helper (apps/plugin/local/server.mjs) against this API: it signs in through OAuth the
// way a person would, then counts a page read in the browser as one scrape.
// Needs Node 22+ for the built-in WebSocket client that stands in for the browser extension.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { generateKey } from '../src/accounts.js';
import { buildApp } from '../src/app.js';
import { config } from '../src/config.js';
import { setSecretsForTest } from '../src/secrets.js';
import { MemoryStore, setStoreForTest } from '../src/store.js';
import { currentPeriod, setUsageSinkForTest, type UsageEvent } from '../src/usage.js';

const HELPER = fileURLToPath(new URL('../../plugin/local/server.mjs', import.meta.url));
const hasWebSocket = typeof (globalThis as { WebSocket?: unknown }).WebSocket === 'function';

let app: FastifyInstance;
let api: string;
let store: MemoryStore;
let apiKey: string;
let usage: UsageEvent[];
const permitKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' });

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });

before(async () => {
  config.accountsEnabled = true;
  config.siteUrl = 'https://realtimefetch.com';
  config.oauthConsentPerMinute = 1_000;
  app = await buildApp();
  await app.listen({ host: '127.0.0.1', port: 0 });
  api = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  config.apiUrl = api;
  store = new MemoryStore();
  setStoreForTest(store);
  setSecretsForTest({ localReadSigningKey: permitKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string });
  usage = [];
  setUsageSinkForTest(async (event) => void usage.push(event));
  const key = generateKey();
  apiKey = key.apiKey;
  await store.createAccount({
    customerId: 'cus_1',
    email: 'dev@example.com',
    keyHash: key.keyHash,
    keyPrefix: key.keyPrefix,
    status: 'active',
    createdAt: new Date().toISOString(),
  });
});

after(async () => {
  await app.close();
  config.accountsEnabled = false;
  setStoreForTest(undefined);
  setSecretsForTest(undefined);
  setUsageSinkForTest(undefined);
});

describe('local helper', () => {
  it('signs in through the consent page, then bills a page read in the browser as one scrape', { skip: !hasWebSocket }, async () => {
    const port = await freePort();
    const child = spawn(process.execPath, [HELPER], {
      env: {
        ...process.env,
        REALTIME_API_URL: api,
        REALTIME_API_KEY: '',
        REALTIME_LOCAL_PORT: String(port),
        REALTIME_LOCAL_DIR: mkdtempSync(join(tmpdir(), 'realtime-local-')),
        REALTIME_LOCAL_NO_BROWSER: '1',
        REALTIME_LOCAL_SIGN_IN_WAIT_MS: '300',
      },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const waiting = new Map<number, (message: { result: { isError?: boolean; content: Array<{ text: string }> } }) => void>();
    createInterface({ input: child.stdout! }).on('line', (line) => {
      const message = JSON.parse(line);
      waiting.get(message.id)?.(message);
    });
    let next = 1;
    const call = (url: string) =>
      new Promise<{ isError?: boolean; content: Array<{ text: string }> }>((resolve) => {
        const id = next++;
        waiting.set(id, (message) => resolve(message.result));
        child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'scrape_signed_in', arguments: { url } } })}\n`);
      });

    // The stand-in extension answers a read with a page, as the real one does, only when the read
    // comes with a permit this API signed.
    let reads = 0;
    const genuine = (permit: unknown) => {
      if (typeof permit !== 'string') return false;
      const [payload, signature] = permit.split('.');
      return verify('sha256', Buffer.from(payload), { key: permitKeys.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature ?? '', 'base64url'));
    };
    const WS = (globalThis as unknown as { WebSocket: new (url: string, init: object) => any }).WebSocket;
    let ws: any;
    for (let i = 0; i < 50 && !ws; i++) {
      ws = await new Promise((resolve) => {
        const socket = new WS(`ws://127.0.0.1:${port}`, { headers: { Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' } });
        socket.onerror = () => resolve(undefined);
        socket.onmessage = ({ data }: { data: string }) => {
          const message = JSON.parse(data);
          if (message.type === 'hello') {
            socket.send(JSON.stringify({ type: 'hello', version: 'test' }));
            resolve(socket);
          }
          if (message.type === 'read' && !genuine(message.permit)) {
            socket.send(JSON.stringify({ type: 'result', id: message.id, ok: false, code: 'PERMIT_NEEDED', message: 'No permit' }));
          } else if (message.type === 'read') {
            reads++;
            const missing = message.url.endsWith('/missing');
            socket.send(JSON.stringify({ type: 'result', id: message.id, ok: true, url: message.url, status: missing ? 404 : 200, title: missing ? 'Not found' : 'Members', markdown: (missing ? 'Nothing here. ' : 'Members only. ').repeat(40), readAt: new Date().toISOString(), looksLikeLogin: false }));
          }
        };
      });
      if (!ws) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(ws, 'the helper accepted the extension');

    try {
      // Not signed in: no page is opened, and the tool hands over the sign-in link.
      const first = await call('https://example.com/members');
      assert.equal(first.isError, true);
      const link = /SIGN_IN_NEEDED: .*?(http\S+\/oauth\/authorize\?\S+?)\. /.exec(first.content[0].text)?.[1];
      assert.ok(link, first.content[0].text);
      assert.equal(reads, 0);

      // The consent page loads, and the person allows it with their API key.
      const consentPage = await fetch(link);
      assert.equal(consentPage.status, 200);
      assert.match(await consentPage.text(), /Realtime Fetch signed-in pages/);
      const allowed = await fetch(`${api}/oauth/authorize`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ ...Object.fromEntries(new URL(link).searchParams), decision: 'allow', api_key: apiKey }).toString(),
        redirect: 'manual',
      });
      assert.equal(allowed.status, 302);
      const back = await fetch(allowed.headers.get('location')!);
      assert.match(await back.text(), /Signed in to Realtime Fetch/);

      // Signed in: the page is delivered and billed once. The API was told nothing about it.
      const second = await call('https://example.com/members');
      assert.equal(second.isError, undefined, second.content[0].text);
      assert.match(second.content[0].text, /Counted as one scrape/);
      assert.match(second.content[0].text, /Members only/);
      assert.equal(reads, 1);
      assert.equal(usage.length, 1);
      assert.equal(usage[0].customerId, 'cus_1');
      assert.equal(await store.getUsage('cus_1', currentPeriod()), 1);

      // The site's error page is handed over but not counted: its permit pays for the next page.
      const missing = await call('https://example.com/missing');
      assert.match(missing.content[0].text, /Not counted/);
      assert.match(missing.content[0].text, /answered HTTP 404/);
      assert.equal(usage.length, 2);
      const third = await call('https://example.com/members');
      assert.match(third.content[0].text, /Counted as one scrape/);
      assert.equal(usage.length, 2);
    } finally {
      ws.close();
      child.kill();
    }
  });
});
