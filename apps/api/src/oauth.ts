// OAuth 2.1 for MCP clients that cannot send an API key header (ChatGPT, Claude connectors).
// The API is both the protected resource and its own authorization server. A customer "signs in"
// by presenting their API key on the consent page; the client then holds tokens, never the key.
//
// Implements what the MCP authorization spec asks of a server: protected-resource metadata
// (RFC 9728), authorization-server metadata (RFC 8414), dynamic client registration (RFC 7591),
// the authorization-code grant with PKCE S256, rotating refresh tokens, and revocation (RFC 7009).
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { hashKey } from './accounts.js';
import { startTrial } from './billing.js';
import { config } from './config.js';
import { accountOf, configuredProviders, fromOwnPage, identityFor, loginUrl, type Identity, type Provider } from './login.js';
import { getStore, type Account, type OAuthRecord } from './store.js';

const ACCESS_PREFIX = 'rt_oat_';
const REFRESH_PREFIX = 'rt_ort_';
const CODE_TTL_SECONDS = 5 * 60;
const ACCESS_TTL_SECONDS = 60 * 60;
/** Renewed every time the token is used, so an app in regular use stays connected. */
const REFRESH_TTL_SECONDS = 90 * 24 * 60 * 60;
const SCOPE = 'scrape';
/** Schemes that would run code or read local files if a browser were redirected to them. */
const FORBIDDEN_SCHEMES = new Set(['javascript:', 'data:', 'file:', 'vbscript:', 'about:', 'blob:']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

interface Client {
  clientId: string;
  /** SHA-256 of the client secret; absent for public clients. */
  secretHash?: string;
  name: string;
  redirectUris: string[];
  authMethod: 'none' | 'client_secret_post' | 'client_secret_basic';
}

interface Grant {
  clientId: string;
  customerId: string;
  /** The account's key hash when access was granted: rotating the key disconnects every app. */
  keyHash: string;
}

const now = () => Math.floor(Date.now() / 1000);
const random = (bytes: number) => randomBytes(bytes).toString('base64url');
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const str = (value: unknown) => (typeof value === 'string' ? value : '');

export const mcpResourceUrl = () => `${config.apiUrl}/mcp`;
export const resourceMetadataUrl = () => `${config.apiUrl}/.well-known/oauth-protected-resource/mcp`;
export const isOAuthAccessToken = (credential: string) => credential.startsWith(ACCESS_PREFIX);

const METADATA_PATHS = [
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
  '/.well-known/oauth-authorization-server',
  '/.well-known/openid-configuration',
];
const ENDPOINT_PATHS = ['/oauth/register', '/oauth/authorize', '/oauth/token', '/oauth/revoke'];
/** Reachable without credentials. */
export const OAUTH_PUBLIC_PATHS = new Set([...METADATA_PATHS, ...ENDPOINT_PATHS]);
/** Read by browser-based clients from their own origin, so these answer any origin. */
export const OAUTH_CORS_PATHS = new Set([...METADATA_PATHS, '/oauth/register', '/oauth/token', '/oauth/revoke']);

/** The account an access token was issued for, if the token is still good. */
export async function accountForAccessToken(token: string): Promise<Account | undefined> {
  const grant = (await getStore().getOAuth('ACCESS', sha256(token))) as Grant | undefined;
  if (!grant) return undefined;
  const account = await getStore().getAccount(grant.customerId);
  return account && account.keyHash === grant.keyHash ? account : undefined;
}

function isLoopback(url: URL): boolean {
  return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
}

/** https anywhere, http on loopback only, or an app's own scheme. Never a fragment. */
export function isAllowedRedirectUri(value: string): boolean {
  if (value.length > 2000) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash || FORBIDDEN_SCHEMES.has(url.protocol)) return false;
  if (url.protocol === 'http:') return isLoopback(url);
  return true;
}

/** Exact match, except that native apps listening on loopback may use any port (RFC 8252). */
function redirectMatches(registered: string, presented: string): boolean {
  if (registered === presented) return true;
  try {
    const a = new URL(registered);
    const b = new URL(presented);
    if (!isLoopback(a) || !isLoopback(b)) return false;
    return a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search;
  } catch {
    return false;
  }
}

async function getClient(clientId: string): Promise<Client | undefined> {
  if (!/^rtc_[A-Za-z0-9_-]{10,64}$/.test(clientId)) return undefined;
  return (await getStore().getOAuth('CLIENT', clientId)) as Client | undefined;
}

const oauthError = (reply: FastifyReply, status: number, error: string, description: string) =>
  reply.code(status).header('cache-control', 'no-store').send({ error, error_description: description });

