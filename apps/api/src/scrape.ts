import { createHash } from 'node:crypto';
import { z } from 'zod';
import { browserFetch } from './browser.js';
import { config } from './config.js';
import { extract, type PageMetadata } from './extract.js';
import { httpFetch, type FetchedPage } from './fetcher.js';
import { getFallback } from './fallback.js';
import { findBlockedError } from './ssrf.js';
import { looksUnfinished } from './unfinished.js';

export const FORMATS = ['markdown', 'html', 'rawHtml', 'links'] as const;

export const scrapeRequestSchema = z.object({
  url: z.string().url(),
  /** Which representations to return. */
  formats: z.array(z.enum(FORMATS)).min(1).default(['markdown']),
  /**
   * auto: plain HTTP first, then a headless browser if the page looks empty or unfinished
   * (see unfinished.ts): the richer of the two is returned.
   * always: skip plain HTTP. never: plain HTTP only.
   */
  render: z.enum(['auto', 'always', 'never']).default('auto'),
  /** Strip navigation, footers and other page chrome. */
  onlyMainContent: z.boolean().default(true),
  /** Extra milliseconds to wait after load when rendering in the browser. */
  waitFor: z.number().int().min(0).max(15_000).default(0),
  /** Overall time budget in milliseconds. Defaults to, and is capped by, the server's configured budget. */
  timeout: z.number().int().min(1_000).max(60_000).optional(),
  /** Accept a cached copy up to this many seconds old. 0 forces a fresh fetch. */
  maxAge: z.number().int().min(0).optional(),
  headers: z.record(z.string(), z.string()).optional(),
});

export type ScrapeRequest = z.input<typeof scrapeRequestSchema>;

/** `http`, `browser`, or the label of the deployment's fallback tier. */
export type RenderedWith = string;

export interface ScrapeResult {
  url: string;
  finalUrl: string;
  statusCode: number;
  contentType: string;
  renderedWith: RenderedWith;
  fetchedAt: string;
  cached: boolean;
  elapsedMs: number;
  metadata: PageMetadata;
  markdown?: string;
  html?: string;
  rawHtml?: string;
  links?: string[];
}

/** Everything we keep per page; a response is a projection of this onto the requested formats. */
interface FullResult extends Omit<ScrapeResult, 'cached' | 'elapsedMs'> {
  markdown: string;
  html: string;
  rawHtml: string;
  links: string[];
}

export class ScrapeError extends Error {
  constructor(
    public readonly code:
      | 'URL_BLOCKED'
      | 'BLOCKED'
      | 'SITE_RATE_LIMITED'
      | 'TIMEOUT'
      | 'UNSUPPORTED_CONTENT'
      | 'FETCH_FAILED'
      | 'TRIAL_ENDED',
    message: string,
    public readonly httpStatus: number,
  ) {
    super(message);
    this.name = 'ScrapeError';
  }
}

const cache = new Map<string, { at: number; value: FullResult }>();
const inFlight = new Map<string, Promise<FullResult>>();

/** Statuses where a real browser sometimes succeeds after plain HTTP was refused. */
const RETRY_IN_BROWSER_STATUSES = new Set([401, 403, 406, 429, 503]);
/** Statuses that mean the site would not serve the page to us, as opposed to the page not existing. */
const REFUSAL_STATUSES = new Set([403, 429, 503]);
/** A page with less text than this after extraction probably needs JavaScript. */
const THIN_CONTENT_CHARS = 200;
/** Caps per tier, so one slow tier cannot use the whole budget when a later tier could still succeed. */
const HTTP_TIER_MAX_MS = 15_000;
const BROWSER_TIER_MAX_MS = 20_000;
/** The browser gets less time when plain HTTP already returned a readable page and it is only a second look. */
const SECOND_LOOK_MAX_MS = 12_000;
/**
 * On a second look the rendered page replaces the plain one unless it is under this share of its
 * length. Scripts often swap rows of placeholders for fewer, real ones, so shorter is normal; far
 * shorter is the browser having been shown something else (a consent wall, an error).
 */
const SECOND_LOOK_KEEPS = 0.5;
/** Not worth starting the fallback tier with less time than this left. */
const FALLBACK_MIN_MS = 4_000;

