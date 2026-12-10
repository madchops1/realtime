import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import {
  discoverAuthorizationServerMetadata,
  discoverOAuthProtectedResourceMetadata,
  exchangeAuthorization,
  extractResourceMetadataUrl,
  refreshAuthorization,
  registerClient,
  startAuthorization,
} from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FastifyInstance } from 'fastify';
import { generateKey } from '../src/accounts.js';
import { buildApp } from '../src/app.js';
import { config } from '../src/config.js';
import { isAllowedRedirectUri } from '../src/oauth.js';
import { generateKeyPairSync } from 'node:crypto';
import { setSecretsForTest } from '../src/secrets.js';
import { MemoryStore, setStoreForTest } from '../src/store.js';

const CHATGPT_REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';

let app: FastifyInstance;
let api: string;
let store: MemoryStore;
let apiKey: string;

before(async () => {
  config.accountsEnabled = true;
  config.siteUrl = 'https://realtimefetch.com';
  config.oauthConsentPerMinute = 1_000;
  app = await buildApp();
  await app.listen({ host: '127.0.0.1', port: 0 });
  api = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  config.apiUrl = api;
});

beforeEach(async () => {
  store = new MemoryStore();
  setStoreForTest(store);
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
});

const form = (fields: Record<string, string>) => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(fields).toString(),
  redirect: 'manual' as const,
});

/** Runs discovery, registration and the consent form the way an MCP client and a person would. */
async function connect(clientMetadata: Record<string, unknown> = {}) {
  const unauthorized = await fetch(`${api}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(unauthorized.status, 401);
  const resourceMetadataUrl = extractResourceMetadataUrl(unauthorized);
  assert.equal(resourceMetadataUrl?.href, `${api}/.well-known/oauth-protected-resource/mcp`);

  const resource = await discoverOAuthProtectedResourceMetadata(`${api}/mcp`, { resourceMetadataUrl });
  assert.equal(resource.resource, `${api}/mcp`);
  const issuer = resource.authorization_servers![0];
  const metadata = (await discoverAuthorizationServerMetadata(issuer))!;
  assert.equal(metadata.issuer, api);

  const clientInformation = await registerClient(issuer, {
    metadata,
    clientMetadata: {
      client_name: 'ChatGPT',
      redirect_uris: [CHATGPT_REDIRECT],
      token_endpoint_auth_method: 'none',
      ...clientMetadata,
    },
  });
  const { authorizationUrl, codeVerifier } = await startAuthorization(issuer, {
    metadata,
    clientInformation,
    redirectUrl: CHATGPT_REDIRECT,
    state: 'state-123',
    resource: new URL(`${api}/mcp`),
  });
  return { issuer, metadata, clientInformation, authorizationUrl, codeVerifier };
}

/** Submits the consent form and returns where the browser is sent. */
async function consent(authorizationUrl: URL, fields: Record<string, string>) {
  const res = await fetch(`${api}/oauth/authorize`, form({ ...Object.fromEntries(authorizationUrl.searchParams), ...fields }));
  return { res, location: res.headers.get('location') ? new URL(res.headers.get('location')!) : undefined };
}

async function connectAndAllow(clientMetadata?: Record<string, unknown>) {
  const flow = await connect(clientMetadata);
  const { res, location } = await consent(flow.authorizationUrl, { decision: 'allow', api_key: apiKey });
  assert.equal(res.status, 302);
  const code = location!.searchParams.get('code')!;
  const tokens = await exchangeAuthorization(flow.issuer, {
    metadata: flow.metadata,
    clientInformation: flow.clientInformation,
    authorizationCode: code,
    codeVerifier: flow.codeVerifier,
    redirectUri: CHATGPT_REDIRECT,
  });
  return { ...flow, code, location: location!, tokens };
}

const callMcp = (token: string) =>
  fetch(`${api}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });

