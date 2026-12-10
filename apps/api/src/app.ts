import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { hashKey } from './accounts.js';
import { createCheckoutUrl, registerBillingRoutes } from './billing.js';
import { config } from './config.js';
import { accountOf, fromOwnPage, identityFor, registerLoginRoutes, siteOrigins } from './login.js';
import { getExtensions } from './extensions.js';
import { issuePermit } from './localRead.js';
import { buildMcpServer } from './mcp.js';
import {
  accountForAccessToken,
  isOAuthAccessToken,
  OAUTH_CORS_PATHS,
  OAUTH_PUBLIC_PATHS,
  registerOAuthRoutes,
  resourceMetadataUrl,
} from './oauth.js';
import { getSecrets } from './secrets.js';
import { scrape, ScrapeError, type ScrapeRequest, type ScrapeResult } from './scrape.js';
import { getStore, type Account } from './store.js';
import { currentPeriod, recordBillableScrape, TRIAL_PERIOD } from './usage.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** The customer the presented API key belongs to (hosted mode only). */
    account?: Account;
    /** This request's scrape comes out of the account's free allowance. */
    freeScrape?: boolean;
    /** The free allowance is used up and there is no card on file: scrapes are refused. */
    trialEnded?: boolean;
    /** Exact request bytes, needed to verify Stripe webhook signatures. */
    rawBody?: Buffer;
  }
}

const digest = (value: string) => createHash('sha256').update(value).digest();

