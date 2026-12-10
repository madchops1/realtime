// "Continue with Google" and "Continue with GitHub": who a person is, kept in a browser session.
//
// A sign-in proves an identity (provider + the provider's user id, with a verified email). An
// identity is linked to at most one account: when its free trial starts, at checkout, or by presenting
// an existing API key. Sessions authorise the account pages and the app-connection consent page; they
// never authorise scraping, which always takes an API key or an OAuth access token.
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { hashKey } from './accounts.js';
import { config } from './config.js';
import { getSecrets, type Secrets } from './secrets.js';
import { getStore, type Account, type OAuthRecord, type SignupSource } from './store.js';

export type Provider = 'google' | 'github';
const PROVIDERS: Provider[] = ['google', 'github'];

export interface Identity {
  /** `<provider>:<the provider's user id>`. Emails change; this does not. */
  id: string;
  provider: Provider;
  email: string;
  /** Set once the identity owns an account. */
  customerId?: string;
  /** Recorded at the first sign-in and never changed after. */
  source?: SignupSource;
}

const SESSION_COOKIE = 'rtf_session';
const STATE_COOKIE = 'rtf_login';
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const STATE_TTL_SECONDS = 10 * 60;
/** Where a completed sign-in continues. */
type Next = 'account' | 'checkout' | 'oauth';

const now = () => Math.floor(Date.now() / 1000);
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const random = () => randomBytes(32).toString('base64url');

