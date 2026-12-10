// AWS Lambda entry point for the API (behind a Function URL). Local development uses index.ts instead.
import awsLambdaFastify from '@fastify/aws-lambda';
import { buildApp } from './app.js';
import { restoreAuthorization } from './forwardedAuth.js';

const app = await buildApp({ logger: true });
// The warm browser keeps handles open; without this Lambda would wait for them before responding.
const proxy = awsLambdaFastify(app, { callbackWaitsForEmptyEventLoop: false });
await app.ready();

export const handler: typeof proxy = (event, context) => {
  restoreAuthorization((event as { headers?: Record<string, string | undefined> }).headers);
  return proxy(event, context);
};
