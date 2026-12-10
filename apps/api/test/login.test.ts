import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { generateKey } from '../src/accounts.js';
import { buildApp } from '../src/app.js';
import { setStripeForTest, type StripeLike } from '../src/billing.js';
import { config } from '../src/config.js';
import { setSecretsForTest } from '../src/secrets.js';
import { MemoryStore, setStoreForTest } from '../src/store.js';

const SITE = 'https://realtimefetch.com';
const API = 'https://api.realtimefetch.com';
const PROVIDER_SECRETS = {
  stripeSecretKey: 'sk_test',
  stripePriceId: 'price_1',
  googleClientId: 'g-id',
  googleClientSecret: 'g-secret',
  githubClientId: 'gh-id',
  githubClientSecret: 'gh-secret',
};

let app: FastifyInstance;
let store: MemoryStore;
let checkoutArgs: Array<Record<string, unknown>>;
let customerArgs: Array<Record<string, unknown>>;
let providerCalls: string[];
let googleUser: Record<string, unknown>;
let githubEmails: Array<{ email: string; primary: boolean; verified: boolean }>;
const realFetch = globalThis.fetch;

const fakeStripe = {
  customers: {
    create: async (args: Record<string, unknown>, options: Record<string, unknown>) => {
      customerArgs.push({ ...args, ...options });
      return { id: 'cus_trial' };
    },
  },
  checkout: {
    sessions: {
      create: async (args: Record<string, unknown>) => {
        checkoutArgs.push(args);
        return { url: 'https://checkout.stripe.test/pay/cs_test_abc' };
      },
      retrieve: async () => ({
        status: 'complete',
        mode: 'subscription',
        customer: checkoutArgs.at(-1)?.customer ?? 'cus_new',
        customer_details: { email: 'dev@example.com' },
        client_reference_id: checkoutArgs.at(-1)?.client_reference_id ?? null,
        subscription: { id: 'sub_1', status: 'active' },
      }),
    },
  },
} as unknown as StripeLike;

/** Stands in for Google and GitHub. */
const fakeProviders: typeof fetch = async (input) => {
  const url = String(input instanceof Request ? input.url : input);
  providerCalls.push(url);
  const reply = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  if (url === 'https://oauth2.googleapis.com/token') return reply({ access_token: 'g-token' });
  if (url === 'https://openidconnect.googleapis.com/v1/userinfo') return reply(googleUser);
  if (url === 'https://github.com/login/oauth/access_token') return reply({ access_token: 'gh-token' });
  if (url === 'https://api.github.com/user') return reply({ id: 4242, login: 'dev' });
  if (url === 'https://api.github.com/user/emails') return reply(githubEmails);
  throw new Error(`unexpected fetch ${url}`);
};

before(async () => {
  config.accountsEnabled = true;
  config.siteUrl = SITE;
  config.apiUrl = API;
  config.oauthConsentPerMinute = 1_000;
  app = await buildApp();
});

beforeEach(() => {
  store = new MemoryStore();
  checkoutArgs = [];
  customerArgs = [];
  config.trialScrapes = 100;
  providerCalls = [];
  googleUser = { sub: '1001', email: 'dev@example.com', email_verified: true };
  githubEmails = [
    { email: 'old@example.com', primary: false, verified: true },
    { email: 'dev@example.com', primary: true, verified: true },
  ];
  setStoreForTest(store);
  setStripeForTest(fakeStripe);
  setSecretsForTest(PROVIDER_SECRETS);
  globalThis.fetch = fakeProviders;
});

after(async () => {
  await app.close();
  config.accountsEnabled = false;
  setStoreForTest(undefined);
  setStripeForTest(undefined);
  setSecretsForTest(undefined);
  globalThis.fetch = realFetch;
});

const cookiesOf = (res: { headers: Record<string, unknown> }) => {
  const raw = res.headers['set-cookie'];
  return (Array.isArray(raw) ? raw : raw ? [String(raw)] : []) as string[];
};
const cookieValue = (cookies: string[], name: string) =>
  cookies.find((c) => c.startsWith(`${name}=`))?.split(';')[0].split('=')[1];

