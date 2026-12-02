import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { setStripeForTest, toAccountStatus, type StripeLike } from '../src/billing.js';
import { config } from '../src/config.js';
import { clearCache } from '../src/scrape.js';
import { setSecretsForTest } from '../src/secrets.js';
import { MemoryStore, setStoreForTest } from '../src/store.js';
import { currentPeriod, setUsageSinkForTest, type UsageEvent } from '../src/usage.js';

const ARTICLE = `<!doctype html><html><head><title>Paid Article</title></head><body><article><h1>Paid Article</h1>${'<p>Realtime scraping turns a live page into clean markdown that a model can read.</p>'.repeat(6)}</article></body></html>`;

let origin: string;
let site: http.Server;
let app: FastifyInstance;
let store: MemoryStore;
let usage: UsageEvent[];
let stripeCalls: Array<{ op: string; args: unknown }>;
let sessionStatus: 'open' | 'complete';
const realFetch = globalThis.fetch;

const fakeStripe = {
  checkout: {
    sessions: {
      create: async (args: unknown) => {
        stripeCalls.push({ op: 'checkout.create', args });
        return { url: 'https://checkout.stripe.test/pay/cs_test_abc' };
      },
      retrieve: async (id: string) => {
        if (id !== 'cs_test_1234567890') throw new Error('No such checkout session');
        return {
          status: sessionStatus,
          mode: 'subscription',
          customer: 'cus_1',
          customer_details: { email: 'dev@example.com' },
          subscription: { id: 'sub_1', status: 'active' },
        };
      },
    },
  },
  billingPortal: {
    sessions: {
      create: async (args: unknown) => {
        stripeCalls.push({ op: 'portal.create', args });
        return { url: 'https://billing.stripe.test/session/xyz' };
      },
    },
  },
  webhooks: {
    constructEvent: (body: Buffer, signature: string) => {
      if (signature !== 'good') throw new Error('bad signature');
      return JSON.parse(body.toString('utf8'));
    },
  },
} as unknown as StripeLike;

const scrapeAs = (key: string | undefined, url: string, extra: object = {}) =>
  app.inject({
    method: 'POST',
    url: '/v1/scrape',
    headers: key ? { authorization: `Bearer ${key}` } : {},
    payload: { url, render: 'never', ...extra },
  });

async function signUp(): Promise<string> {
  sessionStatus = 'complete';
  const res = await app.inject({ url: '/v1/billing/session?session_id=cs_test_1234567890' });
  return res.json().data.apiKey;
}

before(async () => {
  site = http.createServer((req, res) => {
    if (req.url === '/article') res.writeHead(200, { 'content-type': 'text/html' }).end(ARTICLE);
    else res.writeHead(404, { 'content-type': 'text/html' }).end('<h1>Not found</h1>');
  });
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  config.allowPrivateNetworks = true;
  config.accountsEnabled = true;
  config.siteUrl = 'https://realtimefetch.com';
  app = await buildApp();
});

beforeEach(() => {
  clearCache();
  store = new MemoryStore();
  usage = [];
  stripeCalls = [];
  sessionStatus = 'complete';
  config.rateLimitPerMinute = 120;
  config.monthlyScrapeLimit = 50_000;
  setStoreForTest(store);
  setStripeForTest(fakeStripe);
  setUsageSinkForTest(async (event) => void usage.push(event));
  setSecretsForTest({ stripeSecretKey: 'sk_test', stripeWebhookSecret: 'whsec', stripePriceId: 'price_1' });
  globalThis.fetch = realFetch;
});

after(async () => {
  await app.close();
  await new Promise((resolve) => site.close(resolve));
  config.accountsEnabled = false;
  setStoreForTest(undefined);
  setStripeForTest(undefined);
  setUsageSinkForTest(undefined);
  setSecretsForTest(undefined);
  globalThis.fetch = realFetch;
});

