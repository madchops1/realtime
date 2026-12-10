import type { FastifyInstance, FastifyReply } from 'fastify';
import Stripe from 'stripe';
import { generateKey, hashKey } from './accounts.js';
import { config } from './config.js';
import {
  accountOf,
  configuredProviders,
  fromOwnPage,
  identityFor,
  linkIdentity,
  siteOrigins,
  sourceOfIdentity,
  type Identity,
} from './login.js';
import { getSecrets } from './secrets.js';
import { getStore, type Account, type AccountStatus } from './store.js';
import { currentPeriod, TRIAL_PERIOD } from './usage.js';

/** The slice of the Stripe SDK this service uses; tests substitute a fake. */
export type StripeLike = Pick<Stripe, 'checkout' | 'billingPortal' | 'customers' | 'subscriptions' | 'webhooks'>;

let stripeOverride: StripeLike | undefined;
let stripeClient: { key: string; client: Stripe } | undefined;

/** Tests only. */
export function setStripeForTest(value: StripeLike | undefined): void {
  stripeOverride = value;
}

export function stripeFor(secretKey: string): Stripe {
  if (stripeClient?.key !== secretKey) stripeClient = { key: secretKey, client: new Stripe(secretKey) };
  return stripeClient.client;
}

const fail = (reply: FastifyReply, status: number, code: string, message: string) =>
  reply.code(status).send({ success: false, error: { code, message } });

const unavailable = (reply: FastifyReply) =>
  fail(reply, 503, 'BILLING_UNAVAILABLE', 'Billing is not configured yet. Please try again later.');

/** Stripe subscription status, reduced to what decides whether a key may scrape. */
export function toAccountStatus(status: string): AccountStatus {
  if (status === 'active' || status === 'trialing') return 'active';
  if (status === 'canceled' || status === 'incomplete_expired' || status === 'paused') return 'canceled';
  return 'past_due'; // past_due, unpaid, incomplete
}

const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === 'string' ? value : value?.id;

/** Unauthenticated routes can be scripted, so they get a tight per-address limit. */
const publicLimit = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };

/**
 * Gives a signed-in person an account with the free allowance and no card. Returns the new account
 * and its API key, the account they already had (no key: it cannot be shown again), or undefined
 * when the trial is off or billing is not set up.
 */
export async function startTrial(identity: Identity): Promise<{ account: Account; apiKey?: string } | undefined> {
  const existing = await accountOf(identity);
  if (existing) return { account: existing };
  const secrets = await getSecrets();
  if (config.trialScrapes <= 0 || !secrets.stripeSecretKey) return undefined;
  const stripe = stripeOverride ?? stripeFor(secrets.stripeSecretKey);
  // The account is keyed by its Stripe customer, so the customer comes first; the card comes later.
  // The idempotency key makes two sign-ups racing for one identity end up with one customer.
  const customer = await stripe.customers.create(
    { email: identity.email, metadata: { identity: identity.id } },
    { idempotencyKey: `trial-${identity.id}` },
  );
  const key = generateKey();
  const account: Account = {
    customerId: customer.id,
    email: identity.email,
    keyHash: key.keyHash,
    keyPrefix: key.keyPrefix,
    status: 'trial',
    freeScrapes: config.trialScrapes,
    createdAt: new Date().toISOString(),
    ...(identity.source ? { source: identity.source } : {}),
  };
  const created = await getStore().createAccount(account);
  await linkIdentity(identity.id, customer.id);
  if (created) return { account, apiKey: key.apiKey };
  const winner = await getStore().getAccount(customer.id);
  return winner && { account: winner };
}

/**
 * A Stripe Checkout page that puts a card on file for the pay-per-scrape plan. For a signed-in
 * person it carries their identity, so the account it creates is theirs. For an account that
 * already exists (a trial, or one that was cancelled) the card goes on that account's customer.
 * Undefined: billing is not set up.
 */