describe('oauth', () => {
  it('takes an MCP client from a 401 to a working scrape tool', async () => {
    const flow = await connect();
    const pageRes = await fetch(flow.authorizationUrl);
    assert.equal(pageRes.status, 200);
    const html = await pageRes.text();
    assert.match(html, /Connect ChatGPT to Realtime Fetch/);
    assert.match(html, /you return to chatgpt\.com/);
    assert.match(pageRes.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);

    const { res, location } = await consent(flow.authorizationUrl, { decision: 'allow', api_key: apiKey });
    assert.equal(res.status, 302);
    assert.equal(location!.origin + location!.pathname, CHATGPT_REDIRECT);
    assert.equal(location!.searchParams.get('state'), 'state-123');
    assert.equal(location!.searchParams.get('iss'), api);

    const tokens = await exchangeAuthorization(flow.issuer, {
      metadata: flow.metadata,
      clientInformation: flow.clientInformation,
      authorizationCode: location!.searchParams.get('code')!,
      codeVerifier: flow.codeVerifier,
      redirectUri: CHATGPT_REDIRECT,
    });
    assert.match(tokens.access_token, /^rt_oat_/);
    assert.equal(tokens.token_type, 'Bearer');
    assert.equal(tokens.expires_in, 3600);

    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${api}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${tokens.access_token}` } },
      }),
    );
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name), ['scrape']);
    await client.close();
  });

  it('stores no token or client secret in the clear', async () => {
    const { tokens } = await connectAndAllow({ token_endpoint_auth_method: 'client_secret_post' });
    const stored = JSON.stringify([...store.oauth.entries()]);
    assert.ok(!stored.includes(tokens.access_token));
    assert.ok(!stored.includes(tokens.refresh_token!));
    assert.ok(!stored.includes('rts_'));
    assert.ok(!stored.includes(apiKey));
  });

  it('lets a connected app scrape through MCP and nothing else', async () => {
    const { tokens } = await connectAndAllow();
    assert.equal((await callMcp(tokens.access_token)).status, 200);
    for (const path of ['/v1/scrape', '/v1/billing/portal', '/v1/account/rotate-key']) {
      const res = await fetch(`${api}${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tokens.access_token}`, 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(res.status, 401, path);
    }
  });

  it('lets a connected app report a page it read locally', async () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    setSecretsForTest({ localReadSigningKey: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string });
    const { tokens } = await connectAndAllow();
    const res = await fetch(`${api}/v1/local-read`, {
      method: 'POST',
      headers: { authorization: `Bearer ${tokens.access_token}`, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).data.counted, true);
    setSecretsForTest(undefined);
  });

  it('refuses a wrong API key and a cancelled request', async () => {
    const flow = await connect();
    const wrong = await consent(flow.authorizationUrl, { decision: 'allow', api_key: 'rt_live_nope' });
    assert.equal(wrong.res.status, 401);
    assert.match(await wrong.res.text(), /not recognised/);

    const denied = await consent(flow.authorizationUrl, { decision: 'deny' });
    assert.equal(denied.res.status, 302);
    assert.equal(denied.location!.searchParams.get('error'), 'access_denied');
    assert.equal(denied.location!.searchParams.get('code'), null);
  });

  it('never redirects to an address the client did not register', async () => {
    const flow = await connect();
    const url = new URL(flow.authorizationUrl);
    url.searchParams.set('redirect_uri', 'https://evil.example/callback');
    const shown = await fetch(url, { redirect: 'manual' });
    assert.equal(shown.status, 400);
    assert.equal(shown.headers.get('location'), null);
    const posted = await consent(url, { decision: 'allow', api_key: apiKey });
    assert.equal(posted.res.status, 400);
    assert.equal(posted.location, undefined);

    url.searchParams.set('client_id', 'rtc_unknownclient0000');
    assert.equal((await fetch(url, { redirect: 'manual' })).status, 400);
  });

  it('requires PKCE and checks the verifier', async () => {
    const flow = await connect();
    const noPkce = new URL(flow.authorizationUrl);
    noPkce.searchParams.delete('code_challenge');
    const res = await fetch(noPkce, { redirect: 'manual' });
    assert.equal(res.status, 302);
    assert.equal(new URL(res.headers.get('location')!).searchParams.get('error'), 'invalid_request');

    const { location } = await consent(flow.authorizationUrl, { decision: 'allow', api_key: apiKey });
    const bad = await fetch(
      `${api}/oauth/token`,
      form({
        grant_type: 'authorization_code',
        client_id: flow.clientInformation.client_id,
        code: location!.searchParams.get('code')!,
        redirect_uri: CHATGPT_REDIRECT,
        code_verifier: 'x'.repeat(50),
      }),
    );
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error, 'invalid_grant');
  });

  it('accepts an authorization code once', async () => {
    const flow = await connectAndAllow();
    const replay = await fetch(
      `${api}/oauth/token`,
      form({
        grant_type: 'authorization_code',
        client_id: flow.clientInformation.client_id,
        code: flow.code,
        redirect_uri: CHATGPT_REDIRECT,
        code_verifier: flow.codeVerifier,
      }),
    );
    assert.equal(replay.status, 400);
    assert.equal((await replay.json()).error, 'invalid_grant');
  });

  it('rotates refresh tokens', async () => {
    const flow = await connectAndAllow();
    const refreshed = await refreshAuthorization(flow.issuer, {
      metadata: flow.metadata,
      clientInformation: flow.clientInformation,
      refreshToken: flow.tokens.refresh_token!,
    });
    assert.notEqual(refreshed.access_token, flow.tokens.access_token);
    assert.equal((await callMcp(refreshed.access_token)).status, 200);
    await assert.rejects(
      refreshAuthorization(flow.issuer, {
        metadata: flow.metadata,
        clientInformation: flow.clientInformation,
        refreshToken: flow.tokens.refresh_token!,
      }),
    );
  });

  it('expires access tokens', async () => {
    const { tokens } = await connectAndAllow();
    for (const [key, entry] of store.oauth) if (key.startsWith('ACCESS#')) entry.expiresAt = 1;
    const res = await callMcp(tokens.access_token);
    assert.equal(res.status, 401);
    assert.match(res.headers.get('www-authenticate') ?? '', /error="invalid_token"/);
  });

  it('disconnects every app when the API key is rotated', async () => {
    const flow = await connectAndAllow();
    const next = generateKey();
    await store.setKey('cus_1', next.keyHash, next.keyPrefix);
    assert.equal((await callMcp(flow.tokens.access_token)).status, 401);
    await assert.rejects(
      refreshAuthorization(flow.issuer, {
        metadata: flow.metadata,
        clientInformation: flow.clientInformation,
        refreshToken: flow.tokens.refresh_token!,
      }),
    );
  });

  it('revokes a token on request', async () => {
    const flow = await connectAndAllow();
    const res = await fetch(
      `${api}/oauth/revoke`,
      form({ token: flow.tokens.access_token, client_id: flow.clientInformation.client_id }),
    );
    assert.equal(res.status, 200);
    assert.equal((await callMcp(flow.tokens.access_token)).status, 401);
  });

  it('makes a confidential client prove itself', async () => {
    // No auth method asked for: the client is issued a secret (the RFC 7591 default).
    const flow = await connect({ token_endpoint_auth_method: undefined });
    assert.match(flow.clientInformation.client_secret ?? '', /^rts_/);
    const { location } = await consent(flow.authorizationUrl, { decision: 'allow', api_key: apiKey });
    const fields = {
      grant_type: 'authorization_code',
      client_id: flow.clientInformation.client_id,
      code: location!.searchParams.get('code')!,
      redirect_uri: CHATGPT_REDIRECT,
      code_verifier: flow.codeVerifier,
    };
    const wrong = await fetch(`${api}/oauth/token`, form({ ...fields, client_secret: 'rts_wrong' }));
    assert.equal(wrong.status, 401);
    assert.equal((await wrong.json()).error, 'invalid_client');
  });

  it('accepts only safe redirect URIs', async () => {
    for (const ok of [CHATGPT_REDIRECT, 'https://claude.ai/api/mcp/auth_callback', 'http://127.0.0.1:33418/callback', 'http://localhost/cb', 'cursor://anysphere.cursor-mcp/oauth/callback']) {
      assert.ok(isAllowedRedirectUri(ok), ok);
    }
    for (const bad of ['http://evil.example/cb', 'javascript:alert(1)', 'data:text/html,x', 'https://a.example/cb#frag', 'not a url', '']) {
      assert.ok(!isAllowedRedirectUri(bad), bad);
    }
    const res = await fetch(`${api}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: ['http://evil.example/cb'] }),
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'invalid_redirect_uri');
  });

  it('lets a native app on loopback use any port', async () => {
    const flow = await connect({ redirect_uris: ['http://127.0.0.1/callback'] });
    const url = new URL(flow.authorizationUrl);
    url.searchParams.set('redirect_uri', 'http://127.0.0.1:51234/callback');
    assert.equal((await fetch(url)).status, 200);
  });

  it('answers discovery from any origin but keeps the API to the site', async () => {
    const headers = { origin: 'https://inspector.example' };
    const open = await fetch(`${api}/.well-known/oauth-authorization-server`, { headers });
    assert.equal(open.headers.get('access-control-allow-origin'), '*');
    const closed = await fetch(`${api}/v1/scrape`, { method: 'POST', headers });
    assert.equal(closed.headers.get('access-control-allow-origin'), null);
  });
});