describe('signup', () => {
  it('starts a Stripe Checkout for the metered price', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/billing/checkout', payload: {} });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().data.url, 'https://checkout.stripe.test/pay/cs_test_abc');
    const args = stripeCalls[0].args as { mode: string; line_items: unknown[]; success_url: string };
    assert.equal(args.mode, 'subscription');
    assert.deepEqual(args.line_items, [{ price: 'price_1' }]);
    assert.equal(args.success_url, 'https://realtimefetch.com/welcome?session_id={CHECKOUT_SESSION_ID}');
  });

  it('says so when billing is not configured', async () => {
    setSecretsForTest({});
    const res = await app.inject({ method: 'POST', url: '/v1/billing/checkout', payload: {} });
    assert.equal(res.statusCode, 503);
    assert.equal(res.json().error.code, 'BILLING_UNAVAILABLE');
  });

  it('issues the API key exactly once', async () => {
    const first = await app.inject({ url: '/v1/billing/session?session_id=cs_test_1234567890' });
    const data = first.json().data;
    assert.match(data.apiKey, /^rt_live_[\w-]{32}$/);
    assert.equal(data.email, 'dev@example.com');
    assert.equal(data.alreadyIssued, false);
    // Only a hash is stored.
    assert.ok(!JSON.stringify([...store.accounts.values()]).includes(data.apiKey));

    const second = await app.inject({ url: '/v1/billing/session?session_id=cs_test_1234567890' });
    assert.equal(second.json().data.alreadyIssued, true);
    assert.equal(second.json().data.apiKey, undefined);
    assert.equal(second.json().data.keyPrefix, data.keyPrefix);
  });

  it('refuses unfinished, unknown and malformed checkout sessions', async () => {
    sessionStatus = 'open';
    assert.equal((await app.inject({ url: '/v1/billing/session?session_id=cs_test_1234567890' })).statusCode, 409);
    assert.equal((await app.inject({ url: '/v1/billing/session?session_id=cs_test_0000000000' })).statusCode, 404);
    assert.equal((await app.inject({ url: '/v1/billing/session?session_id=nope' })).statusCode, 400);
    assert.equal(store.accounts.size, 0);
  });
});