export async function scrape(input: ScrapeRequest): Promise<ScrapeResult> {
  const req = scrapeRequestSchema.parse(input);
  const started = Date.now();
  const key = createHash('sha256')
    .update(JSON.stringify([req.url, req.render, req.onlyMainContent, req.waitFor, req.headers ?? null]))
    .digest('hex');

  const maxAgeMs = (req.maxAge ?? config.cacheTtlSeconds) * 1000;
  const hit = cache.get(key);
  let full: FullResult;
  let cached = false;
  if (hit && Date.now() - hit.at < maxAgeMs) {
    full = hit.value;
    cached = true;
  } else {
    // Identical concurrent requests (e.g. the prompt hook and a tool call) share one fetch.
    let pending = inFlight.get(key);
    if (!pending) {
      pending = fetchAndExtract(req).finally(() => inFlight.delete(key));
      inFlight.set(key, pending);
    }
    full = await pending;
    remember(key, full);
  }

  const result: ScrapeResult = {
    url: full.url,
    finalUrl: full.finalUrl,
    statusCode: full.statusCode,
    contentType: full.contentType,
    renderedWith: full.renderedWith,
    fetchedAt: full.fetchedAt,
    cached,
    elapsedMs: Date.now() - started,
    metadata: full.metadata,
  };
  for (const format of req.formats) {
    if (format === 'links') result.links = full.links;
    else result[format] = full[format];
  }
  return result;
}

function remember(key: string, value: FullResult): void {
  cache.delete(key);
  cache.set(key, { at: Date.now(), value });
  while (cache.size > config.cacheMaxEntries) {
    cache.delete(cache.keys().next().value as string);
  }
}

export function clearCache(): void {
  cache.clear();
}

type Parsed = z.output<typeof scrapeRequestSchema>;

async function fetchAndExtract(req: Parsed): Promise<FullResult> {
  const budget = Math.min(req.timeout ?? config.defaultTimeoutMs, config.maxTimeoutMs);
  const deadline = Date.now() + budget;
  const remaining = () => Math.max(1_000, deadline - Date.now());
  /** Errors that no other tier can fix. */
  const rethrowIfFinal = (err: unknown) => {
    if (findBlockedError(err)) throw toScrapeError(err);
    if (err instanceof ScrapeError && err.code === 'UNSUPPORTED_CONTENT') throw err;
  };

  let best: FullResult | undefined;
  let lastError: unknown;

  // Tier 1: plain HTTP. Fast and enough for most pages.
  if (req.render !== 'always') {
    try {
      const page = await httpFetch(req.url, {
        timeoutMs: req.render === 'never' ? remaining() : Math.min(remaining(), HTTP_TIER_MAX_MS),
        headers: req.headers,
      });
      best = build(req, page, 'http');
    } catch (err) {
      rethrowIfFinal(err);
      lastError = err;
    }
  }
  if (req.render === 'never') {
    if (!best) throw toScrapeError(lastError);
    return best;
  }

  // A deployment may add a last tier for pages these two cannot read; see fallback.ts.
  const fallback = getFallback();
  const fallbackReady = fallback ? await fallback.ready() : false;
  const assess = (page: FullResult) => fallback?.assess(page);
  const httpVerdict = best && assess(best);
  // A page refused outright would be refused to our own browser too, so skip straight to the fallback.
  let needsFallback = httpVerdict === 'refused';
  const mustRender =
    !best ||
    req.render === 'always' ||
    RETRY_IN_BROWSER_STATUSES.has(best.statusCode) ||
    (isHtml(best.contentType) && best.markdown.length < THIN_CONTENT_CHARS);
  // A readable page that still looks as if its scripts have content to add (an empty report, blank
  // values, "Loading...") gets a second look in the browser. It is only a second look: if the
  // browser fails or brings back less, the plain page stands, and the fallback tier is not asked.
  const secondLook =
    !mustRender && !needsFallback && !httpVerdict && best && isHtml(best.contentType)
      ? looksUnfinished(best.rawHtml, best.markdown)
      : undefined;
  const needsBrowser = !needsFallback && (mustRender || Boolean(secondLook));

  // Tier 2: our own headless browser, for pages that need JavaScript.
  if (needsBrowser) {
    try {
      const page = await browserFetch(req.url, {
        timeoutMs: secondLook
          ? Math.min(remaining(), SECOND_LOOK_MAX_MS)
          : fallbackReady
            ? Math.min(remaining(), BROWSER_TIER_MAX_MS)
            : remaining(),
        waitForMs: req.waitFor,
        headers: req.headers,
      });
      const rendered = build(req, page, 'browser');
      if (secondLook && best) {
        if (!assess(rendered) && rendered.statusCode < 400 && preferRendered(best, rendered)) best = rendered;
      } else if (assess(rendered)) {
        needsFallback = true;
        best ??= rendered;
      } else if (
        !best ||
        httpVerdict ||
        req.render === 'always' ||
        rendered.markdown.length >= best.markdown.length
      ) {
        // Otherwise keep the plain HTTP result: the browser did not actually produce more.
        best = rendered;
      }
    } catch (err) {
      rethrowIfFinal(err);
      // Both tiers failed outright. Unless the host simply does not exist, the fallback may still reach it.
      const noSuchHost = /ENOTFOUND|ERR_NAME_NOT_RESOLVED/.test(`${describe(lastError)} ${describe(err)}`);
      if (!best && !noSuchHost) needsFallback = true;
      lastError ??= err;
    }
  }

  // Tier 3: the deployment's fallback tier, when there is one.
  if (fallback && needsFallback && fallbackReady && deadline - Date.now() >= FALLBACK_MIN_MS) {
    try {
      const page = await fallback.fetch(req.url, { timeoutMs: remaining() });
      const fetched = build(req, page, fallback.label);
      if (!best || !assess(fetched)) best = fetched;
    } catch (err) {
      rethrowIfFinal(err);
      lastError = err;
      // Nothing else records why this tier failed, and the caller only learns that the page was refused.
      console.warn(JSON.stringify({ msg: 'fallback tier failed', host: hostOf(req.url), error: describe(err) }));
    }
  }

  if (!best) throw toScrapeError(lastError);
  if (assess(best) === 'refused') {
    throw new ScrapeError('BLOCKED', `${hostOf(req.url)} refused this request`, 502);
  }
  // An error status with nothing to read is a failure, not a page: say so instead of returning it empty.
  if (REFUSAL_STATUSES.has(best.statusCode) && best.markdown.length < THIN_CONTENT_CHARS) {
    if (best.statusCode === 429) {
      throw new ScrapeError(
        'SITE_RATE_LIMITED',
        `${hostOf(req.url)} answered HTTP 429 (too many requests). Wait a minute, then request one page from this site at a time`,
        502,
      );
    }
    throw new ScrapeError('BLOCKED', `${hostOf(req.url)} refused this request (HTTP ${best.statusCode})`, 502);
  }
  return best;
}