async function issueTokens(reply: FastifyReply, grant: Grant) {
  const accessToken = ACCESS_PREFIX + random(32);
  const refreshToken = REFRESH_PREFIX + random(32);
  const record = grant as unknown as OAuthRecord;
  await Promise.all([
    getStore().putOAuth('ACCESS', sha256(accessToken), record, now() + ACCESS_TTL_SECONDS),
    getStore().putOAuth('REFRESH', sha256(refreshToken), record, now() + REFRESH_TTL_SECONDS),
  ]);
  return reply.header('cache-control', 'no-store').send({
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: ACCESS_TTL_SECONDS,
    refresh_token: refreshToken,
    scope: SCOPE,
  });
}

/** Client credentials from the form body or from HTTP Basic, whichever the client used. */
function clientCredentials(req: FastifyRequest, body: Record<string, unknown>) {
  const header = req.headers.authorization;
  if (header?.toLowerCase().startsWith('basic ')) {
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    const colon = decoded.indexOf(':');
    if (colon > 0) {
      return {
        clientId: decodeURIComponent(decoded.slice(0, colon)),
        clientSecret: decodeURIComponent(decoded.slice(colon + 1)),
      };
    }
  }
  return { clientId: str(body.client_id), clientSecret: str(body.client_secret) };
}

/** The registered client, once it has proved it is that client (public clients have nothing to prove). */
async function authenticateClient(req: FastifyRequest, body: Record<string, unknown>): Promise<Client | undefined> {
  const { clientId, clientSecret } = clientCredentials(req, body);
  const client = await getClient(clientId);
  if (!client) return undefined;
  if (!client.secretHash) return client;
  const given = Buffer.from(sha256(clientSecret));
  return timingSafeEqual(given, Buffer.from(client.secretHash)) ? client : undefined;
}

/** What the customer is asked to approve, carried through the consent form. */
interface AuthorizeParams {
  client_id: string;
  redirect_uri: string;
  response_type: string;
  code_challenge: string;
  code_challenge_method: string;
  state: string;
  scope: string;
  resource: string;
}
const AUTHORIZE_FIELDS: Array<keyof AuthorizeParams> = [
  'client_id',
  'redirect_uri',
  'response_type',
  'code_challenge',
  'code_challenge_method',
  'state',
  'scope',
  'resource',
];

function readAuthorizeParams(source: unknown): AuthorizeParams {
  const input = (source ?? {}) as Record<string, unknown>;
  return Object.fromEntries(AUTHORIZE_FIELDS.map((f) => [f, str(input[f]).slice(0, 2100)])) as unknown as AuthorizeParams;
}

function redirectBack(reply: FastifyReply, params: AuthorizeParams, extra: Record<string, string>) {
  const url = new URL(params.redirect_uri);
  for (const [k, v] of Object.entries(extra)) url.searchParams.set(k, v);
  if (params.state) url.searchParams.set('state', params.state);
  url.searchParams.set('iss', config.apiUrl);
  return reply.code(302).header('cache-control', 'no-store').header('location', url.href).send();
}

const esc = (value: string) =>
  value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

const PAGE_CSS = `
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#f4f3ee;color:#0b0d12;font:16px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{width:100%;max-width:440px;background:#fbfaf7;border:1px solid rgba(11,13,18,.14);border-radius:12px;padding:32px}
.brand{font-weight:600;letter-spacing:-.01em;margin:0 0 24px;display:flex;align-items:center;gap:10px}
.mark{width:26px;height:26px;border-radius:6px;background:#1b3bff;display:inline-block}
h1{font-size:1.5rem;line-height:1.15;letter-spacing:-.03em;font-weight:500;margin:0 0 10px}
p{margin:0 0 14px;color:#3a3f4b}.where{font:500 .8rem/1.5 ui-monospace,Menlo,monospace;background:#e4e8ff;color:#1029c9;border-radius:6px;padding:8px 10px;word-break:break-all}
label{display:block;font:500 .72rem/1 ui-monospace,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase;color:#737886;margin:20px 0 8px}
input{width:100%;min-height:48px;padding:0 12px;border:1px solid rgba(11,13,18,.22);border-radius:8px;font:400 .95rem ui-monospace,Menlo,monospace;background:#fff}
input:focus{outline:2px solid #1b3bff;outline-offset:1px}
.row{display:flex;gap:10px;margin-top:20px}button{flex:1;min-height:46px;border-radius:9px;font:500 .98rem ui-sans-serif,system-ui,sans-serif;cursor:pointer;border:1px solid rgba(11,13,18,.22);background:transparent;color:#0b0d12}
button.go{background:#0b0d12;color:#fff;border-color:#0b0d12}button.go:hover{background:#1b3bff;border-color:#1b3bff}
.err{background:#fde8e5;color:#c0261c;border-radius:8px;padding:10px 12px;font-size:.92rem}
.small{font-size:.86rem;color:#737886;margin:20px 0 0}.sso{display:flex;align-items:center;justify-content:center;min-height:46px;margin-top:10px;border-radius:9px;border:1px solid rgba(11,13,18,.22);background:#fff;color:#0b0d12;text-decoration:none;font-weight:500}.sso:hover{border-color:#0b0d12}.or{display:flex;align-items:center;gap:12px;margin:22px 0 0;color:#737886;font:500 .7rem/1 ui-monospace,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase}.or::before,.or::after{content:"";flex:1;border-top:1px solid rgba(11,13,18,.14)}.who{background:#e2f6e9;color:#0f7a3d;border-radius:8px;padding:10px 12px;font-size:.92rem}a{color:#1b3bff}ul{margin:0 0 14px;padding-left:1.1rem;color:#3a3f4b}
`;