/** Walks a provider sign-in and returns the session cookie header and where the browser lands. */
async function signIn(provider: 'google' | 'github', query = '') {
  const start = await app.inject({ url: `/auth/${provider}/start${query}` });
  assert.equal(start.statusCode, 302);
  const authorize = new URL(start.headers.location as string);
  const state = authorize.searchParams.get('state')!;
  const callback = await app.inject({
    url: `/auth/${provider}/callback?code=the-code&state=${state}`,
    headers: { cookie: `rtf_login=${cookieValue(cookiesOf(start), 'rtf_login')}` },
  });
  const session = cookieValue(cookiesOf(callback), 'rtf_session');
  return { authorize, callback, cookies: cookiesOf(callback), cookie: `rtf_session=${session}`, location: callback.headers.location as string };
}

async function existingAccount(customerId = 'cus_old') {
  const key = generateKey();
  await store.createAccount({
    customerId,
    email: 'dev@example.com',
    keyHash: key.keyHash,
    keyPrefix: key.keyPrefix,
    status: 'active',
    createdAt: new Date().toISOString(),
  });
  return key.apiKey;
}

const me = async (cookie?: string) =>
  (await app.inject({ url: '/v1/auth/me', headers: cookie ? { cookie } : {} })).json().data;

describe('sign-in', () => {
  it('offers only the providers that are set up', async () => {
    assert.deepEqual((await me()).providers, ['google', 'github']);
    setSecretsForTest({ githubClientId: 'gh-id', githubClientSecret: 'gh-secret' });
    assert.deepEqual((await me()).providers, ['github']);
    setSecretsForTest({});
    assert.deepEqual((await me()).providers, []);
    const res = await app.inject({ url: '/auth/google/start' });
    assert.equal(res.headers.location, `${SITE}/account?error=provider_unavailable`);
  });

  it('signs in with Google and sets a session cookie for the whole site', async () => {
    const { authorize, callback, cookies, cookie, location } = await signIn('google');
    assert.equal(authorize.origin + authorize.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    assert.equal(authorize.searchParams.get('client_id'), 'g-id');
    assert.equal(authorize.searchParams.get('redirect_uri'), `${API}/auth/google/callback`);
    assert.equal(callback.statusCode, 302);
    assert.equal(location, `${SITE}/account`);
    const session = cookies.find((c) => c.startsWith('rtf_session='))!;
    for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Domain=realtimefetch.com', 'Path=/']) {
      assert.ok(session.includes(attribute), attribute);
    }
    assert.deepEqual(await me(cookie), {
      providers: ['google', 'github'],
      signedIn: true,
      email: 'dev@example.com',
      provider: 'google',
      hasAccount: false,
    });
    // Neither the session nor the provider tokens are stored in the clear.
    assert.ok(!JSON.stringify([...store.oauth]).includes(cookie.split('=')[1]));
  });

  it('signs in with GitHub using the primary verified email', async () => {
    const { authorize, cookie } = await signIn('github');
    assert.equal(authorize.origin + authorize.pathname, 'https://github.com/login/oauth/authorize');
    assert.equal((await me(cookie)).email, 'dev@example.com');
    assert.equal((await me(cookie)).provider, 'github');
  });

  it('refuses an unverified email', async () => {
    googleUser = { sub: '1001', email: 'dev@example.com', email_verified: false };
    const { location, cookies } = await signIn('google');
    assert.equal(location, `${SITE}/account?error=sign_in_failed`);
    assert.equal(cookieValue(cookies, 'rtf_session'), undefined);
  });

  it('refuses a callback from a different browser, and a replayed one', async () => {
    const start = await app.inject({ url: '/auth/google/start' });
    const state = new URL(start.headers.location as string).searchParams.get('state')!;
    const url = `/auth/google/callback?code=the-code&state=${state}`;
    const otherBrowser = await app.inject({ url });
    assert.equal(otherBrowser.headers.location, `${SITE}/account?error=sign_in_expired`);
    // The attempt above consumed the state, so the rightful browser cannot reuse it either.
    const replay = await app.inject({ url, headers: { cookie: `rtf_login=${state}` } });
    assert.equal(replay.headers.location, `${SITE}/account?error=sign_in_expired`);
    assert.equal(providerCalls.length, 0);
  });

  it('signs out', async () => {
    const { cookie } = await signIn('google');
    const res = await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: { cookie } });
    assert.match(cookiesOf(res)[0], /^rtf_session=; .*Max-Age=0/);
    assert.equal((await me(cookie)).signedIn, false);
  });
});

