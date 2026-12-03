import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { config } from './config.js';
import { getStore, type Account } from './store.js';

/** One billable scrape, on its way to Stripe. */
export interface UsageEvent {
  customerId: string;
  /** Unique per scrape; Stripe uses it to drop duplicates if the queue redelivers. */
  id: string;
  /** Unix seconds. */
  at: number;
}

export type UsageSink = (event: UsageEvent) => Promise<void>;

let sqs: SQSClient | undefined;

const sqsSink: UsageSink = async (event) => {
  if (!config.usageQueueUrl) return;
  sqs ??= new SQSClient({});
  await sqs.send(new SendMessageCommand({ QueueUrl: config.usageQueueUrl, MessageBody: JSON.stringify(event) }));
};

let sink: UsageSink = sqsSink;

/** Tests only. */
export function setUsageSinkForTest(value: UsageSink | undefined): void {
  sink = value ?? sqsSink;
}

/** Calendar month in UTC, e.g. "2026-12". */
export const currentPeriod = (now = new Date()) => now.toISOString().slice(0, 7);

/** Usage-counter period that holds an account's free scrapes. It never resets. */
export const TRIAL_PERIOD = 'trial';

/**
 * Counts one billable scrape, or with `free` one scrape from the account's free allowance, which is
 * counted but never sent to Stripe.
 *
 * For a billable scrape the queue write is what gets the customer charged, so it is awaited:
 * a Lambda may be frozen the moment the response is sent.
 */
export async function recordBillableScrape(account: Account, id: string, free = false): Promise<void> {
  if (free) {
    await getStore().addUsage(account.customerId, TRIAL_PERIOD, 1);
    return;
  }
  await Promise.all([
    sink({ customerId: account.customerId, id, at: Math.floor(Date.now() / 1000) }),
    getStore().addUsage(account.customerId, currentPeriod(), 1),
  ]);
}