function page(reply: FastifyReply, status: number, title: string, body: string) {
  return reply
    .code(status)
    .header('content-type', 'text/html; charset=utf-8')
    .header('cache-control', 'no-store')
    .header('referrer-policy', 'same-origin')
    .header('x-frame-options', 'DENY')
    // No form-action directive: browsers apply it to the redirect back to the app as well.
    .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
    .send(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} — Realtime Fetch</title><style>${PAGE_CSS}</style></head><body><main><p class="brand"><span class="mark" aria-hidden="true"></span>Realtime Fetch</p>${body}</main></body></html>`,
    );
}

const errorPage = (reply: FastifyReply, message: string) =>
  page(
    reply,
    400,
    'Cannot connect',
    `<h1>This connection request is not valid</h1><p>${esc(message)}</p><p class="small">Go back to the app and try connecting again. If it keeps happening, email <a href="mailto:support@realtimefetch.com">support@realtimefetch.com</a>.</p>`,
  );

/** Who is looking at the consent page, and how they could sign in. */
interface Viewer {
  identity?: Identity;
  account?: Account;
  providers: Provider[];
}

async function viewerOf(req: FastifyRequest): Promise<Viewer> {
  const [identity, providers] = await Promise.all([identityFor(req), configuredProviders()]);
  let account = await accountOf(identity);
  // Someone connecting an app as their first step: signing in is all it takes to start on the free allowance.
  if (identity && !account) account = (await startTrial(identity).catch(() => undefined))?.account;
  return { identity, account, providers };
}

const PROVIDER_NAMES: Record<Provider, string> = { google: 'Google', github: 'GitHub' };

function consentPage(reply: FastifyReply, client: Client, params: AuthorizeParams, viewer: Viewer, error?: string) {
  const target = new URL(params.redirect_uri);
  const where = target.protocol === 'https:' || target.protocol === 'http:' ? target.host : `${target.protocol}//`;
  const hidden = AUTHORIZE_FIELDS.map((f) => `<input type="hidden" name="${f}" value="${esc(params[f])}">`).join('');
  const query = new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString();
  const buttons = (allowLabel: string) =>
    `<div class="row"><button type="submit" name="decision" value="deny" formnovalidate>Cancel</button><button class="go" type="submit" name="decision" value="allow">${allowLabel}</button></div>`;
  const keyForm = `<form method="post" action="/oauth/authorize" autocomplete="off">${hidden}
<label for="api_key">Your API key</label>
<input id="api_key" name="api_key" type="password" placeholder="rt_live_..." required spellcheck="false" autocapitalize="off">
${buttons('Allow')}</form>`;

  let signIn: string;
  if (viewer.account) {
    // Signed in, with an account: one click.
    signIn = `<p class="who">Signed in as ${esc(viewer.identity!.email)}</p>
<form method="post" action="/oauth/authorize">${hidden}${buttons('Allow')}</form>`;
  } else {
    const sso = viewer.providers
      .map((p) => `<a class="sso" href="${esc(loginUrl(p, 'oauth', query))}">Continue with ${PROVIDER_NAMES[p]}</a>`)
      .join('');
    const noAccount = viewer.identity
      ? `<p class="err">You are signed in as ${esc(viewer.identity.email)}, but that sign-in has no Realtime Fetch account yet. <a href="${esc(config.siteUrl)}/account" target="_blank" rel="noopener">Finish signing up</a>, then come back and reload this page.</p>`
      : sso;
    signIn = `${noAccount}${noAccount ? '<p class="or">or use your API key</p>' : ''}${keyForm}`;
  }

  return page(
    reply,
    error ? 401 : 200,
    'Connect an app',
    `<h1>Connect ${esc(client.name)} to Realtime Fetch</h1>
<p>This app is asking to read web pages through your account. Each page it reads counts as one scrape. It will not see your API key or your billing details.</p>
<p class="where">After you allow it, you return to ${esc(where)}</p>
${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
${signIn}
<p class="small">No account yet? Signing in creates one, with ${config.trialScrapes} free scrapes and no card. To disconnect every app later, rotate your key on the <a href="${esc(config.siteUrl)}/account" target="_blank" rel="noopener">account page</a>.</p>`,
  );
}