describe('signup', () => {
  it('requires signing in once a provider is set up', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/billing/checkout', payload: {} });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error.code, 'SIGN_IN_REQUIRED');
    setSecretsForTest({ stripeSecretKey: 'sk_test', stripePriceId: 'price_1' });
    const open = await app.inject({ method: 'POST', url: '/v1/billing/checkout', payload: {} });
    assert.equal(open.statusCode, 200);
  });

  it('goes from sign-in to checkout to an account that belongs to that sign-in', async () => {
    const { location, cookie } = await signIn('google', '?next=checkout');
    assert.equal(location, 'https://checkout.stripe.test/pay/cs_test_abc');
    assert.equal(checkoutArgs[0].customer_email, 'dev@example.com');
    assert.equal(checkoutArgs[0].client_reference_id, 'google:1001');

    const before = await app.inject({ url: '/v1/account', headers: { cookie } });
    assert.equal(before.statusCode, 404);
    assert.equal(before.json().error.code, 'NO_ACCOUNT');

    const issued = await app.inject({ url: '/v1/billing/session?session_id=cs_test_1234567890' });
    assert.match(issued.json().data.apiKey, /^rt_live_/);

    const account = await app.inject({ url: '/v1/account', headers: { cookie } });
    assert.equal(account.statusCode, 200);
    assert.equal(account.json().data.email, 'dev@example.com');
    assert.equal((await me(cookie)).hasAccount, true);

    // Signing in again with an account goes to the account page, not to a second checkout.
    const again = await signIn('google', '?next=checkout');
    assert.equal(again.location, `${SITE}/account`);
    assert.equal(checkoutArgs.length, 1);
  });

  it('links an existing customer by their API key', async () => {
    const apiKey = await existingAccount();
    const { cookie } = await signIn('github');
    const link = (key: string, origin = SITE) =>
      app.inject({ method: 'POST', url: '/v1/account/link-key', headers: { cookie, origin }, payload: { apiKey: key } });
    assert.equal((await link('rt_live_wrong')).statusCode, 400);
    assert.equal((await link(apiKey, 'https://evil.example')).statusCode, 401);
    assert.equal((await link(apiKey)).statusCode, 200);
    assert.equal((await me(cookie)).hasAccount, true);
    assert.equal((await link(apiKey)).json().error.code, 'ALREADY_LINKED');
  });
});

describe('free trial', () => {
  const start = (cookie: string, origin = SITE) =>
    app.inject({ method: 'POST', url: '/v1/billing/trial', headers: { cookie, origin }, payload: {} });

  it('gives a signed-in person an account and a key, with no card', async () => {
    const { cookie } = await signIn('google');
    assert.equal((await start('rtf_session=nope')).statusCode, 401);
    assert.equal((await start(cookie, 'https://evil.example')).statusCode, 401);

    const res = await start(cookie);
    assert.equal(res.statusCode, 200);
    assert.match(res.json().data.apiKey, /^rt_live_/);
    assert.equal(res.json().data.freeScrapes, 100);
    assert.deepEqual(customerArgs, [
      { email: 'dev@example.com', metadata: { identity: 'google:1001' }, idempotencyKey: 'trial-google:1001' },
    ]);
    assert.equal(checkoutArgs.length, 0);

    const account = (await app.inject({ url: '/v1/account', headers: { cookie } })).json().data;
    assert.equal(account.status, 'trial');
    assert.deepEqual(account.freeScrapes, { granted: 100, used: 0 });

    // Asking again changes nothing and never shows the key a second time.
    const again = await start(cookie);
    assert.equal(again.statusCode, 200);
    assert.equal(again.json().data.apiKey, undefined);
    assert.equal(customerArgs.length, 1);
    assert.equal(store.accounts.size, 1);
  });

  it('adds a card to the trial account when asked', async () => {
    const { cookie } = await signIn('google');
    await start(cookie);
    const checkout = await app.inject({ method: 'POST', url: '/v1/billing/checkout', headers: { cookie }, payload: {} });
    assert.equal(checkout.json().data.url, 'https://checkout.stripe.test/pay/cs_test_abc');
    assert.equal(checkoutArgs[0].customer, 'cus_trial');
    await app.inject({ url: '/v1/billing/session?session_id=cs_test_1234567890' });
    assert.equal((await store.getAccount('cus_trial'))?.status, 'active');
  });

  it('lets an existing customer swap the trial for the account they pay for', async () => {
    const apiKey = await existingAccount();
    const { cookie } = await signIn('google');
    await start(cookie);
    const link = await app.inject({ method: 'POST', url: '/v1/account/link-key', headers: { cookie, origin: SITE }, payload: { apiKey } });
    assert.equal(link.statusCode, 200);
    const account = (await app.inject({ url: '/v1/account', headers: { cookie } })).json().data;
    assert.equal(account.status, 'active');
    assert.equal(account.freeScrapes, undefined);
  });

  it('says so when the trial is turned off', async () => {
    config.trialScrapes = 0;
    const { cookie } = await signIn('google');
    assert.equal((await start(cookie)).json().error.code, 'BILLING_UNAVAILABLE');
    assert.equal(store.accounts.size, 0);
  });
});

