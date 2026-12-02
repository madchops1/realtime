// AWS Lambda entry point: reads billable scrapes from the usage queue and reports them to Stripe.
import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { stripeFor } from './billing.js';
import { config } from './config.js';
import { getSecrets } from './secrets.js';
import type { UsageEvent } from './usage.js';

export const handler = async (event: SQSEvent): Promise<SQSBatchResponse> => {
  const { stripeSecretKey } = await getSecrets();
  // Without a key nothing can be reported: fail the whole batch so the queue keeps it for a retry.
  if (!stripeSecretKey) throw new Error('Stripe secret key is not configured');
  const stripe = stripeFor(stripeSecretKey);

  const failures: SQSBatchResponse['batchItemFailures'] = [];
  await Promise.all(
    event.Records.map(async (record) => {
      try {
        const usage = JSON.parse(record.body) as UsageEvent;
        await stripe.billing.meterEvents.create({
          event_name: config.meterEventName,
          payload: { stripe_customer_id: usage.customerId, value: '1' },
          // Stripe drops repeats of an identifier, so a redelivered message is not billed twice.
          identifier: usage.id,
          timestamp: usage.at,
        });
      } catch (err) {
        console.error('failed to report usage', record.messageId, err);
        failures.push({ itemIdentifier: record.messageId });
      }
    }),
  );
  return { batchItemFailures: failures };
};
