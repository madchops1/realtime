# Self-hosting Realtime Fetch

The scraper in `apps/api` runs on its own, without accounts or billing. This is the same code the
hosted service at [realtimefetch.com](https://realtimefetch.com) runs; hosted mode adds API keys per
customer, usage metering and Stripe billing on top, and switches on only when `TABLE_NAME` is set.

Self-host when you want to run the scraper on your own machine or network. Use the hosted service
when you would rather not run browsers yourself.

## Requirements

- Node.js 20.9 or newer
- About 500 MB of disk for the headless Chromium build

## Run it

```sh
cd apps/api
npm install
npx playwright-core install chromium-headless-shell
npm run dev          # http://127.0.0.1:3040, no auth
```

Check it:

```sh
curl http://127.0.0.1:3040/v1/scrape \
  -H "content-type: application/json" \
  -d '{"url": "https://example.com"}'
```

For a production-style process, build once and start the compiled server:

```sh
npm run build
REALTIME_API_KEYS=choose-a-long-random-string HOST=0.0.0.0 npm start
```

The server refuses to listen on anything other than loopback unless `REALTIME_API_KEYS` is set: an
unauthenticated scraper on a reachable address is an open proxy.

## Point the plugin at your server

Set these before starting your AI tool:

```sh
export REALTIME_API_URL="http://127.0.0.1:3040"
export REALTIME_API_KEY="choose-a-long-random-string"   # omit if the server has no keys
```

The plugin's link reading uses that key. Its `scrape` tool connects without one, which a self-hosted
server with keys refuses (browser sign-in is part of the hosted service only). If your server has
keys, add the tool yourself with the key in a header:

```sh
claude mcp add --transport http realtime-local http://127.0.0.1:3040/mcp \
  --header "Authorization: Bearer $REALTIME_API_KEY"
```

Pages behind a login work with a self-hosted server too. The local helper reads `REALTIME_API_URL`
and `REALTIME_API_KEY` from the same environment and reports each page read to your server
(`POST /v1/local-read`, empty body). A server without accounts counts nothing. See
[apps/extension](apps/extension/README.md).

The extension ships with the hosted service's public key and reads a page only with a permit signed
by that service. With your own server, load the extension from this repo and set `PERMIT_KEY` in
`apps/extension/permit-key.js` to `null`, which turns the check off. To keep the check, set
`LOCAL_READ_SIGNING_KEY` on your server to an EC P-256 private key (PEM) and put its public key, as
a JWK, in that file.

MCP clients connect to `http://127.0.0.1:3040/mcp`. See the [README](README.md#install-the-plugin)
for the per-tool configuration and replace the hosted URL with yours. Browser sign-in is not
available, so use the [API key form](README.md#use-your-api-key-instead) of each one.

## Configuration

All settings are environment variables. Every one has a default.

| Variable | Default | What it does |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Address to listen on. |
| `PORT` | `3040` | Port to listen on. |
| `REALTIME_API_KEYS` | none | Comma-separated keys that clients must present. Required when `HOST` is not loopback. |
| `RATE_LIMIT_PER_MINUTE` | `120` | Requests per minute, per key (per IP when auth is off). |
| `CACHE_TTL_SECONDS` | `300` | How long a scraped page is served from cache. |
| `CACHE_MAX_ENTRIES` | `500` | Pages kept in the in-memory cache. |
| `BROWSER_CONCURRENCY` | `4` | Headless browser pages open at once. |
| `MAX_BODY_BYTES` | `10485760` | Largest response body that will be read. |
| `DEFAULT_TIMEOUT_MS` | `30000` | Time budget for a scrape that does not set `timeout`. |
| `MAX_TIMEOUT_MS` | `60000` | The most a request may ask for. |
| `USER_AGENT` | a desktop Chrome string | User agent sent to target sites. |
| `ALLOW_PRIVATE_NETWORKS` | `false` | Lets the scraper reach localhost and private ranges. Never enable on a shared deployment. |

## What you do not get when self-hosting

- Customer accounts, per-account limits and the account page
- The hosted service's fallback fetch tier, for pages that plain HTTP and the headless browser cannot read. The scraper has an extension point for one (`apps/api/src/fallback.ts`)
- Browser (OAuth) sign-in (it needs accounts); self-hosted clients send a key in a header
- Usage metering and Stripe billing
- The AWS deployment (Lambda, CloudFront, DynamoDB), which lives in `infra/` and is specific to the hosted service

## Tests

```sh
cd apps/api
npm test
npm run typecheck
```