describe('session', () => {
  it('opens the account pages but never scrapes', async () => {
    const apiKey = await existingAccount();
    const { cookie } = await signIn('google');
    await app.inject({ method: 'POST', url: '/v1/account/link-key', headers: { cookie, origin: SITE }, payload: { apiKey } });

    const rotate = (origin?: string) =>
      app.inject({ method: 'POST', url: '/v1/account/rotate-key', headers: { cookie, ...(origin ? { origin } : {}) }, payload: {} });
    assert.equal((await rotate()).statusCode, 401);
    assert.equal((await rotate('https://evil.example')).statusCode, 401);
    const rotated = await rotate(SITE);
    assert.equal(rotated.statusCode, 200);
    assert.match(rotated.json().data.apiKey, /^rt_live_/);

    for (const url of ['/v1/scrape', '/mcp']) {
      const res = await app.inject({ method: 'POST', url, headers: { cookie, origin: SITE }, payload: { url: 'https://example.com' } });
      assert.equal(res.statusCode, 401, url);
    }
  });

  it('lets the site, and only the site, make credentialed calls', async () => {
    const own = await app.inject({ url: '/v1/auth/me', headers: { origin: SITE } });
    assert.equal(own.headers['access-control-allow-origin'], SITE);
    assert.equal(own.headers['access-control-allow-credentials'], 'true');
    const other = await app.inject({ url: '/v1/auth/me', headers: { origin: 'https://evil.example' } });
    assert.equal(other.headers['access-control-allow-origin'], undefined);
    const discovery = await app.inject({ url: '/.well-known/oauth-authorization-server', headers: { origin: 'https://evil.example' } });
    assert.equal(discovery.headers['access-control-allow-origin'], '*');
    assert.equal(discovery.headers['access-control-allow-credentials'], undefined);
  });
});

