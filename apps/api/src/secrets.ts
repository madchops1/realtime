import { GetParametersByPathCommand, SSMClient } from '@aws-sdk/client-ssm';
import { config } from './config.js';

export interface Secrets {
  /**
   * Stored parameters this file does not know by name, keyed as stored (for example `some-key`).
   * They belong to deployment-specific extensions. Empty when secrets come from the environment.
   */
  extra?: Record<string, string>;
  stripeSecretKey?: string;
  stripeWebhookSecret?: string;
  stripePriceId?: string;
  /** Customer portal configuration; without it Stripe uses the account's default one. */
  stripePortalConfigId?: string;
  /** OAuth apps for "Continue with Google" and "Continue with GitHub". A provider is offered only when both of its values are set. */
  googleClientId?: string;
  googleClientSecret?: string;
  githubClientId?: string;
  githubClientSecret?: string;
  /** Claude API key for the support responder. */
  anthropicApiKey?: string;
  /** OAuth client and refresh token for the support mailbox (written by `npm run setup:support`). */
  supportGoogleClientId?: string;
  supportGoogleClientSecret?: string;
  supportGoogleRefreshToken?: string;
  /** `send`, `draft` or `off`. Unset or anything else is treated as `draft`. */
  supportMode?: string;
}

const PARAMETER_NAMES: Record<string, Exclude<keyof Secrets, 'extra'>> = {
  'stripe-secret-key': 'stripeSecretKey',
  'stripe-webhook-secret': 'stripeWebhookSecret',
  'stripe-price-id': 'stripePriceId',
  'stripe-portal-config-id': 'stripePortalConfigId',
  'google-client-id': 'googleClientId',
  'google-client-secret': 'googleClientSecret',
  'github-client-id': 'githubClientId',
  'github-client-secret': 'githubClientSecret',
  'anthropic-api-key': 'anthropicApiKey',
  'support-google-client-id': 'supportGoogleClientId',
  'support-google-client-secret': 'supportGoogleClientSecret',
  'support-google-refresh-token': 'supportGoogleRefreshToken',
  'support-mode': 'supportMode',
};

/** Short enough that a newly stored secret is picked up without a redeploy. */
const TTL_MS = 5 * 60_000;

let cached: { at: number; value: Secrets } | undefined;
let override: Secrets | undefined;
let client: SSMClient | undefined;

function fromEnv(): Secrets {
  const env = process.env;
  return {
    stripeSecretKey: env.STRIPE_SECRET_KEY || undefined,
    stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET || undefined,
    stripePriceId: env.STRIPE_PRICE_ID || undefined,
    stripePortalConfigId: env.STRIPE_PORTAL_CONFIG_ID || undefined,
    googleClientId: env.GOOGLE_CLIENT_ID || undefined,
    googleClientSecret: env.GOOGLE_CLIENT_SECRET || undefined,
    githubClientId: env.GITHUB_CLIENT_ID || undefined,
    githubClientSecret: env.GITHUB_CLIENT_SECRET || undefined,
    anthropicApiKey: env.ANTHROPIC_API_KEY || undefined,
    supportGoogleClientId: env.SUPPORT_GOOGLE_CLIENT_ID || undefined,
    supportGoogleClientSecret: env.SUPPORT_GOOGLE_CLIENT_SECRET || undefined,
    supportGoogleRefreshToken: env.SUPPORT_GOOGLE_REFRESH_TOKEN || undefined,
    supportMode: env.SUPPORT_MODE || undefined,
  };
}

async function fromSsm(prefix: string): Promise<Secrets> {
  client ??= new SSMClient({});
  const out: Secrets = {};
  let token: string | undefined;
  do {
    const page = await client.send(
      new GetParametersByPathCommand({ Path: prefix, WithDecryption: true, NextToken: token }),
    );
    for (const p of page.Parameters ?? []) {
      const name = (p.Name ?? '').slice(prefix.length + 1);
      if (!p.Value) continue;
      const field = PARAMETER_NAMES[name];
      if (field) out[field] = p.Value;
      else (out.extra ??= {})[name] = p.Value;
    }
    token = page.NextToken;
  } while (token);
  return out;
}

export async function getSecrets(): Promise<Secrets> {
  if (override) return override;
  if (!config.ssmPrefix) return fromEnv();
  if (cached && Date.now() - cached.at < TTL_MS) return cached.value;
  try {
    cached = { at: Date.now(), value: await fromSsm(config.ssmPrefix) };
  } catch (err) {
    // Keep serving with the last known values rather than failing every request.
    if (!cached) throw err;
  }
  return cached.value;
}

/** Tests only. */
export function setSecretsForTest(value: Secrets | undefined): void {
  override = value;
}
