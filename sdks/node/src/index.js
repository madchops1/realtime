// The Realtime Fetch client. No dependencies; uses the fetch built into Node 18+.

export const VERSION = '0.1.0';

const DEFAULT_API_URL = 'https://api.realtimefetch.com';

/**
 * A scrape that did not return a page. `code` is the API's error code, such as
 * UNAUTHORIZED, INVALID_REQUEST, BLOCKED, TIMEOUT, RATE_LIMITED, QUOTA_EXCEEDED or
 * TRIAL_ENDED, and `status` is the HTTP status. When the API could not be reached
 * at all, `code` is CONNECTION_FAILED and `status` is undefined.
 */
export class RealtimeFetchError extends Error {
  constructor(code, message, status, options) {
    super(`${code}: ${message}`, options);
    this.name = 'RealtimeFetchError';
    this.code = code;
    this.detail = message;
    this.status = status;
  }
}

export class RealtimeFetch {
  /**
   * apiKey   Your key. Defaults to the REALTIME_API_KEY environment variable.
   *          A self-hosted server may not need one.
   * apiUrl   Defaults to REALTIME_API_URL, then the hosted API.
   * timeout  Milliseconds to wait for the API to answer.
   */
  constructor({ apiKey, apiUrl, timeout = 70_000 } = {}) {
    const env = typeof process !== 'undefined' ? process.env : {};
    this.apiKey = apiKey ?? env.REALTIME_API_KEY ?? '';
    this.apiUrl = (apiUrl || env.REALTIME_API_URL || DEFAULT_API_URL).replace(/\/+$/, '');
    this.timeout = timeout;
  }

  /** Scrape one page. Options left out use the API's defaults. */
  async scrape(url, options = {}) {
    const body = { url };
    for (const [key, value] of Object.entries(options)) {
      if (value !== undefined && value !== null) body[key] = value;
    }
    return this.#post('/v1/scrape', body);
  }

  /** Scrape one page and return just its markdown. Takes the same options as scrape(). */
  async markdown(url, options = {}) {
    const page = await this.scrape(url, { ...options, formats: ['markdown'] });
    return page.markdown ?? '';
  }

  async #post(path, body) {
    const headers = { 'content-type': 'application/json', 'user-agent': `realtimefetch-node/${VERSION}` };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;

    let res;
    let text;
    try {
      res = await fetch(this.apiUrl + path, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeout),
      });
      text = await res.text();
    } catch (err) {
      const reason = err?.name === 'TimeoutError' ? `no answer in ${this.timeout} ms` : (err?.cause?.message ?? err?.message ?? err);
      throw new RealtimeFetchError('CONNECTION_FAILED', `Could not reach ${this.apiUrl}: ${reason}`, undefined, { cause: err });
    }

    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
    if (payload === null || typeof payload !== 'object') {
      throw new RealtimeFetchError(`HTTP_${res.status}`, `The API answered with HTTP ${res.status} and no JSON.`, res.status);
    }
    if (!payload.success) {
      // Errors come back as JSON too, with a 4xx or 5xx status.
      const error = payload.error ?? {};
      throw new RealtimeFetchError(
        error.code || `HTTP_${res.status}`,
        error.message || `The API answered with HTTP ${res.status}.`,
        res.status,
      );
    }
    return payload.data ?? {};
  }
}

export default RealtimeFetch;
