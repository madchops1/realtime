import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { config } from '../src/config.js';
import { extract } from '../src/extract.js';
import { clearCache } from '../src/scrape.js';
import { assertUrlAllowed, BlockedUrlError, isPublicIp } from '../src/ssrf.js';

const paragraph =
  '<p>Realtime scraping turns a live page into clean markdown that a model can read. <a href="/docs">Docs</a></p>';
const ARTICLE = `<!doctype html><html lang="en"><head><title>Test Article</title>
<meta name="description" content="A page for tests"></head><body>
<nav><a href="/nav-only">Navigation link</a></nav>
<article><h1>Test Article</h1>${paragraph.repeat(6)}
<table><tr><th>Plan</th><th>Price</th></tr><tr><td>Pro</td><td>$20</td></tr></table></article>
<footer>Footer boilerplate</footer><script>window.secret = 1</script></body></html>`;

let origin: string;
let site: http.Server;
let app: FastifyInstance;
let hits = 0;

before(async () => {
  site = http.createServer((req, res) => {
    hits++;
    if (req.url === '/article') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(ARTICLE);
    } else if (req.url === '/redirect') {
      res.writeHead(302, { location: '/article' }).end();
    } else if (req.url === '/data.json') {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"a":1}');
    } else if (req.url === '/file.bin') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' }).end('\u0000\u0001');
    } else {
      res.writeHead(404, { 'content-type': 'text/html' }).end('<h1>Not found</h1>');
    }
  });
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  app = await buildApp();
});

after(async () => {
  await app.close();
  site.close();
});

beforeEach(() => {
  clearCache();
  config.allowPrivateNetworks = true;
  config.apiKeys = [];
  hits = 0;
});

const post = (body: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url: '/v1/scrape', payload: body as object, headers });