describe('authenticated scraping', () => {
  it('rejects missing and unknown keys', async () => {
    assert.equal((await scrapeAs(undefined, `${origin}/article`)).statusCode, 401);
    assert.equal((await scrapeAs('rt_live_wrong', `${origin}/article`)).statusCode, 401);
    assert.equal(usage.length, 0);
  });

  it('bills a delivered page once and not its cached repeat', async () => {
    const key = await signUp();
    const first = await scrapeAs(key, `${origin}/article`);
    assert.equal(first.statusCode, 200);
    assert.match(first.json().data.markdown, /Realtime scraping/);
    const again = await scrapeAs(key, `${origin}/article`);
    assert.equal(again.json().data.cached, true);

    assert.equal(usage.length, 1);
    assert.equal(usage[0].customerId, 'cus_1');
    assert.equal(await store.getUsage('cus_1', currentPeriod()), 1);
  });

  it('does not bill error pages or failed scrapes', async () => {
    const key = await signUp();
    assert.equal((await scrapeAs(key, `${origin}/missing`)).json().data.statusCode, 404);
    assert.equal((await scrapeAs(key, 'not a url')).statusCode, 400);
    assert.equal(usage.length, 0);
  });

  it('bills scrapes made through the MCP tool', async () => {
    const key = await signUp();
    const res = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${key}`, accept: 'application/json, text/event-stream' },
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'scrape', arguments: { url: `${origin}/article`, render: 'never' } },
      },
    });
    assert.equal(res.statusCode, 200);
    assert.match(res.json().result.content[0].text, /Paid Article/);
    assert.equal(usage.length, 1);
  });

  it('enforces the per-minute rate limit and the monthly limit', async () => {
    const key = await signUp();
    config.rateLimitPerMinute = 2;
    assert.equal((await scrapeAs(key, `${origin}/article`)).statusCode, 200);
    assert.equal((await scrapeAs(key, `${origin}/article`)).statusCode, 200);
    const limited = await scrapeAs(key, `${origin}/article`);
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.json().error.code, 'RATE_LIMITED');

    config.rateLimitPerMinute = 1_000;
    config.monthlyScrapeLimit = 1;
    const capped = await scrapeAs(key, `${origin}/article`, { maxAge: 0 });
    assert.equal(capped.statusCode, 429);
    assert.equal(capped.json().error.code, 'QUOTA_EXCEEDED');
  });

  it('stops scraping when the subscription lapses, via the Stripe webhook', async () => {
    const key = await signUp();
    const event = (type: string, status: string) => ({
      method: 'POST' as const,
      url: '/v1/billing/webhook',
      headers: { 'stripe-signature': 'good', 'content-type': 'application/json' },
      payload: JSON.stringify({ type, data: { object: { customer: 'cus_1', status } } }),
    });

    const forged = await app.inject({ ...event('customer.subscription.deleted', 'canceled'), headers: { 'stripe-signature': 'bad', 'content-type': 'application/json' } });
    assert.equal(forged.statusCode, 400);
    assert.equal((await scrapeAs(key, `${origin}/article`)).statusCode, 200);

    await app.inject(event('customer.subscription.updated', 'past_due'));
    const overdue = await scrapeAs(key, `${origin}/article`, { maxAge: 0 });
    assert.equal(overdue.statusCode, 402);
    assert.equal(overdue.json().error.code, 'PAYMENT_REQUIRED');
    // The account page must stay reachable so the customer can fix their card.
    const account = await app.inject({ url: '/v1/account', headers: { authorization: `Bearer ${key}` } });
    assert.equal(account.json().data.status, 'past_due');

    await app.inject(event('customer.subscription.updated', 'active'));
    assert.equal((await scrapeAs(key, `${origin}/article`, { maxAge: 0 })).statusCode, 200);
  });
});

describe('account', () => {
  it('reports usage and estimated cost', async () => {
    const key = await signUp();
    await scrapeAs(key, `${origin}/article`);
    const res = await app.inject({ url: '/v1/account', headers: { 'x-api-key': key } });
    const data = res.json().data;
    assert.equal(data.email, 'dev@example.com');
    assert.deepEqual(data.usage, { period: currentPeriod(), scrapes: 1, estimatedCostUsd: 0.01 });
    assert.equal(data.pricePerScrapeUsd, 0.01);
  });

  it('rotating the key retires the old one', async () => {
    const key = await signUp();
    const rotated = await app.inject({ method: 'POST', url: '/v1/account/rotate-key', headers: { authorization: `Bearer ${key}` } });
    const next = rotated.json().data.apiKey;
    assert.notEqual(next, key);
    assert.equal((await scrapeAs(key, `${origin}/article`)).statusCode, 401);
    assert.equal((await scrapeAs(next, `${origin}/article`)).statusCode, 200);
  });

  it('opens the billing portal for the calling customer', async () => {
    const key = await signUp();
    const res = await app.inject({ method: 'POST', url: '/v1/billing/portal', headers: { authorization: `Bearer ${key}` } });
    assert.equal(res.json().data.url, 'https://billing.stripe.test/session/xyz');
    assert.deepEqual(stripeCalls.at(-1)!.args, { customer: 'cus_1', return_url: 'https://realtimefetch.com/account' });
  });

  it('answers CORS preflight for the site origin only', async () => {
    const preflight = (o: string) =>
      app.inject({ method: 'OPTIONS', url: '/v1/account', headers: { origin: o, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' } });
    assert.equal((await preflight('https://realtimefetch.com')).headers['access-control-allow-origin'], 'https://realtimefetch.com');
    assert.equal((await preflight('https://evil.example')).headers['access-control-allow-origin'], undefined);
  });
});
