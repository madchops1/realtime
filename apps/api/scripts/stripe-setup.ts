// One-time Stripe setup. Creates the usage meter, the $0.01-per-scrape price, the webhook endpoint
// and the customer portal configuration, then stores everything the API needs in SSM Parameter Store.
// Safe to re-run: existing objects are reused (the webhook endpoint is replaced to obtain a fresh secret).
//
//   STRIPE_SECRET_KEY=sk_live_... AWS_PROFILE=default npm run setup:stripe
//
import { PutParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import Stripe from 'stripe';

const secretKey = process.env.STRIPE_SECRET_KEY;
if (!secretKey) {
  console.error('Set STRIPE_SECRET_KEY (from https://dashboard.stripe.com/apikeys) and run again.');
  process.exit(1);
}
const apiUrl = (process.env.API_URL ?? 'https://api.realtimefetch.com').replace(/\/+$/, '');
const siteUrl = (process.env.SITE_URL ?? 'https://realtimefetch.com').replace(/\/+$/, '');
const ssmPrefix = (process.env.SSM_PREFIX ?? '/realtimefetch').replace(/\/+$/, '');
const eventName = process.env.STRIPE_METER_EVENT ?? 'scrape';
const PRICE_LOOKUP_KEY = 'realtimefetch_scrape_v1';

const stripe = new Stripe(secretKey);
const ssm = new SSMClient({ region: process.env.AWS_REGION ?? 'us-east-1' });

async function findMeter() {
  for await (const meter of stripe.billing.meters.list({ status: 'active', limit: 100 })) {
    if (meter.event_name === eventName) return meter;
  }
  return undefined;
}

const meter =
  (await findMeter()) ??
  (await stripe.billing.meters.create({
    display_name: 'Scrapes',
    event_name: eventName,
    default_aggregation: { formula: 'sum' },
    customer_mapping: { type: 'by_id', event_payload_key: 'stripe_customer_id' },
    value_settings: { event_payload_key: 'value' },
  }));
console.log(`meter      ${meter.id} (${meter.event_name})`);

const existingPrice = (await stripe.prices.list({ lookup_keys: [PRICE_LOOKUP_KEY], active: true, limit: 1 })).data[0];
const price =
  existingPrice ??
  (await stripe.prices.create({
    currency: 'usd',
    unit_amount: 1, // one cent per scrape
    billing_scheme: 'per_unit',
    recurring: { interval: 'month', usage_type: 'metered', meter: meter.id },
    product_data: { name: 'Realtime Fetch scrapes', unit_label: 'scrape' },
    lookup_key: PRICE_LOOKUP_KEY,
    nickname: 'Pay per scrape',
  }));
console.log(`price      ${price.id} ($0.01 per scrape, billed monthly)`);

const webhookUrl = `${apiUrl}/v1/billing/webhook`;
for await (const endpoint of stripe.webhookEndpoints.list({ limit: 100 })) {
  if (endpoint.url === webhookUrl) await stripe.webhookEndpoints.del(endpoint.id);
}
const webhook = await stripe.webhookEndpoints.create({
  url: webhookUrl,
  enabled_events: ['customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted'],
  description: 'Realtime Fetch: subscription status',
});
console.log(`webhook    ${webhook.id} -> ${webhookUrl}`);

const portal = await stripe.billingPortal.configurations.create({
  business_profile: {
    headline: 'Realtime Fetch billing',
    privacy_policy_url: `${siteUrl}/privacy`,
    terms_of_service_url: `${siteUrl}/terms`,
  },
  features: {
    payment_method_update: { enabled: true },
    invoice_history: { enabled: true },
    customer_update: { enabled: true, allowed_updates: ['email', 'address', 'tax_id'] },
    subscription_cancel: { enabled: true, mode: 'at_period_end' },
  },
  default_return_url: `${siteUrl}/account`,
});
console.log(`portal     ${portal.id}`);

const parameters: Record<string, string> = {
  'stripe-secret-key': secretKey,
  'stripe-webhook-secret': webhook.secret!,
  'stripe-price-id': price.id,
  'stripe-portal-config-id': portal.id,
};
for (const [name, value] of Object.entries(parameters)) {
  await ssm.send(
    new PutParameterCommand({ Name: `${ssmPrefix}/${name}`, Value: value, Type: 'SecureString', Overwrite: true }),
  );
}
console.log(`\nStored ${Object.keys(parameters).length} parameters under ${ssmPrefix}/ in SSM.`);
console.log('The API picks them up within 5 minutes; no redeploy needed.');
console.log(/^(sk|rk)_test_/.test(secretKey) ? 'This was a TEST mode key: no real charges will be made.' : 'This was a LIVE mode key.');