/** What a reader gets from the markdown: the addresses of images and links take room and say nothing. */
const readable = (markdown: string) =>
  markdown.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\]\([^)]*\)/g, ']').length;

/** After a second look: is the rendered page the one to return? Not when it is thin, or reads as far less than the plain one. */
export function preferRendered(plain: { markdown: string }, rendered: { markdown: string }): boolean {
  return (
    rendered.markdown.length >= THIN_CONTENT_CHARS &&
    readable(rendered.markdown) >= readable(plain.markdown) * SECOND_LOOK_KEEPS
  );
}

const hostOf = (url: string) => new URL(url).hostname;

const isHtml = (contentType: string) => /html|xhtml/i.test(contentType) || contentType === '';

function build(req: Parsed, page: FetchedPage, renderedWith: RenderedWith): FullResult {
  const base = {
    url: req.url,
    finalUrl: page.finalUrl,
    statusCode: page.status,
    contentType: page.contentType,
    renderedWith,
    fetchedAt: new Date().toISOString(),
    rawHtml: page.body,
  };

  if (isHtml(page.contentType)) {
    const extracted = extract(page.body, page.finalUrl, { onlyMainContent: req.onlyMainContent });
    return { ...base, ...extracted };
  }
  if (/json/i.test(page.contentType)) {
    return { ...base, markdown: '```json\n' + page.body + '\n```', html: '', links: [], metadata: {} };
  }
  if (/^text\/|xml|javascript|yaml|csv/i.test(page.contentType)) {
    return { ...base, markdown: page.body, html: '', links: [], metadata: {} };
  }
  throw new ScrapeError(
    'UNSUPPORTED_CONTENT',
    `Cannot convert content type "${page.contentType}" to text yet`,
    415,
  );
}

function toScrapeError(err: unknown): ScrapeError {
  if (err instanceof ScrapeError) return err;
  const blocked = findBlockedError(err);
  if (blocked) return new ScrapeError('URL_BLOCKED', blocked.message, 400);
  const name = (err as Error)?.name ?? '';
  const message = describe(err);
  if (name === 'TimeoutError' || name === 'AbortError' || /timeout/i.test(message)) {
    return new ScrapeError('TIMEOUT', `Timed out fetching the page: ${message}`, 504);
  }
  return new ScrapeError('FETCH_FAILED', message, 502);
}

/** fetch() reports "fetch failed" and hides the useful part in `cause`. */
function describe(err: unknown): string {
  const e = err as { message?: string; cause?: { message?: string; code?: string } };
  const cause = e?.cause?.message || e?.cause?.code;
  const message = (e?.message ?? String(err)).split('\n')[0];
  return cause ? `${message}: ${cause}` : message;
}
