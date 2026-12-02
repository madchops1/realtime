# Examples

Each example scrapes one page and prints its markdown. They use the hosted API by default; set
`REALTIME_API_URL` to point them at a [self-hosted](../SELF_HOST.md) server.

| Example | Run it |
| --- | --- |
| [curl](curl/scrape.sh) | `REALTIME_API_KEY=rt_live_... ./curl/scrape.sh https://example.com` |
| [Node](node/scrape.mjs) | `REALTIME_API_KEY=rt_live_... node node/scrape.mjs https://example.com` |
| [Python](python/scrape.py) | `REALTIME_API_KEY=rt_live_... python python/scrape.py https://example.com` |
