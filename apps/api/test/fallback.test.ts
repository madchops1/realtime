import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { config } from '../src/config.js';
import { registerFallback, type FallbackTier } from '../src/fallback.js';
import { clearCache, scrape, ScrapeError } from '../src/scrape.js';

const ARTICLE = `<!doctype html><html><head><title>Article</title></head><body><article><h1>Article</h1>${'<p>Realtime scraping turns a live page into clean markdown that a model can read.</p>'.repeat(6)}</article></body></html>`;
const REFUSAL = '<!doctype html><html><head><title>Go away</title></head><body><p>refused-marker</p></body></html>';

let origin: string;
let site: http.Server;
let fetched: string[];

/** A stand-in tier: it calls any page containing `refused-marker` a refusal, and can fetch the real one. */
function tier(overrides: Partial<FallbackTier> = {}): FallbackTier {
  return {
    label: 'stand-in',
    ready: async () => true,
    assess: (page) => (page.rawHtml.includes('refused-marker') ? 'refused' : undefined),
    fetch: async (url) => {
      fetched.push(url);
      return { finalUrl: url, status: 200, contentType: 'text/html; charset=utf-8', body: ARTICLE };
    },
    ...overrides,
  };
}

before(async () => {
  site = http.createServer((req, res) => {
    if (req.url === '/refused') res.writeHead(403, { 'content-type': 'text/html' }).end(REFUSAL);
    else res.writeHead(200, { 'content-type': 'text/html' }).end(ARTICLE);
  });
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  config.allowPrivateNetworks = true;
});

beforeEach(() => {
  clearCache();
  fetched = [];
  registerFallback(undefined);
});

after(async () => {
  registerFallback(undefined);
  await new Promise((resolve) => site.close(resolve));
});

describe('fallback tier', () => {
  it('is not needed: without one, the page is returned as the site answered', async () => {
    const result = await scrape({ url: `${origin}/refused`, render: 'never' });
    assert.equal(result.statusCode, 403);
    assert.equal(result.renderedWith, 'http');
  });

  it('fetches a refused page and reports its own label', async () => {
    registerFallback(tier());
    const result = await scrape({ url: `${origin}/refused` });
    assert.equal(result.statusCode, 200);
    assert.equal(result.renderedWith, 'stand-in');
    assert.match(result.markdown ?? '', /Realtime scraping/);
    assert.deepEqual(fetched, [`${origin}/refused`]);
  });

  it('is left alone for pages the built-in tiers can read', async () => {
    registerFallback(tier());
    const result = await scrape({ url: `${origin}/article` });
    assert.equal(result.renderedWith, 'http');
    assert.deepEqual(fetched, []);
  });

  it('answers BLOCKED when the page is still refused', async () => {
    registerFallback(tier({ fetch: async () => { throw new Error('no luck'); } }));
    await assert.rejects(scrape({ url: `${origin}/refused` }), (err: unknown) => {
      assert.ok(err instanceof ScrapeError);
      assert.equal(err.code, 'BLOCKED');
      return true;
    });
  });

  it('answers SITE_RATE_LIMITED, not an empty page, when every tier was told to slow down', async () => {
    registerFallback(
      tier({ fetch: async (url) => ({ finalUrl: url, status: 429, contentType: 'text/html', body: '' }) }),
    );
    await assert.rejects(scrape({ url: `${origin}/refused` }), (err: unknown) => {
      assert.ok(err instanceof ScrapeError);
      assert.equal(err.code, 'SITE_RATE_LIMITED');
      assert.match(err.message, /127\.0\.0\.1 answered HTTP 429/);
      return true;
    });
  });

  it('is skipped while it is not ready', async () => {
    registerFallback(tier({ ready: async () => false }));
    await assert.rejects(scrape({ url: `${origin}/refused` }), /refused/);
    assert.deepEqual(fetched, []);
  });
});
