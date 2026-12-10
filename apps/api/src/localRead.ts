import { createPrivateKey, randomUUID, sign, type KeyObject } from 'node:crypto';

/**
 * A permit lets the browser extension read one page. The API signs one each time it counts a page
 * read in the customer's own browser; the extension checks the signature against the public key it
 * ships with and refuses to read without a valid, unused permit. So a read cannot be had by editing
 * the local helper, or by calling it directly, without the count having been taken.
 *
 * The permit says nothing about the page or the account: an id, an expiry, and the signature.
 * Format: base64url(JSON payload) + "." + base64url(ECDSA P-256 / SHA-256 signature, r||s).
 */
// A week, so a count taken for a read that the browser then refused is still there for the next page.
export const PERMIT_TTL_SECONDS = 7 * 24 * 60 * 60;

let parsed: { pem: string; key: KeyObject } | undefined;

export function issuePermit(privateKeyPem: string, now = Date.now()): string {
  if (parsed?.pem !== privateKeyPem) parsed = { pem: privateKeyPem, key: createPrivateKey(privateKeyPem) };
  const payload = Buffer.from(
    JSON.stringify({ v: 1, id: randomUUID(), exp: Math.floor(now / 1000) + PERMIT_TTL_SECONDS }),
  ).toString('base64url');
  const signature = sign('sha256', Buffer.from(payload), { key: parsed.key, dsaEncoding: 'ieee-p1363' });
  return `${payload}.${signature.toString('base64url')}`;
}
