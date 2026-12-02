import { chromium, type Browser } from 'playwright-core';
import { config } from './config.js';
import type { FetchedPage, FetchOptions } from './fetcher.js';
import { assertHostResolvesPublic, assertUrlAllowed, BlockedUrlError } from './ssrf.js';

let browserPromise: Promise<Browser> | null = null;

function getBrowser(): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = launch()
      .then((browser) => {
        browser.on('disconnected', () => {
          browserPromise = null;
        });
        return browser;
      })
      .catch((err) => {
        browserPromise = null;
        throw err;
      });
  }
  return browserPromise;
}

/** Stops Chromium announcing itself as automated through navigator.webdriver. */
const LAUNCH_ARGS = ['--disable-blink-features=AutomationControlled'];

async function launch(): Promise<Browser> {
  if (config.isLambda) {
    // The Lambda build is only installed in the deployed bundle, so load it lazily.
    const { default: lambdaChromium } = await import('@sparticuz/chromium');
    return chromium.launch({
      args: [...lambdaChromium.args, ...LAUNCH_ARGS],
      executablePath: await lambdaChromium.executablePath(),
      headless: true,
    });
  }
  return chromium.launch({ headless: true, args: LAUNCH_ARGS });
}

/** The browser's real version in an ordinary desktop user agent, without the "HeadlessChrome" token. */
function userAgentFor(browser: Browser): string {
  if (process.env.USER_AGENT) return config.userAgent;
  const major = browser.version().split('.')[0];
  const platform = process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

export async function closeBrowser(): Promise<void> {
  const pending = browserPromise;
  browserPromise = null;
  if (pending) await pending.then((b) => b.close()).catch(() => {});
}

// Simple FIFO semaphore so a burst of requests cannot open unbounded pages.
let active = 0;
const waiters: Array<() => void> = [];

async function acquire(): Promise<void> {
  if (active < config.browserConcurrency) {
    active++;
    return;
  }
  await new Promise<void>((resolve) => waiters.push(resolve));
}

function release(): void {
  const next = waiters.shift();
  if (next) next();
  else active--;
}

const SKIPPED_RESOURCES = new Set(['image', 'media', 'font']);

export interface BrowserFetchOptions extends FetchOptions {
  /** Extra time to wait after load, for late-rendering pages. */
  waitForMs?: number;
}

/** Loads the page in headless Chromium and returns the DOM after JavaScript has run. */
export async function browserFetch(rawUrl: string, opts: BrowserFetchOptions): Promise<FetchedPage> {
  const url = assertUrlAllowed(rawUrl);
  const deadline = Date.now() + opts.timeoutMs;
  await acquire();
  try {
    const browser = await getBrowser();
    const context = await browser.newContext({
      userAgent: userAgentFor(browser),
      extraHTTPHeaders: opts.headers,
      serviceWorkers: 'block',
      locale: 'en-US',
      timezoneId: 'America/New_York',
      viewport: { width: 1366, height: 768 },
    });
    try {
      let blockedNavigation: BlockedUrlError | undefined;
      // Every request the page makes (including redirects and subresources) is checked,
      // so a public page cannot make the browser read from the internal network.
      await context.route('**/*', async (route) => {
        const request = route.request();
        if (SKIPPED_RESOURCES.has(request.resourceType())) return route.abort();
        try {
          const target = assertUrlAllowed(request.url());
          await assertHostResolvesPublic(target.hostname);
        } catch (err) {
          if (request.isNavigationRequest() && err instanceof BlockedUrlError) blockedNavigation = err;
          return route.abort('blockedbyclient');
        }
        return route.continue();
      });
      await context.routeWebSocket('**/*', (ws) => {
        void ws.close();
      });

      const page = await context.newPage();
      let response;
      try {
        response = await page.goto(url.href, {
          waitUntil: 'domcontentloaded',
          timeout: opts.timeoutMs,
        });
      } catch (err) {
        throw blockedNavigation ?? err;
      }
      // Give client-side rendering a moment to settle, without failing pages that never go idle.
      const settle = Math.max(0, Math.min(5_000, deadline - Date.now()));
      await page.waitForLoadState('networkidle', { timeout: settle }).catch(() => {});
      if (opts.waitForMs) {
        await page.waitForTimeout(Math.max(0, Math.min(opts.waitForMs, deadline - Date.now())));
      }

      return {
        finalUrl: page.url(),
        status: response?.status() ?? 0,
        contentType: response?.headers()['content-type'] ?? 'text/html',
        body: await page.content(),
      };
    } finally {
      await context.close().catch(() => {});
    }
  } finally {
    release();
  }
}