describe('ssrf guard', () => {
  it('classifies addresses', () => {
    for (const ip of ['127.0.0.1', '10.0.0.5', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', '::ffff:127.0.0.1', 'fd00::1', '0.0.0.0']) {
      assert.equal(isPublicIp(ip), false, ip);
    }
    for (const ip of ['1.1.1.1', '93.184.216.34', '2606:4700:4700::1111']) {
      assert.equal(isPublicIp(ip), true, ip);
    }
  });

  it('rejects internal and non-http URLs', () => {
    config.allowPrivateNetworks = false;
    for (const url of [
      'http://localhost:3000/',
      'http://127.0.0.1/',
      'http://2130706433/', // decimal form of 127.0.0.1
      'http://0x7f.1/',
      'http://[::1]/',
      'http://169.254.169.254/latest/meta-data/',
      'http://intranet/',
      'http://printer.local/',
      'file:///etc/passwd',
      'ftp://example.com/',
      'http://user:pass@example.com/',
    ]) {
      assert.throws(() => assertUrlAllowed(url), BlockedUrlError, url);
    }
    assert.equal(assertUrlAllowed('https://example.com/a').hostname, 'example.com');
  });
});

describe('extract', () => {
  it('keeps main content, drops chrome, absolutizes links', () => {
    const out = extract(ARTICLE, 'https://example.com/blog/post', { onlyMainContent: true });
    assert.equal(out.metadata.title, 'Test Article');
    assert.equal(out.metadata.description, 'A page for tests');
    assert.equal(out.metadata.language, 'en');
    assert.match(out.markdown, /Realtime scraping turns a live page/);
    assert.match(out.markdown, /\[Docs\]\(https:\/\/example\.com\/docs\)/);
    assert.match(out.markdown, /\| Plan \| Price \|/);
    assert.doesNotMatch(out.markdown, /Footer boilerplate|Navigation link|window\.secret/);
    assert.ok(out.links.includes('https://example.com/nav-only'));
  });

  it('keeps chrome when onlyMainContent is false', () => {
    const out = extract(ARTICLE, 'https://example.com/', { onlyMainContent: false });
    assert.match(out.markdown, /Footer boilerplate/);
  });

  it('leaves out an image written into the page as data, or uses its lazy-load address', () => {
    const data = 'data:image/png;base64,AAAA';
    const html = `<!doctype html><html><head><title>Pics</title></head><body><p>Intro text.</p><img src="${data}" alt="inline"><img src="${data}" data-src="/real.png" alt="lazy"><img src="/plain.png" alt="plain"></body></html>`;
    const out = extract(html, 'https://example.com/a', { onlyMainContent: false });
    assert.doesNotMatch(out.markdown, /data:image/);
    assert.doesNotMatch(out.markdown, /inline/);
    assert.match(out.markdown, /!\[lazy\]\(https:\/\/example\.com\/real\.png\)/);
    assert.match(out.markdown, /!\[plain\]\(https:\/\/example\.com\/plain\.png\)/);
  });

  it('keeps a listing when the only article-like block is a small part of the page', () => {
    const cards = Array.from({ length: 40 }, (_, i) => `<li><h4>Jacket ${i}</h4><span>$${i + 50}.00</span></li>`).join('');
    const listing = `<!doctype html><html><head><title>Jackets</title></head><body><main><ul>${cards}</ul></main>
<section><h2>Newsletter</h2><p>${'Join our community and get early access to sales and new products. '.repeat(4)}</p></section></body></html>`;
    const out = extract(listing, 'https://shop.example/collections/jackets', { onlyMainContent: true });
    assert.match(out.markdown, /Jacket 0/);
    assert.match(out.markdown, /Jacket 39/);
    assert.match(out.markdown, /\$89\.00/);
  });

  it('adds price and stock from structured product data', () => {
    const offer = (availability: string) => ({
      '@type': 'Offer',
      price: '84.99',
      priceCurrency: 'USD',
      availability: `http://schema.org/${availability}`,
    });
    const group = {
      '@context': 'https://schema.org',
      '@type': 'ProductGroup',
      name: 'Protector suit',
      brand: { '@type': 'Brand', name: 'Acme' },
      hasVariant: [
        { '@type': 'Product', name: 'Suit / 27', offers: offer('OutOfStock') },
        { '@type': 'Product', name: 'Suit / 30', offers: offer('InStock') },
      ],
    };
    const single = {
      '@graph': [
        {
          '@type': 'Product',
          name: 'Vest',
          offers: [{ '@type': 'Offer', price: 69.99, priceCurrency: 'USD', availability: 'https://schema.org/InStock' }],
        },
      ],
    };
    const page = (data: unknown[]) =>
      `<!doctype html><html><head><title>Shop</title>${data
        .map((d) => `<script type="application/ld+json">${JSON.stringify(d)}</script>`)
        .join('')}
<script type="application/ld+json">{not json</script></head><body><article>${paragraph.repeat(6)}</article></body></html>`;

    const variants = extract(page([group]), 'https://shop.example/p', { onlyMainContent: true }).markdown;
    assert.match(variants, /^## Product data/);
    assert.match(variants, /\*\*Protector suit\*\* by Acme/);
    assert.match(variants, /\| Suit \/ 27 \| 84\.99 USD \| Out of stock \|/);
    assert.match(variants, /\| Suit \/ 30 \| 84\.99 USD \| In stock \|/);
    assert.match(variants, /Realtime scraping turns a live page/);

    // The same product described twice is listed once.
    const once = extract(page([single, single]), 'https://shop.example/p', { onlyMainContent: true }).markdown;
    assert.equal(once.match(/\*\*Vest\*\*/g)?.length, 1);
    assert.match(once, /- Price: 69\.99 USD, In stock/);

    assert.doesNotMatch(extract(ARTICLE, 'https://example.com/', { onlyMainContent: true }).markdown, /Product data/);
  });
});

describe('POST /v1/scrape', () => {
  it('returns markdown and requested formats', async () => {
    const res = await post({ url: `${origin}/article`, render: 'never', formats: ['markdown', 'links', 'rawHtml'] });
    assert.equal(res.statusCode, 200);
    const { success, data } = res.json();
    assert.equal(success, true);
    assert.equal(data.statusCode, 200);
    assert.equal(data.renderedWith, 'http');
    assert.equal(data.cached, false);
    assert.match(data.markdown, /# Test Article|Realtime scraping/);
    assert.ok(data.links.includes(`${origin}/docs`));
    assert.match(data.rawHtml, /<article>/);
    assert.equal(data.html, undefined);
  });

  it('serves repeats from cache and honours maxAge: 0', async () => {
    const body = { url: `${origin}/article`, render: 'never' };
    await post(body);
    const second = (await post(body)).json().data;
    assert.equal(second.cached, true);
    assert.equal(hits, 1);
    const fresh = (await post({ ...body, maxAge: 0 })).json().data;
    assert.equal(fresh.cached, false);
    assert.equal(hits, 2);
  });

  it('follows redirects and reports the final URL', async () => {
    const { data } = (await post({ url: `${origin}/redirect`, render: 'never' })).json();
    assert.equal(data.finalUrl, `${origin}/article`);
  });

  it('wraps JSON and rejects binary content', async () => {
    const json = (await post({ url: `${origin}/data.json`, render: 'never' })).json().data;
    assert.match(json.markdown, /```json\n\{"a":1\}\n```/);
    const bin = await post({ url: `${origin}/file.bin`, render: 'never' });
    assert.equal(bin.statusCode, 415);
    assert.equal(bin.json().error.code, 'UNSUPPORTED_CONTENT');
  });

  it('validates the request body', async () => {
    const res = await post({ url: 'not a url' });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error.code, 'INVALID_REQUEST');
  });

  it('blocks private targets before connecting', async () => {
    config.allowPrivateNetworks = false;
    const direct = await post({ url: `${origin}/article` });
    assert.equal(direct.statusCode, 400);
    assert.equal(direct.json().error.code, 'URL_BLOCKED');
    assert.equal(hits, 0);
  });

  it('requires an API key when keys are configured', async () => {
    config.apiKeys = ['secret-key'];
    const body = { url: `${origin}/article`, render: 'never' };
    assert.equal((await post(body)).statusCode, 401);
    assert.equal((await post(body, { authorization: 'Bearer wrong' })).statusCode, 401);
    assert.equal((await post(body, { authorization: 'Bearer secret-key' })).statusCode, 200);
    assert.equal((await post(body, { 'x-api-key': 'secret-key' })).statusCode, 200);
  });
});

describe('POST /mcp', () => {
  const rpc = (payload: object) =>
    app.inject({
      method: 'POST',
      url: '/mcp',
      payload,
      headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    });

  it('lists and calls the scrape tool', async () => {
    const list = (await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).json();
    assert.deepEqual(list.result.tools.map((t: { name: string }) => t.name), ['scrape']);

    const call = (
      await rpc({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'scrape', arguments: { url: `${origin}/article`, render: 'never' } },
      })
    ).json();
    const text = call.result.content[0].text as string;
    assert.match(text, /^# Test Article\nSource: /);
    assert.match(text, /Realtime scraping turns a live page/);
  });

  it('reports scrape failures as tool errors', async () => {
    config.allowPrivateNetworks = false;
    const call = (
      await rpc({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'scrape', arguments: { url: 'http://127.0.0.1:1/' } },
      })
    ).json();
    assert.equal(call.result.isError, true);
    assert.match(call.result.content[0].text, /URL_BLOCKED/);
  });
});
