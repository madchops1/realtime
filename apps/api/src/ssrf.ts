import dns from 'node:dns';
import net from 'node:net';
import ipaddr from 'ipaddr.js';
import { config } from './config.js';

/** The target URL is one this service refuses to fetch. */
export class BlockedUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BlockedUrlError';
  }
}

/** True only for globally routable addresses (no loopback, private, link-local, CGNAT, metadata, ...). */
export function isPublicIp(ip: string): boolean {
  if (!ipaddr.isValid(ip)) return false;
  // process() unwraps IPv4-mapped IPv6 (::ffff:127.0.0.1) before the range check.
  return ipaddr.process(ip).range() === 'unicast';
}

/**
 * Static checks on a URL: scheme, credentials, IP literals, obviously internal names.
 * DNS-based checks happen at connect time in `safeLookup`.
 */
export function assertUrlAllowed(raw: string | URL): URL {
  let url: URL;
  try {
    url = typeof raw === 'string' ? new URL(raw) : raw;
  } catch {
    throw new BlockedUrlError(`Not a valid URL: ${String(raw).slice(0, 200)}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BlockedUrlError(`Only http and https URLs can be scraped (got ${url.protocol})`);
  }
  if (url.username || url.password) {
    throw new BlockedUrlError('URLs with embedded credentials are not allowed');
  }
  if (config.allowPrivateNetworks) return url;

  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIP(host)) {
    if (!isPublicIp(host)) throw new BlockedUrlError(`Address ${host} is not publicly routable`);
    return url;
  }
  const internalName =
    !host.includes('.') ||
    host === 'localhost' ||
    ['.localhost', '.local', '.internal', '.lan', '.home.arpa'].some((s) => host.endsWith(s));
  if (internalName) throw new BlockedUrlError(`Host ${host} is not a public hostname`);
  return url;
}

/**
 * DNS lookup for outgoing sockets that rejects any name resolving to a non-public address.
 * Because it runs at connect time it also covers redirects and DNS rebinding.
 */
export const safeLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    const cb = callback as (e: Error | null, a?: unknown, f?: number) => void;
    if (err) return cb(err);
    const list = addresses as dns.LookupAddress[];
    if (list.length === 0) return cb(new Error(`No addresses found for ${hostname}`));
    if (!config.allowPrivateNetworks) {
      const bad = list.find((a) => !isPublicIp(a.address));
      if (bad) {
        return cb(new BlockedUrlError(`Host ${hostname} resolves to non-public address ${bad.address}`));
      }
    }
    if ((options as dns.LookupOptions).all) return cb(null, list);
    return cb(null, list[0].address, list[0].family);
  });
};

/** Promise form of the lookup check, for callers that do not own the socket (the browser). */
export async function assertHostResolvesPublic(hostname: string): Promise<void> {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (config.allowPrivateNetworks || net.isIP(host)) return; // IP literals are checked by assertUrlAllowed
  const list = await dns.promises.lookup(host, { all: true });
  const bad = list.find((a) => !isPublicIp(a.address));
  if (bad) throw new BlockedUrlError(`Host ${host} resolves to non-public address ${bad.address}`);
}

/** Finds a BlockedUrlError anywhere in an error's cause chain (fetch wraps socket errors). */
export function findBlockedError(err: unknown): BlockedUrlError | undefined {
  for (let e: unknown = err, i = 0; e && i < 6; e = (e as { cause?: unknown }).cause, i++) {
    if (e instanceof BlockedUrlError) return e;
  }
  return undefined;
}
