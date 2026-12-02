import { Agent, fetch } from 'undici';
import { config } from './config.js';
import { assertUrlAllowed, safeLookup } from './ssrf.js';

export interface FetchedPage {
  finalUrl: string;
  status: number;
  contentType: string;
  body: string;
}

export interface FetchOptions {
  timeoutMs: number;
  headers?: Record<string, string>;
}

const MAX_REDIRECTS = 8;

const agent = new Agent({
  connect: { lookup: safeLookup },
  // Pages are scraped once each; long-lived keep-alive sockets only hold memory.
  keepAliveTimeout: 5_000,
});

const defaultHeaders = () => ({
  'user-agent': config.userAgent,
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5',
  'accept-language': 'en-US,en;q=0.9',
});

/** Plain HTTP fetch. Redirects are followed by hand so every hop is re-validated. */
export async function httpFetch(rawUrl: string, opts: FetchOptions): Promise<FetchedPage> {
  let current = assertUrlAllowed(rawUrl);
  const signal = AbortSignal.timeout(opts.timeoutMs);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(current, {
      dispatcher: agent,
      redirect: 'manual',
      signal,
      headers: { ...defaultHeaders(), ...opts.headers },
    });

    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel();
      current = assertUrlAllowed(new URL(location, current));
      continue;
    }

    const contentType = res.headers.get('content-type') ?? '';
    const bytes = await readCapped(res.body, config.maxBodyBytes);
    return {
      finalUrl: current.href,
      status: res.status,
      contentType,
      body: decode(bytes, contentType),
    };
  }
  throw new Error(`Too many redirects (more than ${MAX_REDIRECTS})`);
}

async function readCapped(body: AsyncIterable<Uint8Array> | null, cap: number): Promise<Buffer> {
  if (!body) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of body) {
    total += chunk.byteLength;
    if (total > cap) throw new Error(`Response body is larger than the ${cap} byte limit`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function decode(bytes: Buffer, contentType: string): string {
  const charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  if (charset) {
    try {
      return new TextDecoder(charset).decode(bytes);
    } catch {
      // Unknown label: fall through to UTF-8.
    }
  }
  return new TextDecoder('utf-8').decode(bytes);
}
