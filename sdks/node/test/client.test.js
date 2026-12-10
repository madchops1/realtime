import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import { RealtimeFetch, RealtimeFetchError } from '../src/index.js';

const PAGE = {
  url: 'https://example.com',
  finalUrl: 'https://example.com/',
  statusCode: 200,
  contentType: 'text/html',
  renderedWith: 'http',
  fetchedAt: '2026-01-01T00:00:00.000Z',
  cached: false,
  elapsedMs: 120,
  metadata: { title: 'Example' },
  markdown: '# Example',
  links: ['https://example.com/a'],
};

let server;
let apiUrl;
let seen;
let reply;
let client;

before(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      seen.push({ path: req.url, headers: req.headers, body: JSON.parse(raw) });
      const [status, payload] = reply;
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  apiUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

beforeEach(() => {
  seen = [];
  reply = [200, { success: true, data: PAGE }];
  client = new RealtimeFetch({ apiKey: 'rt_test_key', apiUrl: apiUrl + '/' });
});

test('scrape sends the key and only the options given', async () => {
  const page = await client.scrape('https://example.com', { formats: ['markdown', 'links'], maxAge: 0, onlyMainContent: false, render: undefined });
  assert.equal(seen[0].path, '/v1/scrape');
  assert.equal(seen[0].headers.authorization, 'Bearer rt_test_key');
  assert.deepEqual(seen[0].body, { url: 'https://example.com', formats: ['markdown', 'links'], maxAge: 0, onlyMainContent: false });
  assert.deepEqual(page, PAGE);
});

test('markdown returns the text', async () => {
  assert.equal(await client.markdown('https://example.com', { render: 'never' }), '# Example');
  assert.deepEqual(seen[0].body, { url: 'https://example.com', render: 'never', formats: ['markdown'] });
});

test('no key sends no authorization header', async () => {
  await new RealtimeFetch({ apiKey: '', apiUrl }).scrape('https://example.com');
  assert.equal(seen[0].headers.authorization, undefined);
});

test('an API error carries code and status', async () => {
  reply = [401, { success: false, error: { code: 'UNAUTHORIZED', message: 'Bad key' } }];
  await assert.rejects(client.scrape('https://example.com'), (err) => {
    assert.ok(err instanceof RealtimeFetchError);
    assert.deepEqual([err.code, err.status, err.detail, err.message], ['UNAUTHORIZED', 401, 'Bad key', 'UNAUTHORIZED: Bad key']);
    return true;
  });
});

test('a non-JSON answer', async () => {
  reply = [502, '<html>Bad gateway</html>'];
  await assert.rejects(client.scrape('https://example.com'), (err) => err.code === 'HTTP_502' && err.status === 502);
});

test('an unreachable API', async () => {
  const offline = new RealtimeFetch({ apiKey: 'k', apiUrl: 'http://127.0.0.1:1', timeout: 2000 });
  await assert.rejects(offline.scrape('https://example.com'), (err) => err.code === 'CONNECTION_FAILED' && err.status === undefined);
});