function readCookie(req: FastifyRequest, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

/** The session cookie is shared by the site and the API, so it is scoped to their common domain. */
function cookie(name: string, value: string, maxAge: number, path = '/'): string {
  const host = new URL(config.siteUrl).hostname.replace(/^www\./, '');
  const shared = host !== 'localhost' && !/^[\d.]+$/.test(host) && new URL(config.apiUrl).hostname.endsWith(host);
  return [
    `${name}=${value}`,
    `Path=${path}`,
    `Max-Age=${maxAge}`,
    'HttpOnly',
    'SameSite=Lax',
    config.apiUrl.startsWith('https:') ? 'Secure' : '',
    shared ? `Domain=${host}` : '',
  ]
    .filter(Boolean)
    .join('; ');
}

export function providersFrom(secrets: Secrets): Provider[] {
  return PROVIDERS.filter((p) =>
    p === 'google'
      ? secrets.googleClientId && secrets.googleClientSecret
      : secrets.githubClientId && secrets.githubClientSecret,
  );
}
export const configuredProviders = async () => providersFrom(await getSecrets());

/** The signed-in identity for this request, if its session cookie is still good. */
export async function identityFor(req: FastifyRequest): Promise<Identity | undefined> {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return undefined;
  const session = await getStore().getOAuth('SESSION', sha256(token));
  if (!session) return undefined;
  return (await getStore().getOAuth('IDENT', String(session.identityId))) as Identity | undefined;
}

export async function accountOf(identity: Identity | undefined): Promise<Account | undefined> {
  return identity?.customerId ? getStore().getAccount(identity.customerId) : undefined;
}

/** Gives the identity an account. An identity that already has one keeps it. */
export async function linkIdentity(identityId: string, customerId: string): Promise<void> {
  const identity = (await getStore().getOAuth('IDENT', identityId)) as Identity | undefined;
  if (!identity || identity.customerId) return;
  await getStore().putOAuth('IDENT', identityId, { ...identity, customerId } as unknown as OAuthRecord);
}

/**
 * True when a state-changing request authorised by the session cookie came from one of our own
 * pages. SameSite=Lax already keeps the cookie off cross-site POSTs; this is the second lock.
 */
export function fromOwnPage(req: FastifyRequest, allowed: string[]): boolean {
  const origin = req.headers.origin;
  return typeof origin === 'string' && allowed.includes(origin);
}

export const siteOrigins = () => {
  const site = new URL(config.siteUrl);
  return [site.origin, `${site.protocol}//www.${site.host}`];
};

const SOURCE_TOKEN = /^[A-Za-z0-9._-]{1,64}$/;
const SOURCE_FIELDS = [
  ['utm_source', 'source'],
  ['utm_medium', 'medium'],
  ['utm_campaign', 'campaign'],
  ['utm_content', 'content'],
  ['ref', 'referrer'],
] as const;

/**
 * Reads where a sign-in came from off the query the site added to the sign-in link. The values come
 * from the visitor's browser, so anything that is not a short plain token is dropped.
 */
export function signupSource(query: Record<string, unknown>, entry: SignupSource['entry']): SignupSource {
  const found: SignupSource = { entry };
  for (const [param, field] of SOURCE_FIELDS) {
    const value = query[param];
    if (typeof value === 'string' && SOURCE_TOKEN.test(value)) found[field] = value.toLowerCase();
  }
  return found;
}

/** Where the person behind this identity came from, for the account being opened for them. */
export async function sourceOfIdentity(identityId: string): Promise<SignupSource | undefined> {
  const identity = (await getStore().getOAuth('IDENT', identityId)) as Identity | undefined;
  return identity?.source;
}

/** Link to begin a sign-in; `query` carries an app-connection request through the round trip. */
export function loginUrl(provider: Provider, next: Next, query = ''): string {
  const url = new URL(`${config.apiUrl}/auth/${provider}/start`);
  url.searchParams.set('next', next);
  if (query) url.searchParams.set('q', query);
  return url.href;
}

interface ProviderProfile {
  sub: string;
  email: string;
}

async function json(res: Response): Promise<Record<string, unknown>> {
  if (!res.ok) throw new Error(`provider answered HTTP ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

const callbackUrl = (provider: Provider) => `${config.apiUrl}/auth/${provider}/callback`;

function authorizeUrl(provider: Provider, secrets: Secrets, state: string): string {
  const url = new URL(
    provider === 'google' ? 'https://accounts.google.com/o/oauth2/v2/auth' : 'https://github.com/login/oauth/authorize',
  );
  url.searchParams.set('client_id', (provider === 'google' ? secrets.googleClientId : secrets.githubClientId)!);
  url.searchParams.set('redirect_uri', callbackUrl(provider));
  url.searchParams.set('state', state);
  if (provider === 'google') {
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'openid email');
    url.searchParams.set('prompt', 'select_account');
  } else {
    url.searchParams.set('scope', 'read:user user:email');
  }
  return url.href;
}

/** Trades the provider's code for the person's id and a verified email. */
async function fetchProfile(provider: Provider, secrets: Secrets, code: string): Promise<ProviderProfile> {
  const form = new URLSearchParams({ code, redirect_uri: callbackUrl(provider) });
  const post = (url: string) =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: form,
      signal: AbortSignal.timeout(10_000),
    });
  const get = (url: string, token: string) =>
    fetch(url, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'user-agent': 'realtimefetch' },
      signal: AbortSignal.timeout(10_000),
    });

  if (provider === 'google') {
    form.set('client_id', secrets.googleClientId!);
    form.set('client_secret', secrets.googleClientSecret!);
    form.set('grant_type', 'authorization_code');
    const token = await json(await post('https://oauth2.googleapis.com/token'));
    const user = await json(await get('https://openidconnect.googleapis.com/v1/userinfo', String(token.access_token)));
    if (!user.sub || !user.email || user.email_verified !== true) throw new Error('Google did not return a verified email');
    return { sub: String(user.sub), email: String(user.email) };
  }

  form.set('client_id', secrets.githubClientId!);
  form.set('client_secret', secrets.githubClientSecret!);
  const token = await json(await post('https://github.com/login/oauth/access_token'));
  if (!token.access_token) throw new Error('GitHub did not return an access token');
  const user = await json(await get('https://api.github.com/user', String(token.access_token)));
  const emailsRes = await get('https://api.github.com/user/emails', String(token.access_token));
  if (!emailsRes.ok) throw new Error(`provider answered HTTP ${emailsRes.status}`);
  const emails = (await emailsRes.json()) as Array<{ email: string; primary: boolean; verified: boolean }>;
  const email = emails.find((e) => e.primary && e.verified) ?? emails.find((e) => e.verified);
  if (!user.id || !email) throw new Error('GitHub did not return a verified email');
  return { sub: String(user.id), email: email.email };
}

export interface LoginHooks {
  /** A Stripe Checkout link for an identity that has no account yet; undefined when billing is not set up. */
  checkoutUrl(identity: Identity): Promise<string | undefined>;
}

export function registerLoginRoutes(app: FastifyInstance, hooks: LoginHooks): void {
  const limit = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };
  const toSite = (reply: FastifyReply, path: string) => reply.code(302).header('location', `${config.siteUrl}${path}`).send();
  const failed = (reply: FastifyReply, reason: string) =>
    reply
      .header('set-cookie', cookie(STATE_COOKIE, '', 0, '/auth'))
      .code(302)
      .header('location', `${config.siteUrl}/account?error=${reason}`)
      .send();

  // What the site needs to decide which buttons and which screen to show.
  app.get('/v1/auth/me', async (req, reply) => {
    const [providers, identity] = await Promise.all([configuredProviders(), identityFor(req)]);
    const account = await accountOf(identity);
    return reply.header('cache-control', 'no-store').send({
      success: true,
      data: {
        providers,
        signedIn: Boolean(identity),
        email: identity?.email,
        provider: identity?.provider,
        hasAccount: Boolean(account),
      },
    });
  });

  app.post('/v1/auth/logout', async (req, reply) => {
    const token = readCookie(req, SESSION_COOKIE);
    if (token) await getStore().takeOAuth('SESSION', sha256(token));
    return reply.header('set-cookie', cookie(SESSION_COOKIE, '', 0)).send({ success: true, data: {} });
  });

  // An existing customer attaches their account to the identity they just signed in with. If signing in
  // already started a free trial for them, the account they pay for takes its place.
  app.post('/v1/account/link-key', limit, async (req, reply) => {
    const fail = (status: number, code: string, message: string) =>
      reply.code(status).send({ success: false, error: { code, message } });
    const identity = await identityFor(req);
    if (!identity || !fromOwnPage(req, siteOrigins())) return fail(401, 'UNAUTHORIZED', 'Sign in first');
    const current = await accountOf(identity);
    if (current && current.status !== 'trial') return fail(409, 'ALREADY_LINKED', 'This sign-in already has an account');
    const apiKey = String((req.body as { apiKey?: unknown } | null)?.apiKey ?? '').trim();
    const account = apiKey ? await getStore().getByKeyHash(hashKey(apiKey)) : undefined;
    if (!account) return fail(400, 'INVALID_KEY', 'That API key was not recognised');
    await getStore().putOAuth('IDENT', identity.id, { ...identity, customerId: account.customerId } as unknown as OAuthRecord);
    return { success: true, data: { email: account.email } };
  });

  app.get('/auth/:provider/start', limit, async (req, reply) => {
    const provider = (req.params as { provider: string }).provider as Provider;
    const secrets = await getSecrets();
    if (!providersFrom(secrets).includes(provider)) return failed(reply, 'provider_unavailable');
    const query = req.query as { next?: string; q?: string } & Record<string, unknown>;
    const next: Next = query.next === 'checkout' || query.next === 'oauth' ? query.next : 'account';
    const state = random();
    await getStore().putOAuth(
      'LOGIN',
      sha256(state),
      {
        provider,
        next,
        query: String(query.q ?? '').slice(0, 4000),
        // A sign-in begun on the page an AI tool opened never passed through the site, so it has no link to read.
        source: next === 'oauth' ? { entry: 'tool' } : signupSource(query, 'site'),
      },
      now() + STATE_TTL_SECONDS,
    );
    return reply
      .header('set-cookie', cookie(STATE_COOKIE, state, STATE_TTL_SECONDS, '/auth'))
      .header('cache-control', 'no-store')
      .code(302)
      .header('location', authorizeUrl(provider, secrets, state))
      .send();
  });

  app.get('/auth/:provider/callback', limit, async (req, reply) => {
    const provider = (req.params as { provider: string }).provider as Provider;
    const { code, state } = req.query as { code?: string; state?: string };
    // The state must be one we issued, to this browser, for this provider, and not used before.
    const pending = state ? await getStore().takeOAuth('LOGIN', sha256(state)) : undefined;
    if (!code || !state || !pending || pending.provider !== provider || readCookie(req, STATE_COOKIE) !== state) {
      return failed(reply, 'sign_in_expired');
    }
    const secrets = await getSecrets();
    if (!providersFrom(secrets).includes(provider)) return failed(reply, 'provider_unavailable');

    let profile: ProviderProfile;
    try {
      profile = await fetchProfile(provider, secrets, code);
    } catch (err) {
      req.log.warn({ err, provider }, 'sign-in failed at the provider');
      return failed(reply, 'sign_in_failed');
    }

    const identityId = `${provider}:${profile.sub}`;
    const existing = (await getStore().getOAuth('IDENT', identityId)) as Identity | undefined;
    const identity: Identity = { ...existing, id: identityId, provider, email: profile.email };
    // Only a first sign-in says where the person came from; later ones must not rewrite it.
    if (!existing && pending.source) identity.source = pending.source as SignupSource;
    await getStore().putOAuth('IDENT', identityId, identity as unknown as OAuthRecord);

    const session = random();
    await getStore().putOAuth('SESSION', sha256(session), { identityId }, now() + SESSION_TTL_SECONDS);
    reply
      .header('set-cookie', [cookie(SESSION_COOKIE, session, SESSION_TTL_SECONDS), cookie(STATE_COOKIE, '', 0, '/auth')])
      .header('cache-control', 'no-store');

    if (pending.next === 'oauth') {
      return reply.code(302).header('location', `${config.apiUrl}/oauth/authorize?${String(pending.query)}`).send();
    }
    if (pending.next === 'checkout' && !identity.customerId) {
      const url = await hooks.checkoutUrl(identity).catch(() => undefined);
      if (url) return reply.code(302).header('location', url).send();
    }
    return toSite(reply, '/account');
  });
}
