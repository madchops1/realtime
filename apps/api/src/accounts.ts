import { createHash, randomBytes } from 'node:crypto';

const KEY_PREFIX = 'rt_live_';

export const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

/** A new API key with the two derived values that are safe to store. */
export function generateKey(): { apiKey: string; keyHash: string; keyPrefix: string } {
  const apiKey = KEY_PREFIX + randomBytes(24).toString('base64url');
  return { apiKey, keyHash: hashKey(apiKey), keyPrefix: `${apiKey.slice(0, 12)}…` };
}