describe('connecting an app while signed in', () => {
  const REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';
  async function authorizeQuery() {
    const reg = await app.inject({
      method: 'POST',
      url: '/oauth/register',
      payload: { client_name: 'ChatGPT', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' },
    });
    return new URLSearchParams({
      response_type: 'code',
      client_id: reg.json().client_id,
      redirect_uri: REDIRECT,
      code_challenge: 'a'.repeat(43),
      code_challenge_method: 'S256',
      state: 'xyz',
    });
  }
  const submit = (query: URLSearchParams, headers: Record<string, string>) =>
    app.inject({
      method: 'POST',
      url: '/oauth/authorize',
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
      payload: new URLSearchParams({ ...Object.fromEntries(query), decision: 'allow' }).toString(),
    });

  it('offers the sign-in buttons and brings the person back to the same request', async () => {
    const query = await authorizeQuery();
    const page = await app.inject({ url: `/oauth/authorize?${query}` });
    assert.match(page.body, /Continue with Google/);
    assert.match(page.body, /Continue with GitHub/);
    assert.match(page.body, /or use your API key/);
    const href = /class="sso" href="([^"]+google[^"]+)"/.exec(page.body)![1].replaceAll('&amp;', '&');
    const { location } = await signIn('google', new URL(href).search);
    const back = new URL(location);
    assert.equal(back.origin + back.pathname, `${API}/oauth/authorize`);
    assert.equal(back.searchParams.get('client_id'), query.get('client_id'));
    assert.equal(back.searchParams.get('state'), 'xyz');
  });

  it('approves with one click, from its own page only', async () => {
    const apiKey = await existingAccount();
    const { cookie } = await signIn('google');
    await app.inject({ method: 'POST', url: '/v1/account/link-key', headers: { cookie, origin: SITE }, payload: { apiKey } });
    const query = await authorizeQuery();

    const page = await app.inject({ url: `/oauth/authorize?${query}`, headers: { cookie } });
    assert.match(page.body, /Signed in as dev@example\.com/);
    assert.doesNotMatch(page.body, /name="api_key"/);

    assert.equal((await submit(query, { cookie })).statusCode, 401);
    assert.equal((await submit(query, { cookie, origin: 'https://evil.example' })).statusCode, 401);
    const allowed = await submit(query, { cookie, origin: API });
    assert.equal(allowed.statusCode, 302);
    assert.ok(new URL(allowed.headers.location as string).searchParams.get('code'));
  });

  it('starts the free trial for a signed-in person who has no account yet', async () => {
    const { cookie } = await signIn('google');
    const query = await authorizeQuery();
    const page = await app.inject({ url: `/oauth/authorize?${query}`, headers: { cookie } });
    assert.match(page.body, /Signed in as dev@example\.com/);
    assert.equal((await store.getAccount('cus_trial'))?.status, 'trial');
    assert.equal((await submit(query, { cookie, origin: API })).statusCode, 302);
  });

  it('tells a signed-in person without an account to finish signing up when the trial is off', async () => {
    config.trialScrapes = 0;
    const { cookie } = await signIn('google');
    const query = await authorizeQuery();
    const page = await app.inject({ url: `/oauth/authorize?${query}`, headers: { cookie } });
    assert.match(page.body, /no Realtime Fetch account yet/);
    assert.equal((await submit(query, { cookie, origin: API })).statusCode, 401);
  });
});

describe('where a signup came from', () => {
  const TAGS = '?next=account&utm_source=YouTube&utm_medium=social&utm_campaign=daily&utm_content=2026-12-10-1&ref=www.youtube.com';
  const trial = (cookie: string) =>
    app.inject({ method: 'POST', url: '/v1/billing/trial', headers: { cookie, origin: SITE }, payload: {} });
  const identity = async (id = 'google:1001') => (await store.getOAuth('IDENT', id)) as Record<string, unknown>;

  it('keeps the link a person arrived by on their sign-in and on the account it opens', async () => {
    const { cookie } = await signIn('google', TAGS);
    const expected = {
      entry: 'site',
      source: 'youtube',
      medium: 'social',
      campaign: 'daily',
      content: '2026-12-10-1',
      referrer: 'www.youtube.com',
    };
    assert.deepEqual((await identity()).source, expected);
    await trial(cookie);
    assert.deepEqual((await store.getAccount('cus_trial'))?.source, expected);
  });

  it('keeps the first one: a later sign-in by another link changes nothing', async () => {
    await signIn('google', TAGS);
    await signIn('google', '?utm_source=reddit');
    assert.equal(((await identity()).source as { source: string }).source, 'youtube');
  });

  it('drops anything that is not a short plain token', async () => {
    const long = 'a'.repeat(65);
    await signIn('google', `?utm_source=${encodeURIComponent('<script>')}&utm_campaign=${long}&utm_content=ok&utm_medium=a&utm_medium=b`);
    assert.deepEqual((await identity()).source, { entry: 'site', content: 'ok' });
  });

  it('records a sign-in with no link as coming from the site', async () => {
    const { cookie } = await signIn('github');
    await trial(cookie);
    assert.deepEqual((await store.getAccount('cus_trial'))?.source, { entry: 'site' });
  });

  it('records a sign-in begun while connecting an AI tool as coming from the tool', async () => {
    await signIn('google', '?next=oauth&q=x&utm_source=youtube');
    assert.deepEqual((await identity()).source, { entry: 'tool' });
  });

  it('carries it through checkout for a person who pays without a trial', async () => {
    await signIn('google', '?next=checkout&utm_source=linkedin&utm_campaign=daily');
    await app.inject({ url: '/v1/billing/session?session_id=cs_test_1234567890' });
    assert.deepEqual((await store.getAccount('cus_new'))?.source, { entry: 'site', source: 'linkedin', campaign: 'daily' });
  });
});
