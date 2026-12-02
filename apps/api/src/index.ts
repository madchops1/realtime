import { buildApp } from './app.js';
import { closeBrowser } from './browser.js';
import { config, isLoopbackHost } from './config.js';

if (config.apiKeys.length === 0 && !isLoopbackHost(config.host)) {
  // An unauthenticated scraper on a reachable address is an open proxy.
  console.error(
    `Refusing to listen on ${config.host} without API keys. Set REALTIME_API_KEYS, or bind HOST=127.0.0.1 for local use.`,
  );
  process.exit(1);
}

const app = await buildApp({ logger: true });

const shutdown = async () => {
  await app.close().catch(() => {});
  await closeBrowser();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ host: config.host, port: config.port });
if (config.apiKeys.length === 0) app.log.warn('Auth is disabled (no REALTIME_API_KEYS); listening on loopback only.');
