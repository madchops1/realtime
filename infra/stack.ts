// Everything Realtime Fetch runs on, in one stack: the scraping API (Lambda behind CloudFront),
// accounts and usage (DynamoDB), billing hand-off (SQS -> Lambda -> Stripe) and the static site.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as cdk from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { NodejsFunction, OutputFormat, type BundlingOptions } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as targets from 'aws-cdk-lib/aws-route53-targets';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as wafv2 from 'aws-cdk-lib/aws-wafv2';
import type { Construct } from 'constructs';

const DOMAIN = 'realtimefetch.com';
const API_DOMAIN = `api.${DOMAIN}`;
/** SSM Parameter Store path holding the service's secrets (Stripe's are written by `npm run setup:stripe`). */
const SSM_PREFIX = '/realtimefetch';
/** Hard ceiling on simultaneous scrapes, and so on what a runaway client can cost. */
const MAX_CONCURRENT_SCRAPES = 100;
/**
 * When Realtime Fetch's actual AWS spend in a month passes this many dollars, the API is paused: its
 * reserved concurrency is set to 0, so it answers nothing and runs up no bills (AWS, or the vendors
 * it pays per request). The site stays up. It stays paused until someone resumes it by hand; see
 * infra/README.md. AWS updates billing data a few times a day, so the pause can come hours late.
 */
const SPEND_SHUTOFF_USD = 150;
/** Monthly Realtime Fetch spend that sends warnings (at half, 80% and all of it, and when the forecast passes it). */
const SPEND_ALERT_USD = 50;
/**
 * The AWS account holds other projects too, so both budgets count only costs carrying this tag,
 * which every resource of this app gets. The tag must be activated as a cost allocation tag in
 * Billing (see infra/README.md); until then the budgets see no cost at all.
 */
const COST_TAG = { key: 'project', value: 'realtimefetch' };
const COST_FILTER = { TagKeyValue: [`user:${COST_TAG.key}$${COST_TAG.value}`] };
/** Where the stack sends the notice that the API was paused. */
const OPS_EMAIL = 'support@realtimefetch.com';
/**
 * Requests one address may send the API in a minute before CloudFront turns it away. Well above the
 * API's own per-key limit (120 a minute), so that several customers behind one address, such as an AI
 * tool's servers, are not caught. AWS WAF checks about every 10 seconds, so this stops a flood that
 * lasts, not the first seconds of one.
 */
const MAX_REQUESTS_PER_ADDRESS_PER_MINUTE = 600;

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

// The hosted service keeps a few extensions outside the open-source repository. When that folder is
// present it can add resources of its own to the stack; without it the stack is the public service.
const hostedInfra = new URL('../apps/api/private/infra.ts', import.meta.url);
const hosted: { addResources(context: Record<string, unknown>): void } | undefined = existsSync(fileURLToPath(hostedInfra))
  ? await import(hostedInfra.href)
  : undefined;

class RealtimeFetchStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: cdk.StackProps) {
    super(scope, id, props);

    const zone = route53.HostedZone.fromLookup(this, 'Zone', { domainName: DOMAIN });
    const certificate = new acm.Certificate(this, 'Certificate', {
      domainName: DOMAIN,
      subjectAlternativeNames: [`www.${DOMAIN}`, API_DOMAIN],
      validation: acm.CertificateValidation.fromDns(zone),
    });