function presentedKey(req: FastifyRequest): string | undefined {
  const auth = req.headers.authorization;
  if (auth?.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim() || undefined;
  const header = req.headers['x-api-key'];
  return typeof header === 'string' && header ? header : undefined;
}

function isValidStaticKey(key: string | undefined): boolean {
  if (!key) return false;
  const given = digest(key);
  // Hash first so the comparison is constant-time regardless of key length.
  return config.apiKeys.some((k) => timingSafeEqual(digest(k), given));
}

const pathOf = (req: FastifyRequest) => req.url.split('?')[0];
const fail = (reply: FastifyReply, status: number, code: string, message: string) =>
  reply.code(status).send({ success: false, error: { code, message } });

/** Reachable without an API key in hosted mode. */
const PUBLIC_PATHS = new Set([
  '/health',
  '/v1/billing/checkout',
  '/v1/billing/trial',
  '/v1/billing/session',
  '/v1/billing/webhook',
  // Sign-in: these work out who is asking for themselves.
  '/v1/auth/me',
  '/v1/auth/logout',
  '/v1/account/link-key',
]);
/** Account pages: a signed-in browser session is accepted here in place of an API key. */
const SESSION_PATHS = new Set(['/v1/account', '/v1/account/rotate-key', '/v1/billing/portal']);
/** Routes that scrape: these need a free allowance or an active subscription, and count against limits. */
const SCRAPING_PATHS = new Set(['/v1/scrape', '/mcp', '/v1/local-read']);
/** What an app connected through OAuth may call: the MCP endpoint, and the count of a page it read locally. */
const CONNECTED_APP_PATHS = new Set(['/mcp', '/v1/local-read']);

const trialEndedMessage = (account: Account | undefined) =>
  `Your ${account?.freeScrapes ?? config.trialScrapes} free scrapes are used up. ` +
  `Add a card at ${config.siteUrl}/account to keep going at $${config.pricePerScrapeUsd} per scrape.`;

/** Scrapes for an account and bills it when the page was actually delivered. */
async function scrapeFor(req: FastifyRequest, input: ScrapeRequest): Promise<ScrapeResult> {
  if (req.trialEnded) throw new ScrapeError('TRIAL_ENDED', trialEndedMessage(req.account), 402);
  const result = await scrape(input);
  const billable = !result.cached && result.statusCode >= 200 && result.statusCode < 400;
  if (req.account && billable) {
    try {
      await recordBillableScrape(req.account, randomUUID(), req.freeScrape);
    } catch (err) {
      // The customer still gets their page; the lost charge is ours to notice and fix.
      req.log.error({ err, customerId: req.account.customerId }, 'failed to record billable scrape');
    }
  }
  return result;
}

export async function buildApp(opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const hosted = config.accountsEnabled;
  const app = Fastify({
    logger: opts.logger ?? false,
    bodyLimit: 1024 * 1024,
    // On Lambda the caller's address arrives in X-Forwarded-For from CloudFront.
    trustProxy: config.isLambda,
  });

  // Keep the exact bytes of JSON bodies: Stripe signs them.
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    const bytes = body as Buffer;
    req.rawBody = bytes;
    if (bytes.length === 0) return done(null, {});
    try {
      done(null, JSON.parse(bytes.toString('utf8')));
    } catch {
      done(Object.assign(new Error('Request body is not valid JSON'), { statusCode: 400 }));
    }
  });

  // OAuth token requests and the consent form arrive form-encoded.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    const status = err.statusCode ?? 500;
    if (status === 429) return fail(reply, 429, 'RATE_LIMITED', 'Too many requests. Slow down and retry shortly.');
    if (status >= 400 && status < 500) return fail(reply, status, 'INVALID_REQUEST', err.message);
    req.log.error(err);
    return fail(reply, 500, 'INTERNAL', 'Unexpected error');
  });
  app.setNotFoundHandler((_req, reply) => fail(reply, 404, 'NOT_FOUND', 'No such endpoint'));

  if (hosted) {
    const site = new URL(config.siteUrl);
    const origins = [site.origin, `${site.protocol}//www.${site.host}`];
    const allowedHeaders = ['authorization', 'content-type', 'x-api-key', 'mcp-protocol-version'];
    // The site sends the sign-in cookie, so only it may make credentialed calls.
    const siteOnly = { origin: origins, methods: ['GET', 'POST'], allowedHeaders, maxAge: 86_400, credentials: true };
    // OAuth discovery and token exchange are also called by browser-based MCP clients on other origins.
    const anyOrigin = { ...siteOnly, origin: '*', credentials: false };
    await app.register(cors, () => (req: FastifyRequest, callback: (error: Error | null, options?: object) => void) => {
      callback(null, OAUTH_CORS_PATHS.has(pathOf(req)) ? anyOrigin : siteOnly);
    });
    // Per-account limits live in the store (instances do not share memory). This in-memory
    // limiter only slows down scripted calls to the unauthenticated signup routes.
    await app.register(rateLimit, { global: false });
  } else {
    await app.register(rateLimit, {
      max: config.rateLimitPerMinute,
      timeWindow: '1 minute',
      keyGenerator: (req) => {
        const key = presentedKey(req);
        return key ? digest(key).toString('hex') : req.ip;
      },
      allowList: (req) => req.url === '/health',
    });
  }

  app.addHook('onRequest', async (req, reply) => {
    const path = pathOf(req);
    if (req.method === 'OPTIONS' || path === '/health') return;

    if (!hosted) {
      if (config.apiKeys.length > 0 && !isValidStaticKey(presentedKey(req))) {
        return fail(reply, 401, 'UNAUTHORIZED', 'Missing or invalid API key');
      }
      return;
    }

    if (PUBLIC_PATHS.has(path) || OAUTH_PUBLIC_PATHS.has(path) || path.startsWith('/auth/')) return;
    if (getExtensions().some((e) => e.selfAuthenticatedPrefixes.some((prefix) => path.startsWith(prefix)))) return;
    const key = presentedKey(req);
    let account: Account | undefined;
    if (!key && SESSION_PATHS.has(path) && (req.method === 'GET' || fromOwnPage(req, siteOrigins()))) {
      const identity = await identityFor(req);
      account = await accountOf(identity);
      if (identity && !account) {
        return fail(reply, 404, 'NO_ACCOUNT', 'You are signed in, but have not finished signing up yet.');
      }
    }
    if (key && isOAuthAccessToken(key)) {
      // A connected app may scrape through MCP and report a page it read locally, and nothing else:
      // no key rotation, no billing.
      if (CONNECTED_APP_PATHS.has(path)) account = await accountForAccessToken(key);
    } else if (key) {
      account = await getStore().getByKeyHash(hashKey(key));
    }
    if (!account) {
      if (path === '/mcp') {
        // Tells an MCP client where to start the OAuth flow.
        const invalid = key ? 'error="invalid_token", ' : '';
        reply.header('www-authenticate', `Bearer ${invalid}resource_metadata="${resourceMetadataUrl()}"`);
      }
      return fail(reply, 401, 'UNAUTHORIZED', 'Missing or invalid API key');
    }
    req.account = account;
    if (!SCRAPING_PATHS.has(path)) return;

    if (account.suspended) {
      return fail(reply, 403, 'ACCOUNT_SUSPENDED', `This account is suspended. Write to ${config.supportAddress}.`);
    }
    const onTrial = account.status === 'trial';
    if (account.status !== 'active' && !onTrial) {
      return fail(
        reply,
        402,
        'PAYMENT_REQUIRED',
        account.status === 'canceled'
          ? 'This subscription has been cancelled.'
          : `Payment is overdue. Update your card at ${config.siteUrl}/account to resume.`,
      );
    }
    const store = getStore();
    const [inThisMinute, usedThisMonth, freeUsed] = await Promise.all([
      store.hitRateLimit(account.customerId, Math.floor(Date.now() / 60_000)),
      store.getUsage(account.customerId, currentPeriod()),
      account.freeScrapes ? store.getUsage(account.customerId, TRIAL_PERIOD) : 0,
    ]);
    const perMinute = onTrial ? config.trialRateLimitPerMinute : config.rateLimitPerMinute;
    if (inThisMinute > perMinute) {
      reply.header('retry-after', 60 - new Date().getUTCSeconds());
      return fail(reply, 429, 'RATE_LIMITED', `Rate limit of ${perMinute} requests per minute exceeded.`);
    }
    // Free scrapes go first, and stay free after a card is added.
    req.freeScrape = freeUsed < (account.freeScrapes ?? 0);
    if (req.freeScrape) return;
    if (onTrial) {
      // An MCP client gets the reason as a tool result its model can read out, not a failed connection.
      req.trialEnded = true;
      if (path === '/mcp') return;
      return fail(reply, 402, 'TRIAL_ENDED', trialEndedMessage(account));
    }
    const monthlyLimit = account.monthlyScrapeLimit ?? config.monthlyScrapeLimit;
    if (usedThisMonth >= monthlyLimit) {
      return fail(
        reply,
        429,
        'QUOTA_EXCEEDED',
        `Monthly limit of ${monthlyLimit} scrapes reached. Contact support to raise it.`,
      );
    }
  });

  app.get('/health', async () => ({ ok: true }));

  if (hosted) {
    registerBillingRoutes(app);
    registerOAuthRoutes(app);
    registerLoginRoutes(app, { checkoutUrl: createCheckoutUrl });
    for (const extension of getExtensions()) extension.register(app);
  }

  app.post('/v1/scrape', async (req, reply) => {
    try {
      return { success: true, data: await scrapeFor(req, req.body as ScrapeRequest) };
    } catch (err) {
      if (err instanceof ZodError) {
        return fail(
          reply,
          400,
          'INVALID_REQUEST',
          err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
        );
      }
      if (err instanceof ScrapeError) return fail(reply, err.httpStatus, err.code, err.message);
      req.log.error(err);
      return fail(reply, 500, 'INTERNAL', 'Unexpected error');
    }
  });

  // A page read in the customer's own browser, through the extension and the local helper. The page
  // and its address never reach this server: the helper asks only for one page to be counted, and
  // it is billed like any other scrape. The checks above (payment, limits, free allowance) have
  // already run. The answer carries a signed permit, which the extension requires before it reads
  // a page, so the count cannot be skipped by changing the helper.
  app.post('/v1/local-read', async (req, reply) => {
    const { localReadSigningKey } = await getSecrets();
    // Never take the count for a read the extension would then refuse.
    if (req.account && !localReadSigningKey) {
      return fail(reply, 503, 'PERMITS_UNAVAILABLE', 'Signed-in page reads are not available right now. Nothing was counted.');
    }
    if (req.account) await recordBillableScrape(req.account, randomUUID(), req.freeScrape);
    return {
      success: true,
      data: {
        counted: Boolean(req.account),
        free: Boolean(req.freeScrape),
        ...(localReadSigningKey ? { permit: issuePermit(localReadSigningKey) } : {}),
      },
    };
  });

  // MCP over Streamable HTTP, stateless: one server + transport per POST.
  app.all('/mcp', async (req, reply) => {
    if (req.method !== 'POST') {
      return reply
        .code(405)
        .header('allow', 'POST')
        .send({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
    }
    const server = buildMcpServer((input) => scrapeFor(req, input));
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    reply.hijack();
    reply.raw.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
    } catch (err) {
      req.log.error(err);
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { 'content-type': 'application/json' });
        reply.raw.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null }));
      }
    }
  });

  return app;
}