/**
 * Checks an authorization request. A bad client or redirect URI is shown to the person as an error
 * (redirecting would send them to an address nobody vouched for); anything else goes back to the app.
 */
async function checkAuthorize(reply: FastifyReply, params: AuthorizeParams): Promise<Client | undefined> {
  const client = await getClient(params.client_id);
  if (!client) {
    await errorPage(reply, 'The app did not identify itself with a client this service knows.');
    return undefined;
  }
  if (!params.redirect_uri || !client.redirectUris.some((uri) => redirectMatches(uri, params.redirect_uri))) {
    await errorPage(reply, 'The address the app asked to return to is not one it registered.');
    return undefined;
  }
  if (params.response_type !== 'code') {
    await redirectBack(reply, params, { error: 'unsupported_response_type', error_description: 'Only the code response type is supported' });
    return undefined;
  }
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(params.code_challenge) || params.code_challenge_method !== 'S256') {
    await redirectBack(reply, params, { error: 'invalid_request', error_description: 'PKCE with code_challenge_method S256 is required' });
    return undefined;
  }
  return client;
}

/** Unauthenticated routes can be scripted, so each gets a per-address limit. */
const limit = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } });

export function registerOAuthRoutes(app: FastifyInstance): void {
  const protectedResource = () => ({
    resource: mcpResourceUrl(),
    authorization_servers: [config.apiUrl],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'Realtime Fetch',
    resource_documentation: `${config.siteUrl}/docs`,
  });
  const authorizationServer = () => ({
    issuer: config.apiUrl,
    authorization_endpoint: `${config.apiUrl}/oauth/authorize`,
    token_endpoint: `${config.apiUrl}/oauth/token`,
    registration_endpoint: `${config.apiUrl}/oauth/register`,
    revocation_endpoint: `${config.apiUrl}/oauth/revoke`,
    scopes_supported: [SCOPE],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    revocation_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${config.siteUrl}/docs`,
  });
  const cached = (reply: FastifyReply) => reply.header('cache-control', 'public, max-age=3600');
  app.get('/.well-known/oauth-protected-resource', async (_req, reply) => cached(reply).send(protectedResource()));
  app.get('/.well-known/oauth-protected-resource/mcp', async (_req, reply) => cached(reply).send(protectedResource()));
  app.get('/.well-known/oauth-authorization-server', async (_req, reply) => cached(reply).send(authorizationServer()));
  app.get('/.well-known/openid-configuration', async (_req, reply) => cached(reply).send(authorizationServer()));

  // Dynamic client registration: an app introduces itself and says where it may be sent back to.
  app.post('/oauth/register', limit(20), async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const redirectUris = body.redirect_uris;
    if (
      !Array.isArray(redirectUris) ||
      redirectUris.length === 0 ||
      redirectUris.length > 10 ||
      !redirectUris.every((uri) => typeof uri === 'string' && isAllowedRedirectUri(uri))
    ) {
      return oauthError(
        reply,
        400,
        'invalid_redirect_uri',
        'redirect_uris must list 1 to 10 URIs: https, http on localhost, or an app scheme, without a fragment',
      );
    }
    const requested = str(body.token_endpoint_auth_method) || 'client_secret_basic';
    if (requested !== 'none' && requested !== 'client_secret_post' && requested !== 'client_secret_basic') {
      return oauthError(reply, 400, 'invalid_client_metadata', `Unsupported token_endpoint_auth_method ${requested}`);
    }
    const clientSecret = requested === 'none' ? undefined : `rts_${random(32)}`;
    const client: Client = {
      clientId: `rtc_${random(16)}`,
      secretHash: clientSecret && sha256(clientSecret),
      name: (str(body.client_name).replace(/[\u0000-\u001f\u007f]/g, ' ').trim() || 'An app').slice(0, 80),
      redirectUris: redirectUris as string[],
      authMethod: requested,
    };
    await getStore().putOAuth('CLIENT', client.clientId, client as unknown as OAuthRecord);
    return reply
      .code(201)
      .header('cache-control', 'no-store')
      .send({
        client_id: client.clientId,
        client_id_issued_at: now(),
        ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
        client_name: client.name,
        redirect_uris: client.redirectUris,
        token_endpoint_auth_method: client.authMethod,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        scope: SCOPE,
      });
  });

  // The consent page the app opens in the customer's browser.
  app.get('/oauth/authorize', limit(60), async (req, reply) => {
    const params = readAuthorizeParams(req.query);
    const client = await checkAuthorize(reply, params);
    if (!client) return reply;
    return consentPage(reply, client, params, await viewerOf(req));
  });

  // The consent form. The API key is the sign-in: whoever holds it may connect an app to the account.
  app.post('/oauth/authorize', limit(config.oauthConsentPerMinute), async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const params = readAuthorizeParams(body);
    const client = await checkAuthorize(reply, params);
    if (!client) return reply;
    if (body.decision !== 'allow') {
      return redirectBack(reply, params, { error: 'access_denied', error_description: 'The request was cancelled' });
    }
    const apiKey = str(body.api_key).trim();
    const viewer = await viewerOf(req);
    let account: Account | undefined;
    if (apiKey) {
      account = await getStore().getByKeyHash(hashKey(apiKey));
    } else if (fromOwnPage(req, [new URL(config.apiUrl).origin])) {
      // No key typed: the signed-in session approves, but only from this page's own form.
      account = viewer.account;
    }
    if (!account) {
      return consentPage(
        reply,
        client,
        params,
        viewer,
        apiKey ? 'That API key was not recognised. Check for missing characters and try again.' : 'Sign in or enter your API key to continue.',
      );
    }
    const code = random(32);
    await getStore().putOAuth(
      'CODE',
      sha256(code),
      {
        clientId: client.clientId,
        customerId: account.customerId,
        keyHash: account.keyHash,
        redirectUri: params.redirect_uri,
        codeChallenge: params.code_challenge,
      },
      now() + CODE_TTL_SECONDS,
    );
    return redirectBack(reply, params, { code });
  });

  app.post('/oauth/token', limit(120), async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const client = await authenticateClient(req, body);
    if (!client) return oauthError(reply, 401, 'invalid_client', 'Unknown client or wrong client secret');

    if (body.grant_type === 'authorization_code') {
      // Taking the code deletes it, so a second attempt with the same code finds nothing.
      const grant = await getStore().takeOAuth('CODE', sha256(str(body.code)));
      const challenge = createHash('sha256').update(str(body.code_verifier)).digest('base64url');
      if (
        !grant ||
        grant.clientId !== client.clientId ||
        grant.redirectUri !== str(body.redirect_uri) ||
        grant.codeChallenge !== challenge
      ) {
        return oauthError(reply, 400, 'invalid_grant', 'The authorization code is invalid, expired or already used');
      }
      return issueTokens(reply, {
        clientId: client.clientId,
        customerId: str(grant.customerId),
        keyHash: str(grant.keyHash),
      });
    }

    if (body.grant_type === 'refresh_token') {
      // Refresh tokens rotate: the old one is consumed and a new pair is issued.
      const grant = (await getStore().takeOAuth('REFRESH', sha256(str(body.refresh_token)))) as Grant | undefined;
      const account = grant && grant.clientId === client.clientId ? await getStore().getAccount(grant.customerId) : undefined;
      if (!grant || !account || account.keyHash !== grant.keyHash) {
        return oauthError(reply, 400, 'invalid_grant', 'The refresh token is invalid, expired or revoked');
      }
      return issueTokens(reply, { clientId: grant.clientId, customerId: grant.customerId, keyHash: grant.keyHash });
    }

    return oauthError(reply, 400, 'unsupported_grant_type', 'Use authorization_code or refresh_token');
  });

  // Revocation always answers 200, whether or not the token existed (RFC 7009).
  app.post('/oauth/revoke', limit(60), async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const client = await authenticateClient(req, body);
    if (!client) return oauthError(reply, 401, 'invalid_client', 'Unknown client or wrong client secret');
    const id = sha256(str(body.token));
    for (const kind of ['ACCESS', 'REFRESH'] as const) {
      const grant = await getStore().getOAuth(kind, id);
      if (grant?.clientId === client.clientId) await getStore().takeOAuth(kind, id);
    }
    return reply.header('cache-control', 'no-store').send({});
  });
}