    // ---------- Data ----------
    const table = new dynamodb.Table(this, 'Table', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'ttl',
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      // Customer accounts live here: never delete it with the stack.
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    table.addGlobalSecondaryIndex({
      indexName: 'byKeyHash',
      partitionKey: { name: 'keyHash', type: dynamodb.AttributeType.STRING },
    });

    const usageDeadLetters = new sqs.Queue(this, 'UsageDeadLetters', {
      retentionPeriod: cdk.Duration.days(14),
      enforceSSL: true,
    });
    const usageQueue = new sqs.Queue(this, 'UsageQueue', {
      visibilityTimeout: cdk.Duration.seconds(90),
      retentionPeriod: cdk.Duration.days(14),
      deadLetterQueue: { queue: usageDeadLetters, maxReceiveCount: 8 },
      enforceSSL: true,
    });
    // A message here is a scrape that was delivered but never billed.
    new cloudwatch.Alarm(this, 'UnbilledUsageAlarm', {
      alarmDescription: 'Billable scrapes could not be reported to Stripe and are waiting in the dead-letter queue.',
      metric: usageDeadLetters.metricApproximateNumberOfMessagesVisible({ period: cdk.Duration.minutes(5) }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    // ---------- Functions ----------
    const bundling: BundlingOptions = {
      format: OutputFormat.ESM,
      target: 'node22',
      mainFields: ['module', 'main'],
      // Several bundled dependencies are CommonJS and expect these globals.
      banner: [
        "import { createRequire as __createRequire } from 'node:module';",
        "import { fileURLToPath as __fileURLToPath } from 'node:url';",
        "import { dirname as __pathDirname } from 'node:path';",
        'const require = __createRequire(import.meta.url);',
        'const __filename = __fileURLToPath(import.meta.url);',
        'const __dirname = __pathDirname(__filename);',
      ].join(' '),
    };
    const common = {
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.X86_64,
      depsLockFilePath: path('../apps/api/package-lock.json'),
      projectRoot: path('../apps/api'),
    };
    const readSecrets = new iam.PolicyStatement({
      actions: ['ssm:GetParametersByPath'],
      resources: [this.formatArn({ service: 'ssm', resource: 'parameter', resourceName: SSM_PREFIX.slice(1) })],
    });

    const api = new NodejsFunction(this, 'Api', {
      ...common,
      // The hosted service keeps a few extensions outside the open-source repository. When that
      // folder is present its entry point wraps the public one; without it this deploys the public API.
      entry: existsSync(path('../apps/api/private/lambda.ts'))
        ? path('../apps/api/private/lambda.ts')
        : path('../apps/api/src/lambda.ts'),
      description: 'Realtime Fetch API: scraping, accounts and billing endpoints',
      memorySize: 2048,
      timeout: cdk.Duration.seconds(60),
      reservedConcurrentExecutions: MAX_CONCURRENT_SCRAPES,
      logGroup: new logs.LogGroup(this, 'ApiLogs', { retention: logs.RetentionDays.ONE_MONTH }),
      // Chromium for Lambda and Playwright load files from disk at runtime, so they cannot be bundled.
      bundling: { ...bundling, nodeModules: ['playwright-core', '@sparticuz/chromium'] },
      environment: {
        TABLE_NAME: table.tableName,
        USAGE_QUEUE_URL: usageQueue.queueUrl,
        SSM_PREFIX,
        SITE_URL: `https://${DOMAIN}`,
        // The OAuth issuer: must be the address MCP clients connect to, not the Function URL.
        API_URL: `https://${API_DOMAIN}`,
        DEFAULT_TIMEOUT_MS: '45000',
        MAX_TIMEOUT_MS: '55000',
      },
    });
    table.grantReadWriteData(api);
    usageQueue.grantSendMessages(api);
    api.addToRolePolicy(readSecrets);
    // The operator's finance page reads this account's monthly bill. Cost Explorer has no resource-level permissions.
    api.addToRolePolicy(new iam.PolicyStatement({ actions: ['ce:GetCostAndUsage'], resources: ['*'] }));

    const reporter = new NodejsFunction(this, 'UsageReporter', {
      ...common,
      entry: path('../apps/api/src/usageReporter.ts'),
      description: 'Realtime Fetch: reports billable scrapes to Stripe',
      memorySize: 256,
      timeout: cdk.Duration.seconds(30),
      logGroup: new logs.LogGroup(this, 'UsageReporterLogs', { retention: logs.RetentionDays.ONE_MONTH }),
      bundling,
      environment: { SSM_PREFIX },
    });
    reporter.addToRolePolicy(readSecrets);
    reporter.addEventSource(
      new SqsEventSource(usageQueue, {
        batchSize: 10,
        maxBatchingWindow: cdk.Duration.seconds(5),
        reportBatchItemFailures: true,
      }),
    );

    // ---------- API edge: api.realtimefetch.com ----------
    // A Function URL rather than API Gateway, whose 30 second cap is too short for protected pages.
    // The URL only answers requests signed by the distribution below, so nothing reaches the function
    // (or uses up its concurrency) without going through CloudFront.
    const apiUrl = api.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.AWS_IAM });
    // Signing takes over the Authorization header and needs a hash of the body that CloudFront does
    // not compute. This runs just before signing and takes care of both; see the file's own notes.
    const apiEdge = new cloudfront.experimental.EdgeFunction(this, 'ApiEdge', {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'index.handler',
      code: lambda.Code.fromInline(readFileSync(path('./api-edge.cjs'), 'utf8')),
      description: 'Realtime Fetch API edge: prepares requests for the signed Function URL',
    });
    // Lambda Function URLs rename WWW-Authenticate to x-amzn-remapped-www-authenticate, and edge
    // functions do not run on 4xx responses. MCP clients read the real header on a 401 to find the
    // OAuth sign-in, so CloudFront adds it to every /mcp response (clients ignore it on a 200).
    const mcpAuthHeader = new cloudfront.ResponseHeadersPolicy(this, 'McpAuthHeader', {
      comment: 'Points MCP clients at the OAuth metadata',
      customHeadersBehavior: {
        customHeaders: [
          {
            header: 'WWW-Authenticate',
            value: `Bearer resource_metadata="https://${API_DOMAIN}/.well-known/oauth-protected-resource/mcp"`,
            override: true,
          },
        ],
      },
    });
    const apiBehavior = {
      origin: origins.FunctionUrlOrigin.withOriginAccessControl(apiUrl, { readTimeout: cdk.Duration.seconds(60) }),
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      edgeLambdas: [
        {
          eventType: cloudfront.LambdaEdgeEventType.ORIGIN_REQUEST,
          functionVersion: apiEdge.currentVersion,
          includeBody: true,
        },
      ],
    };
    // Turns a flood from one address away at CloudFront, before it reaches the function.
    const apiFirewall = new wafv2.CfnWebACL(this, 'ApiFirewall', {
      scope: 'CLOUDFRONT',
      description: 'Realtime Fetch API: per-address rate limit',
      defaultAction: { allow: {} },
      visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: 'RealtimeFetchApi', sampledRequestsEnabled: true },
      customResponseBodies: {
        rateLimited: {
          contentType: 'APPLICATION_JSON',
          content: JSON.stringify({
            success: false,
            error: { code: 'RATE_LIMITED', message: 'Too many requests. Slow down and retry shortly.' },
          }),
        },
      },
      rules: [
        {
          name: 'RateLimitPerAddress',
          priority: 0,
          statement: {
            rateBasedStatement: {
              aggregateKeyType: 'IP',
              limit: MAX_REQUESTS_PER_ADDRESS_PER_MINUTE,
              evaluationWindowSec: 60,
            },
          },
          action: {
            block: {
              customResponse: {
                responseCode: 429,
                customResponseBodyKey: 'rateLimited',
                responseHeaders: [{ name: 'Retry-After', value: '60' }],
              },
            },
          },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: 'RealtimeFetchApiRateLimited', sampledRequestsEnabled: true },
        },
      ],
    });
    const apiDistribution = new cloudfront.Distribution(this, 'ApiDistribution', {
      comment: 'Realtime Fetch API',
      webAclId: apiFirewall.attrArn,
      domainNames: [API_DOMAIN],
      certificate,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      defaultBehavior: apiBehavior,
      additionalBehaviors: { '/mcp': { ...apiBehavior, responseHeadersPolicy: mcpAuthHeader } },
    });
    new route53.ARecord(this, 'ApiAlias', {
      zone,
      recordName: API_DOMAIN,
      target: route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(apiDistribution)),
    });
    new route53.AaaaRecord(this, 'ApiAliasV6', {
      zone,
      recordName: API_DOMAIN,
      target: route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(apiDistribution)),
    });

    // ---------- Site: realtimefetch.com ----------
    const siteBucket = new s3.Bucket(this, 'SiteBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    // Sends www to the bare domain and maps clean URLs (/docs) onto files (/docs.html).
    const rewrite = new cloudfront.Function(this, 'SiteRewrite', {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(`
function handler(event) {
  var request = event.request;
  var host = request.headers.host ? request.headers.host.value : '';
  if (host.indexOf('www.') === 0) {
    return { statusCode: 301, statusDescription: 'Moved Permanently', headers: { location: { value: 'https://${DOMAIN}' + request.uri } } };
  }
  var uri = request.uri;
  if (uri.charAt(uri.length - 1) === '/') request.uri = uri + 'index.html';
  else if (uri.lastIndexOf('.') <= uri.lastIndexOf('/')) request.uri = uri + '.html';
  return request;
}`),
    });
    const siteDistribution = new cloudfront.Distribution(this, 'SiteDistribution', {
      comment: 'Realtime Fetch site',
      domainNames: [DOMAIN, `www.${DOMAIN}`],
      certificate,
      defaultRootObject: 'index.html',
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(siteBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
        functionAssociations: [{ function: rewrite, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      },
      // The private bucket answers 403 for a missing object.
      errorResponses: [403, 404].map((httpStatus) => ({
        httpStatus,
        responseHttpStatus: 404,
        responsePagePath: '/404.html',
        ttl: cdk.Duration.minutes(5),
      })),
    });
    for (const recordName of [DOMAIN, `www.${DOMAIN}`]) {
      const target = route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(siteDistribution));
      new route53.ARecord(this, `SiteAlias-${recordName}`, { zone, recordName, target });
      new route53.AaaaRecord(this, `SiteAliasV6-${recordName}`, { zone, recordName, target });
    }
    // Email for support@ is hosted on Google Workspace. Route 53 allows one TXT
    // record set per name, so the SPF policy and Google's domain verification
    // token (from the Workspace setup wizard) have to live in the same record.
    const googleSiteVerification = 'google-site-verification=3MQdpluL2qF5t-0SjJcD4MZ6r7VU5YrilkjgtxnbGpA';
    // A second token, from Search Console: proves the domain to the Google account that owns
    // the Cloud project, which Google's OAuth brand verification requires.
    const searchConsoleVerification = 'google-site-verification=NuNr3vqtknhgb6d6L2OmFj8A9S0b5iGCehEJX7jbHnk';
    // Both records were first created by hand in Route 53 (same values, TTL 1800),
    // so deleteExisting lets the first deploy take them over instead of failing.
    new route53.MxRecord(this, 'GoogleWorkspaceMx', {
      zone,
      deleteExisting: true,
      values: [{ priority: 1, hostName: 'smtp.google.com' }],
    });
    new route53.TxtRecord(this, 'ApexTxt', {
      zone,
      deleteExisting: true,
      values: ['v=spf1 include:_spf.google.com ~all', googleSiteVerification, searchConsoleVerification],
    });

    new route53.TxtRecord(this, 'GoogleDkim', {
      zone,
      recordName: 'google._domainkey',
      deleteExisting: true,
      values: ['v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA1ytIskp6mESHwhJZYUFnK0FbschJH9/OYWZoUzOWX+1pJlfkOutZgoN53bFe+UDQ+G91R9NjChCrbHZGIB0leDiakP5YU4C4NDGFL1/QTRAnn9A4e2ONmDRhOkYQ8i2V+dyJEQ/XaxHhM8YNw6kwW9dnkqDCZkuGZGbMTumAy3ri5K0J3XsGVCP12xiklB4ozx2+5m1nLBdhina8SIL9WL1uDIc1AB542T6RhsVghpYusqQura27YF/pRNfdhmCs3gWCtFXpVyJbXq0+uzH5tH6rzu0d/tLfmhYncrtmBmU8x1Lt6BCBH/C2GwIreICYH69wl4GTaeGI7bVImJw97wIDAQAB'],
    });
    // Monitoring-only policy; tighten to quarantine/reject once DKIM is confirmed passing.
    new route53.TxtRecord(this, 'Dmarc', {
      zone,
      recordName: '_dmarc',
      deleteExisting: true,
      values: ['v=DMARC1; p=none'],
    });

    new s3deploy.BucketDeployment(this, 'SiteDeployment', {
      // The operator pages live with the private hosted extensions and are added when that folder exists.
      sources: [
        s3deploy.Source.asset(path('../apps/site')),
        ...(existsSync(path('../apps/api/private/site')) ? [s3deploy.Source.asset(path('../apps/api/private/site'))] : []),
      ],
      destinationBucket: siteBucket,
      distribution: siteDistribution,
      distributionPaths: ['/*'],
    });

    hosted?.addResources({
      stack: this,
      stackModuleUrl: import.meta.url,
      domain: DOMAIN,
      ssmPrefix: SSM_PREFIX,
      table,
      api,
      common,
      bundling,
      readSecrets,
    });

    // ---------- Spend shutoff ----------
    const spendShutoff = new sns.Topic(this, 'SpendShutoffTopic', { displayName: 'Realtime Fetch API paused for spend' });
    spendShutoff.addToResourcePolicy(
      new iam.PolicyStatement({
        principals: [new iam.ServicePrincipal('budgets.amazonaws.com')],
        actions: ['sns:Publish'],
        resources: [spendShutoff.topicArn],
        conditions: { StringEquals: { 'aws:SourceAccount': this.account } },
      }),
    );
    spendShutoff.addSubscription(new subscriptions.EmailSubscription(OPS_EMAIL));
    const pauser = new lambda.Function(this, 'SpendPauser', {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'index.handler',
      description: 'Pauses the Realtime Fetch API (reserved concurrency 0) when the monthly spend shutoff is reached',
      timeout: cdk.Duration.seconds(30),
      environment: { API_FUNCTION: api.functionName },
      logGroup: new logs.LogGroup(this, 'SpendPauserLogs', { retention: logs.RetentionDays.ONE_YEAR }),
      code: lambda.Code.fromInline(`
const { LambdaClient, PutFunctionConcurrencyCommand } = require('@aws-sdk/client-lambda');
exports.handler = async (event) => {
  await new LambdaClient({}).send(new PutFunctionConcurrencyCommand({ FunctionName: process.env.API_FUNCTION, ReservedConcurrentExecutions: 0 }));
  console.log('Paused ' + process.env.API_FUNCTION + ' for spend', JSON.stringify(event));
};`),
    });
    pauser.addToRolePolicy(new iam.PolicyStatement({ actions: ['lambda:PutFunctionConcurrency'], resources: [api.functionArn] }));
    spendShutoff.addSubscription(new subscriptions.LambdaSubscription(pauser));
    new budgets.CfnBudget(this, 'SpendShutoffBudget', {
      budget: {
        budgetName: 'Realtime Fetch API shutoff',
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: SPEND_SHUTOFF_USD, unit: 'USD' },
        costFilters: COST_FILTER,
      },
      notificationsWithSubscribers: [
        {
          notification: { notificationType: 'ACTUAL', comparisonOperator: 'GREATER_THAN', threshold: 100, thresholdType: 'PERCENTAGE' },
          subscribers: [{ subscriptionType: 'SNS', address: spendShutoff.topicArn }],
        },
      ],
    });
    const warn = (notificationType: string, threshold: number) => ({
      notification: { notificationType, comparisonOperator: 'GREATER_THAN', threshold, thresholdType: 'PERCENTAGE' },
      subscribers: [{ subscriptionType: 'EMAIL', address: OPS_EMAIL }],
    });
    new budgets.CfnBudget(this, 'SpendAlertBudget', {
      budget: {
        budgetName: 'Realtime Fetch monthly spend',
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: SPEND_ALERT_USD, unit: 'USD' },
        costFilters: COST_FILTER,
      },
      notificationsWithSubscribers: [warn('ACTUAL', 50), warn('ACTUAL', 80), warn('ACTUAL', 100), warn('FORECASTED', 100)],
    });

    new cdk.CfnOutput(this, 'SiteUrl', { value: `https://${DOMAIN}` });
    new cdk.CfnOutput(this, 'ApiUrl', { value: `https://${API_DOMAIN}` });
    new cdk.CfnOutput(this, 'ApiFunctionName', { value: api.functionName });
    new cdk.CfnOutput(this, 'SpendPauserName', { value: pauser.functionName });
    new cdk.CfnOutput(this, 'TableName', { value: table.tableName });
  }
}

const app = new cdk.App();
cdk.Tags.of(app).add(COST_TAG.key, COST_TAG.value);
new RealtimeFetchStack(app, 'RealtimeFetch', {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: 'us-east-1' },
  description: 'Realtime Fetch: scraping API, billing pipeline and site',
});
