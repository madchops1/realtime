export declare const VERSION: string;

export type Format = 'markdown' | 'html' | 'rawHtml' | 'links';

export interface ClientOptions {
  /** Your key. Defaults to the REALTIME_API_KEY environment variable. */
  apiKey?: string;
  /** Defaults to REALTIME_API_URL, then the hosted API. */
  apiUrl?: string;
  /** Milliseconds to wait for the API to answer. Default 70000. */
  timeout?: number;
}

export interface ScrapeOptions {
  /** Which representations to return. Default ["markdown"]. */
  formats?: Format[];
  /** auto (default): plain HTTP first, then a headless browser if the page looks empty or unfinished. */
  render?: 'auto' | 'always' | 'never';
  /** Strip menus, footers and other page chrome. Default true. */
  onlyMainContent?: boolean;
  /** Extra milliseconds to wait after load when rendering in the browser, 0 to 15000. */
  waitFor?: number;
  /** Time budget for the scrape in milliseconds, 1000 to 60000. */
  timeout?: number;
  /** Accept a cached copy up to this many seconds old. 0 forces a fresh fetch. */
  maxAge?: number;
  /** Extra request headers to send to the page. */
  headers?: Record<string, string>;
}

export interface ScrapeResult {
  url: string;
  finalUrl: string;
  statusCode: number;
  contentType: string;
  /** "http", "browser", or the label of another tier the server used. */
  renderedWith: string;
  fetchedAt: string;
  cached: boolean;
  elapsedMs: number;
  metadata: Record<string, unknown>;
  /** Set only when that format was requested. */
  markdown?: string;
  html?: string;
  rawHtml?: string;
  links?: string[];
}

export declare class RealtimeFetchError extends Error {
  /** The API's error code, or CONNECTION_FAILED when the API could not be reached. */
  code: string;
  /** The API's message, without the code in front. */
  detail: string;
  /** The HTTP status; undefined when the API could not be reached. */
  status: number | undefined;
  constructor(code: string, message: string, status?: number, options?: { cause?: unknown });
}

export declare class RealtimeFetch {
  apiKey: string;
  apiUrl: string;
  timeout: number;
  constructor(options?: ClientOptions);
  /** Scrape one page. Rejects with RealtimeFetchError when the page could not be returned. */
  scrape(url: string, options?: ScrapeOptions): Promise<ScrapeResult>;
  /** Scrape one page and return just its markdown. */
  markdown(url: string, options?: Omit<ScrapeOptions, 'formats'>): Promise<string>;
}

export default RealtimeFetch;
