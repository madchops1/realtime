const env = process.env;

const int = (value: string | undefined, fallback: number) => {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
};

/** Mutable so tests can flip individual switches. */
export const config = {
  host: env.HOST ?? '127.0.0.1',
  port: int(env.PORT, 3040),
  /** Comma-separated API keys. Empty means auth is off (only allowed on loopback). */
  apiKeys: (env.REALTIME_API_KEYS ?? '')
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean),
  /** Default cache lifetime for a scraped page. */
  cacheTtlSeconds: int(env.CACHE_TTL_SECONDS, 300),
  cacheMaxEntries: int(env.CACHE_MAX_ENTRIES, 500),
  /** Concurrent headless browser pages. */
  browserConcurrency: int(env.BROWSER_CONCURRENCY, 4),
  /** Largest response body we will read. */
  maxBodyBytes: int(env.MAX_BODY_BYTES, 10 * 1024 * 1024),
  /** Requests per minute per API key (or per IP when auth is off). */
  rateLimitPerMinute: int(env.RATE_LIMIT_PER_MINUTE, 120),
  /** Lets the scraper reach localhost and private ranges. Never enable on a shared deployment. */
  allowPrivateNetworks: env.ALLOW_PRIVATE_NETWORKS === 'true',
  userAgent:
    env.USER_AGENT ??
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
  /** Time budget for a scrape when the request does not set one, and the most a request may ask for. */
  defaultTimeoutMs: int(env.DEFAULT_TIMEOUT_MS, 30_000),
  maxTimeoutMs: int(env.MAX_TIMEOUT_MS, 60_000),
  /** True when running as an AWS Lambda function (uses the Lambda build of Chromium). */
  isLambda: Boolean(env.AWS_LAMBDA_FUNCTION_NAME),

  // --- Hosted mode: customer accounts, billing and metering. Off when TABLE_NAME is unset. ---
  /** DynamoDB table holding accounts, rate-limit buckets and usage counters. */
  tableName: env.TABLE_NAME ?? '',
  /** Mutable so tests can turn hosted mode on with an in-memory store. */
  accountsEnabled: Boolean(env.TABLE_NAME),
  /** SQS queue that carries billable scrapes to the Stripe reporter. */
  usageQueueUrl: env.USAGE_QUEUE_URL ?? '',
  /** SSM Parameter Store path holding secrets, e.g. /realtimefetch. Empty: read them from the environment. */
  ssmPrefix: (env.SSM_PREFIX ?? '').replace(/\/+$/, ''),
  /** Public site, used for CORS and for Stripe return URLs. */
  siteUrl: (env.SITE_URL ?? 'http://localhost:8788').replace(/\/+$/, ''),
  /** Public address of this API. It is the OAuth issuer, so it must be exactly what clients connect to. */
  apiUrl: (env.API_URL ?? `http://127.0.0.1:${int(env.PORT, 3040)}`).replace(/\/+$/, ''),
  /** Consent-form submissions allowed per address per minute: each one is a guess at an API key. */
  oauthConsentPerMinute: int(env.OAUTH_CONSENT_PER_MINUTE, 10),
  pricePerScrapeUsd: 0.01,
  /** Ceiling on billable scrapes per account per calendar month (UTC). */
  monthlyScrapeLimit: int(env.MONTHLY_SCRAPE_LIMIT, 50_000),
  /** Stripe Billing Meter event name. */
  meterEventName: env.STRIPE_METER_EVENT ?? 'scrape',

  // --- Support responder (hosted service only): answers mail sent to the support address. ---
  /** Only mail addressed to this address is handled, and replies are sent from it. */
  supportAddress: (env.SUPPORT_ADDRESS ?? 'support@realtimefetch.com').toLowerCase(),
  supportModel: env.SUPPORT_MODEL ?? 'claude-opus-5-5',
  /** Messages handled per run; the rest wait for the next one. */
  supportMaxPerRun: int(env.SUPPORT_MAX_PER_RUN, 10),
  /** After this many automatic replies in one thread, a person takes over. */
  supportMaxRepliesPerThread: int(env.SUPPORT_MAX_REPLIES_PER_THREAD, 3),
  /** Automatic replies per sender per day (UTC), and in total: a brake on mail loops and floods. */
  supportMaxRepliesPerSenderPerDay: int(env.SUPPORT_MAX_REPLIES_PER_SENDER_PER_DAY, 5),
  supportMaxRepliesPerDay: int(env.SUPPORT_MAX_REPLIES_PER_DAY, 200),
};

export const isLoopbackHost = (host: string) =>
  host === 'localhost' || host === '127.0.0.1' || host === '::1';