export async function createCheckoutUrl(identity?: Identity, account?: Account): Promise<string | undefined> {
  const secrets = await getSecrets();
  if (!secrets.stripeSecretKey || !secrets.stripePriceId) return undefined;
  const stripe = stripeOverride ?? stripeFor(secrets.stripeSecretKey);
  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    // A metered price takes no quantity: the amount comes from reported usage.
    line_items: [{ price: secrets.stripePriceId }],
    success_url: `${config.siteUrl}/${account ? 'account' : 'welcome'}?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${config.siteUrl}/${account ? 'account' : '#pricing'}`,
    ...(account
      ? { customer: account.customerId }
      : identity
        ? { customer_email: identity.email, client_reference_id: identity.id }
        : {}),
  });
  return session.url ?? undefined;
}

export function registerBillingRoutes(app: FastifyInstance): void {
  // Puts a card on file: for a new customer, or for an account on its free allowance or one that was
  // cancelled. Once a sign-in provider is set up, signup begins with signing in.
  app.post('/v1/billing/checkout', publicLimit, async (req, reply) => {
    const identity = await identityFor(req);
    const bearer = /^bearer\s+(.+)$/i.exec(req.headers.authorization ?? '')?.[1]?.trim();
    const account = bearer ? await getStore().getByKeyHash(hashKey(bearer)) : await accountOf(identity);
    if (!identity && !account && (await configuredProviders()).length > 0) {
      return fail(reply, 401, 'SIGN_IN_REQUIRED', 'Sign in with Google or GitHub to create your account.');
    }
    if (account && account.status !== 'trial' && account.status !== 'canceled') {
      return { success: true, data: { url: `${config.siteUrl}/account` } };
    }
    const url = await createCheckoutUrl(identity, account);
    if (!url) return unavailable(reply);
    return { success: true, data: { url } };
  });

  // Starts the free allowance for the signed-in person. The API key is in the answer once only.
  app.post('/v1/billing/trial', publicLimit, async (req, reply) => {
    const identity = await identityFor(req);
    if (!identity || !fromOwnPage(req, siteOrigins())) return fail(reply, 401, 'SIGN_IN_REQUIRED', 'Sign in first.');
    const trial = await startTrial(identity);
    if (!trial) return unavailable(reply);
    return {
      success: true,
      data: { apiKey: trial.apiKey, keyPrefix: trial.account.keyPrefix, freeScrapes: trial.account.freeScrapes ?? 0 },
    };
  });

  // Called by the page Stripe returns the customer to. Issues the API key, once.
  app.get('/v1/billing/session', publicLimit, async (req, reply) => {
    const sessionId = (req.query as { session_id?: string }).session_id ?? '';
    if (!/^cs_[A-Za-z0-9_]{10,200}$/.test(sessionId)) {
      return fail(reply, 400, 'INVALID_REQUEST', 'session_id is missing or malformed');
    }
    const secrets = await getSecrets();
    if (!secrets.stripeSecretKey) return unavailable(reply);
    const stripe = stripeOverride ?? stripeFor(secrets.stripeSecretKey);

    let session: Stripe.Checkout.Session;
    try {
      session = await stripe.checkout.sessions.retrieve(sessionId, { expand: ['subscription'] });
    } catch {
      return fail(reply, 404, 'NOT_FOUND', 'Checkout session not found');
    }
    const customerId = idOf(session.customer);
    if (session.status !== 'complete' || session.mode !== 'subscription' || !customerId) {
      return fail(reply, 409, 'CHECKOUT_INCOMPLETE', 'This checkout has not been completed');
    }

    const subscription = typeof session.subscription === 'object' ? session.subscription : null;
    const email = session.customer_details?.email ?? session.customer_email ?? '';
    const key = generateKey();
    // A checkout started by a signed-in person: the account is theirs, and so is where they came from.
    const source = session.client_reference_id ? await sourceOfIdentity(session.client_reference_id) : undefined;
    const created = await getStore().createAccount({
      customerId,
      email,
      keyHash: key.keyHash,
      keyPrefix: key.keyPrefix,
      status: subscription ? toAccountStatus(subscription.status) : 'active',
      subscriptionId: idOf(session.subscription),
      createdAt: new Date().toISOString(),
      ...(source ? { source } : {}),
    });
    if (session.client_reference_id) await linkIdentity(session.client_reference_id, customerId);
    if (created) {
      return { success: true, data: { apiKey: key.apiKey, keyPrefix: key.keyPrefix, email, alreadyIssued: false } };
    }
    // Reloading the page must not hand the key out again: only its prefix is known from here on.
    const existing = await getStore().getAccount(customerId);
    // A trial or cancelled account that has just added a card: scraping resumes without waiting for the webhook.
    if (existing && subscription && (existing.status === 'trial' || existing.status === 'canceled')) {
      await getStore().setStatus(customerId, toAccountStatus(subscription.status));
    }
    return {
      success: true,
      data: { keyPrefix: existing?.keyPrefix ?? '', email: existing?.email ?? email, alreadyIssued: true },
    };
  });

  // Stripe tells us when a subscription lapses, recovers or ends.
  app.post('/v1/billing/webhook', async (req, reply) => {
    const secrets = await getSecrets();
    if (!secrets.stripeSecretKey || !secrets.stripeWebhookSecret) return unavailable(reply);
    const stripe = stripeOverride ?? stripeFor(secrets.stripeSecretKey);
    let event: Stripe.Event;
    try {
      event = stripe.webhooks.constructEvent(
        req.rawBody ?? Buffer.alloc(0),
        String(req.headers['stripe-signature'] ?? ''),
        secrets.stripeWebhookSecret,
      );
    } catch {
      return fail(reply, 400, 'INVALID_SIGNATURE', 'Webhook signature verification failed');
    }
    if (
      event.type === 'customer.subscription.created' ||
      event.type === 'customer.subscription.updated' ||
      event.type === 'customer.subscription.deleted'
    ) {
      const subscription = event.data.object;
      const customerId = idOf(subscription.customer);
      const status = event.type === 'customer.subscription.deleted' ? 'canceled' : toAccountStatus(subscription.status);
      if (customerId) await getStore().setStatus(customerId, status);
    }
    return { received: true };
  });

  app.get('/v1/account', async (req) => {
    const account = req.account!;
    const period = currentPeriod();
    const [scrapes, freeUsed] = await Promise.all([
      getStore().getUsage(account.customerId, period),
      account.freeScrapes ? getStore().getUsage(account.customerId, TRIAL_PERIOD) : 0,
    ]);
    return {
      success: true,
      data: {
        email: account.email,
        keyPrefix: account.keyPrefix,
        status: account.status,
        usage: { period, scrapes, estimatedCostUsd: Math.round(scrapes * config.pricePerScrapeUsd * 100) / 100 },
        // Present for an account that began on the free allowance.
        ...(account.freeScrapes
          ? { freeScrapes: { granted: account.freeScrapes, used: Math.min(freeUsed, account.freeScrapes) } }
          : {}),
        pricePerScrapeUsd: config.pricePerScrapeUsd,
        monthlyScrapeLimit: account.monthlyScrapeLimit ?? config.monthlyScrapeLimit,
        rateLimitPerMinute: account.status === 'trial' ? config.trialRateLimitPerMinute : config.rateLimitPerMinute,
      },
    };
  });

  app.post('/v1/account/rotate-key', async (req) => {
    const key = generateKey();
    await getStore().setKey(req.account!.customerId, key.keyHash, key.keyPrefix);
    return { success: true, data: { apiKey: key.apiKey, keyPrefix: key.keyPrefix } };
  });

  // Stripe's hosted page for updating the card, seeing invoices and cancelling.
  app.post('/v1/billing/portal', async (req, reply) => {
    const secrets = await getSecrets();
    if (!secrets.stripeSecretKey) return unavailable(reply);
    const stripe = stripeOverride ?? stripeFor(secrets.stripeSecretKey);
    const session = await stripe.billingPortal.sessions.create({
      customer: req.account!.customerId,
      return_url: `${config.siteUrl}/account`,
      ...(secrets.stripePortalConfigId ? { configuration: secrets.stripePortalConfigId } : {}),
    });
    return { success: true, data: { url: session.url } };
  });
}
