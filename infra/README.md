# Hosted service infrastructure

Everything realtimefetch.com runs on, in one CloudFormation stack (`RealtimeFetch`, us-east-1). You
do not need any of this to [self-host](../SELF_HOST.md) the scraper.

- `api.realtimefetch.com` → CloudFront → Lambda Function URL → the API in `apps/api`
- DynamoDB table: accounts (API keys are stored as SHA-256 hashes), rate-limit buckets, monthly usage,
  and OAuth clients, codes and tokens (hashed; codes and tokens expire through the table's TTL)
- SQS queue → Lambda → Stripe Billing Meter events (one per billable scrape, de-duplicated by id)
- `realtimefetch.com` → CloudFront → private S3 bucket holding `apps/site`
- Route 53 records for the site, the API and Google Workspace mail (MX, SPF, DKIM, DMARC)
- EventBridge schedule → Lambda that answers mail in the support@ inbox ([Support inbox](#support-inbox))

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

## Support inbox

Every two minutes the `SupportResponder` function reads new mail addressed to support@realtimefetch.com
through the Gmail API and asks Claude what to do with each message, using the live site (docs,
pricing, terms, policies) as its only source of facts. For a sender whose address Google verified
(DMARC pass) it also sees that customer's account status and usage. It can read, label, draft and
send mail; it cannot change accounts, issue refunds or delete mail.

Each message gets one Gmail label:

| Label | Meaning |
| --- | --- |
| `ai-replied` | Answered automatically and marked read. The reply carries `ai-sent`. |
| `ai-drafted` | Draft mode: an answer is in Drafts for you to send. |
| `ai-needs-human` | Left unread for you. In send mode the customer got a short note that a person will reply. |
| `ai-ignored` | Machine-sent mail or spam. Left as it was. |

It hands a thread to a person, and then stays out of it, when the question needs an action or a
decision (lost key, refund, limit increase, data request, abuse report), when it is not sure of the
answer, when the customer asks for a person, when you have replied in the thread yourself, after 3
automatic replies in one thread or 5 to one sender in a day, and when Google could not authenticate
the sender.

### Set up

1. In a Google Cloud project owned by the Workspace organisation, enable the **Gmail API**, set the
   OAuth consent screen's user type to **Internal** (an External app in testing loses its sign-in
   after 7 days) and create an OAuth client of type **Desktop app**.
2. Create a Claude API key at [platform.claude.com](https://platform.claude.com).
3. Run the setup and sign in as support@realtimefetch.com in the browser window it asks you to open:

   ```sh
   cd apps/api
   SUPPORT_GOOGLE_CLIENT_ID=... SUPPORT_GOOGLE_CLIENT_SECRET=... ANTHROPIC_API_KEY=sk-ant-... \
     AWS_PROFILE=default npm run setup:support
   ```

4. Deploy the stack.

It starts in **draft** mode: nothing is sent until you say so. Switch modes at any time (picked up
within five minutes, no redeploy):

```sh
aws ssm put-parameter --profile default --region us-east-1 --type SecureString --overwrite \
  --name /realtimefetch/support-mode --value send    # or draft, or off
```

To watch one pass from your machine before deploying:

```sh
cd apps/api
SSM_PREFIX=/realtimefetch AWS_PROFILE=default AWS_REGION=us-east-1 SITE_URL=https://realtimefetch.com \
  npm run support:once
```

Only unread mail from the last two days is considered, so turning it on does not answer a backlog.
What it decided and why is in the `SupportResponderLogs` log group. The answers follow the site: to
change what it says, change the docs. Its instructions are in `apps/api/src/support/decide.ts`.

## Operations

- **Support responder failing:** the `SupportResponderAlarm` CloudWatch alarm fires when runs keep
  erroring (an expired Google sign-in shows as `invalid_grant`: run `npm run setup:support` again).
  Mail is not lost: it stays unread in the inbox.

- **Unbilled usage:** the `UnbilledUsageAlarm` CloudWatch alarm fires when scrapes could not be
  reported to Stripe. Messages wait 14 days in the dead-letter queue and can be redriven once the
  cause is fixed.
- **Limits:** 120 requests per minute and 50,000 scrapes per month per account
  (`RATE_LIMIT_PER_MINUTE`, `MONTHLY_SCRAPE_LIMIT`), and 100 concurrent scrapes overall
  (`MAX_CONCURRENT_SCRAPES` in `stack.ts`).
- **Chromium version:** `playwright-core` and `@sparticuz/chromium` must target the same Chromium
  major version. Upgrade them together.
