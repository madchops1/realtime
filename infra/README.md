<h3 align="center">
  <img
    src="https://raw.githubusercontent.com/madchops1/realtime/main/apps/plugin/.claude-plugin/icon.png"
    height="120"
    alt="Realtime Fetch"
  >
</h3>

<div align="center">
  <a href="https://github.com/madchops1/realtime/blob/main/LICENSE">
    <img src="https://img.shields.io/github/license/madchops1/realtime" alt="License">
  </a>
  <a href="https://realtimefetch.com">
    <img src="https://img.shields.io/badge/Visit-realtimefetch.com-1f3cff" alt="Visit realtimefetch.com">
  </a>
  <a href="https://realtimefetch.com/docs">
    <img src="https://img.shields.io/badge/Read-the%20docs-c8ff2e" alt="Read the docs">
  </a>
</div>

---

# **Hosted service infrastructure**

**The AWS stack behind realtimefetch.com.**

Everything realtimefetch.com runs on, in one CloudFormation stack (`RealtimeFetch`, us-east-1). You
do not need any of this to [self-host](../SELF_HOST.md) the scraper.

- `api.realtimefetch.com` → CloudFront → Lambda Function URL → the API in `apps/api`. The Function URL
  only answers requests signed by the distribution, so the API cannot be reached around CloudFront.
  A small Lambda@Edge function (`api-edge.cjs`) prepares each request for signing and
  answers a scrape request that carries no key itself, so those never reach the API. An AWS WAF rule turns away any one address that sends more than 600 requests in a minute.
- DynamoDB table: accounts (API keys are stored as SHA-256 hashes), rate-limit buckets, monthly usage,
  and OAuth clients, codes and tokens (hashed; codes and tokens expire through the table's TTL)
- SQS queue → Lambda → Stripe Billing Meter events (one per billable scrape, de-duplicated by id)
- `realtimefetch.com` → CloudFront → private S3 bucket holding `apps/site`
- Route 53 records for the site, the API and Google Workspace mail (MX, SPF, DKIM, DMARC)

## Deploy

```sh
cd infra
npm install
AWS_PROFILE=default npm run deploy
```

A deploy publishes whatever is in `apps/site` and `apps/api` at that moment. Run `npm run diff`
first to see what will change.

## Secrets

Secrets live in SSM Parameter Store under `/realtimefetch/` and are read by the functions at runtime
(picked up within five minutes, no redeploy).

```sh
# Stripe: creates the meter, price, webhook and portal configuration, then stores the keys.
cd apps/api
STRIPE_SECRET_KEY=sk_live_... AWS_PROFILE=default npm run setup:stripe

```

## Sign in with Google and GitHub

Each provider switches on by itself as soon as both of its values are stored; until then the site
offers API-key sign-in only and signup goes straight to checkout. No redeploy is needed.

1. **Google:** in the [Google Cloud console](https://console.cloud.google.com/apis/credentials) create
   an OAuth client ID of type *Web application* with the authorised redirect URI
   `https://api.realtimefetch.com/auth/google/callback`. The consent screen needs only the `email`
   and `openid` scopes.
2. **GitHub:** under [Developer settings → OAuth Apps](https://github.com/settings/developers) create
   an app with the homepage `https://realtimefetch.com` and the callback URL
   `https://api.realtimefetch.com/auth/github/callback`, then generate a client secret.
3. Store the four values:

```sh
put() { aws ssm put-parameter --profile default --region us-east-1 --type SecureString --overwrite \
  --name "/realtimefetch/$1" --value "$2"; }
put google-client-id     'YOUR_GOOGLE_CLIENT_ID'
put google-client-secret 'YOUR_GOOGLE_CLIENT_SECRET'
put github-client-id     'YOUR_GITHUB_CLIENT_ID'
put github-client-secret 'YOUR_GITHUB_CLIENT_SECRET'
```

## Operations

- **Unbilled usage:** the `UnbilledUsageAlarm` CloudWatch alarm fires when scrapes could not be
  reported to Stripe. Messages wait 14 days in the dead-letter queue and can be redriven once the
  cause is fixed.
- **Limits:** 120 requests per minute and 50,000 scrapes per month per account
  (`RATE_LIMIT_PER_MINUTE`, `MONTHLY_SCRAPE_LIMIT`), and 100 concurrent scrapes overall
  (`MAX_CONCURRENT_SCRAPES` in `stack.ts`).
- **Spend budgets:** the AWS account holds other projects, so the budgets count only resources
  tagged `project=realtimefetch`, a tag the app puts on everything it deploys. That tag has to be
  active as a cost allocation tag: once it shows up in Billing (up to a day after the first deploy
  that adds it), run `aws ce update-cost-allocation-tags-status --cost-allocation-tags-status TagKey=project,Status=Active`.
  Domain registration is not taggable and is not counted. Warnings go to `OPS_EMAIL` at 50%, 80%
  and 100% of $50 a month (`SPEND_ALERT_USD`), and when the forecast passes $50.
- **Spend shutoff:** when Realtime Fetch's actual AWS spend for a month passes $150
  (`SPEND_SHUTOFF_USD` in `stack.ts`), the `SpendPauser` function sets the API's reserved
  concurrency to 0. The API then answers nothing, and the vendors it pays per request are not
  called; the site stays up. A notice goes to the address in `OPS_EMAIL`. AWS updates billing data
  a few times a day, so the pause can come hours after the line is crossed. The API stays paused,
  in later months too, until it is resumed by hand:
  `aws lambda put-function-concurrency --function-name "$(aws cloudformation describe-stacks --stack-name RealtimeFetch --query "Stacks[0].Outputs[?OutputKey=='ApiFunctionName'].OutputValue" --output text)" --reserved-concurrent-executions 100`
  (100 is `MAX_CONCURRENT_SCRAPES`). Do not deploy while it is paused unless you mean to resume it:
  a deploy that updates the API can restore its concurrency.
- **Chromium version:** `playwright-core` and `@sparticuz/chromium` must target the same Chromium
  major version. Upgrade them together.
