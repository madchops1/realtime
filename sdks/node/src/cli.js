#!/usr/bin/env node
// Command line: `realtimefetch https://example.com` prints the page's markdown.
import { RealtimeFetch, RealtimeFetchError } from './index.js';

const args = process.argv.slice(2);
if (args.length !== 1 || args[0] === '-h' || args[0] === '--help') {
  console.error('usage: realtimefetch URL   (set REALTIME_API_KEY first)');
  process.exit(1);
}
try {
  console.log(await new RealtimeFetch().markdown(args[0]));
} catch (err) {
  if (!(err instanceof RealtimeFetchError)) throw err;
  console.error(err.message);
  process.exit(1);
}
