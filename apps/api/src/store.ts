import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { config } from './config.js';

/** `trial`: no card on file yet, scraping on the free allowance only. */
export type AccountStatus = 'trial' | 'active' | 'past_due' | 'canceled';

/**
 * How a person first reached the service, kept so the operator can tell which links bring signups.
 * The tags are the `utm_*` values of the link they arrived by; every value is a short plain token.
 */
export interface SignupSource {
  /** Where the first sign-in began: on the site, or on the page an AI tool opened to connect. */
  entry: 'site' | 'tool';
  source?: string;
  medium?: string;
  campaign?: string;
  content?: string;
  /** Host of the page that linked to the site. */
  referrer?: string;
}

export interface Account {
  /** Stripe customer id; the account's identity everywhere. */
  customerId: string;
  email: string;
  /** SHA-256 of the API key. The key itself is never stored. */
  keyHash: string;
  /** Leading characters of the key, shown so a customer can tell which key is current. */
  keyPrefix: string;
  status: AccountStatus;
  subscriptionId?: string;
  /** Free scrapes granted when the account began as a trial; they are used before any are billed. */
  freeScrapes?: number;
  createdAt: string;
  /** Where the person who opened the account came from. Absent on accounts older than the record. */
  source?: SignupSource;
  /** Set by the operator: the key is refused until it is cleared. Billing is left as it is. */
  suspended?: boolean;
  /** This account's own ceiling on billable scrapes per month, in place of the service-wide one. */
  monthlyScrapeLimit?: number;
  /** The operator's private note about the account. Never shown to the customer. */
  note?: string;
}

/** What an operator may change on an account. `null` clears a value. */
export interface AccountPatch {
  suspended?: boolean;
  monthlyScrapeLimit?: number | null;
  freeScrapes?: number;
  note?: string | null;
}

export interface Store {
  getByKeyHash(keyHash: string): Promise<Account | undefined>;
  getAccount(customerId: string): Promise<Account | undefined>;
  /** Returns false, changing nothing, when the account already exists. */
  createAccount(account: Account): Promise<boolean>;
  setKey(customerId: string, keyHash: string, keyPrefix: string): Promise<void>;
  /** No-op for an unknown customer. */
  setStatus(customerId: string, status: AccountStatus): Promise<void>;
  /** Applies an operator's changes and returns the account as it now is. Undefined for an unknown customer. */
  patchAccount(customerId: string, patch: AccountPatch): Promise<Account | undefined>;
  /** Counts a request in the given minute bucket and returns the new count. */
  hitRateLimit(customerId: string, minute: number): Promise<number>;
  getUsage(customerId: string, period: string): Promise<number>;
  addUsage(customerId: string, period: string, count: number): Promise<number>;
  /** OAuth records (clients, codes, tokens), keyed by kind and id. `expiresAt` is in epoch seconds. */
  putOAuth(kind: OAuthKind, id: string, data: OAuthRecord, expiresAt?: number): Promise<void>;
  /** Undefined for a missing or expired record. */
  getOAuth(kind: OAuthKind, id: string): Promise<OAuthRecord | undefined>;
  /** Removes the record and returns it, so that only one caller can ever use it. */
  takeOAuth(kind: OAuthKind, id: string): Promise<OAuthRecord | undefined>;
  /** Every account. Reads the whole table: for operator tooling, not for request paths. */
  listAccounts(): Promise<Account[]>;
  /** Every monthly usage counter. Reads the whole table, like `listAccounts`. */
  listUsage(): Promise<UsageRow[]>;
  /** Every live OAuth or sign-in record of one kind. Reads the whole table, like `listAccounts`. */
  listOAuth(kind: OAuthKind): Promise<Array<{ id: string; data: OAuthRecord }>>;
  /** A small operator-settings document, by name. */
  getSetting(name: string): Promise<Record<string, unknown> | undefined>;
  putSetting(name: string, value: Record<string, unknown>): Promise<void>;
  /** Adds one to a support-responder counter and returns the new count. `expiresAt` is in epoch seconds. */
  countSupport(key: string, expiresAt: number): Promise<number>;
}

export interface UsageRow {
  customerId: string;
  /** Calendar month in UTC, e.g. "2026-12". */
  period: string;
  scrapes: number;
}

/**
 * "USAGE#<customerId>#<YYYY-MM>" -> its parts. Customer ids never contain "#". The free-allowance
 * counter shares the prefix ("USAGE#<customerId>#trial") but is not a month, so it is left out.
 */
function parseUsageKey(key: string, scrapes: number): UsageRow | undefined {
  const [kind, customerId, period] = key.split('#');
  return kind === 'USAGE' && customerId && /^\d{4}-\d{2}$/.test(period ?? '') ? { customerId, period, scrapes } : undefined;
}

/** OAuth server records, plus sign-in records: a pending provider login, a browser session, a linked identity. */
export type OAuthKind = 'CLIENT' | 'CODE' | 'ACCESS' | 'REFRESH' | 'LOGIN' | 'SESSION' | 'IDENT';
export type OAuthRecord = Record<string, unknown>;

const nowSeconds = () => Math.floor(Date.now() / 1000);

export class MemoryStore implements Store {
  readonly accounts = new Map<string, Account>();
  readonly counters = new Map<string, number>();

  async getByKeyHash(keyHash: string) {
    for (const account of this.accounts.values()) if (account.keyHash === keyHash) return { ...account };
    return undefined;
  }
  async getAccount(customerId: string) {
    const account = this.accounts.get(customerId);
    return account && { ...account };
  }
  async createAccount(account: Account) {
    if (this.accounts.has(account.customerId)) return false;
    this.accounts.set(account.customerId, { ...account });
    return true;
  }
  async setKey(customerId: string, keyHash: string, keyPrefix: string) {
    const account = this.accounts.get(customerId);
    if (account) Object.assign(account, { keyHash, keyPrefix });
  }
  async setStatus(customerId: string, status: AccountStatus) {
    const account = this.accounts.get(customerId);
    if (account) account.status = status;
  }
  async patchAccount(customerId: string, patch: AccountPatch) {
    const account = this.accounts.get(customerId);
    if (!account) return undefined;
    for (const [field, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      if (value === null) delete (account as unknown as Record<string, unknown>)[field];
      else (account as unknown as Record<string, unknown>)[field] = value;
    }
    return { ...account };
  }
  private bump(key: string, by: number) {
    const next = (this.counters.get(key) ?? 0) + by;
    this.counters.set(key, next);
    return next;
  }
  async hitRateLimit(customerId: string, minute: number) {
    return this.bump(`RATE#${customerId}#${minute}`, 1);
  }
  async getUsage(customerId: string, period: string) {
    return this.counters.get(`USAGE#${customerId}#${period}`) ?? 0;
  }
  async addUsage(customerId: string, period: string, count: number) {
    return this.bump(`USAGE#${customerId}#${period}`, count);
  }
  readonly oauth = new Map<string, { data: OAuthRecord; expiresAt?: number }>();
  async putOAuth(kind: OAuthKind, id: string, data: OAuthRecord, expiresAt?: number) {
    this.oauth.set(`${kind}#${id}`, { data: { ...data }, expiresAt });
  }
  async getOAuth(kind: OAuthKind, id: string) {
    const entry = this.oauth.get(`${kind}#${id}`);
    if (!entry || (entry.expiresAt && entry.expiresAt <= nowSeconds())) return undefined;
    return { ...entry.data };
  }
  async takeOAuth(kind: OAuthKind, id: string) {
    const found = await this.getOAuth(kind, id);
    this.oauth.delete(`${kind}#${id}`);
    return found;
  }
  async countSupport(key: string) {
    return this.bump(`SUPPORT#${key}`, 1);
  }
  async listAccounts() {
    return [...this.accounts.values()].map((account) => ({ ...account }));
  }
  async listUsage() {
    return [...this.counters].flatMap(([key, n]) => parseUsageKey(key, n) ?? []);
  }
  async listOAuth(kind: OAuthKind) {
    const out: Array<{ id: string; data: OAuthRecord }> = [];
    for (const [key, entry] of this.oauth) {
      if (!key.startsWith(`${kind}#`) || (entry.expiresAt && entry.expiresAt <= nowSeconds())) continue;
      out.push({ id: key.slice(kind.length + 1), data: { ...entry.data } });
    }
    return out;
  }
  readonly settings = new Map<string, Record<string, unknown>>();
  async getSetting(name: string) {
    const value = this.settings.get(name);
    return value && structuredClone(value);
  }
  async putSetting(name: string, value: Record<string, unknown>) {
    this.settings.set(name, structuredClone(value));
  }
}

/**
 * Single-table layout, partition key `pk` only:
 *   CUST#<customerId>           the account (indexed by keyHash through the byKeyHash GSI)
 *   RATE#<customerId>#<minute>  requests in one minute; expires through the `ttl` attribute
 *   USAGE#<customerId>#<YYYY-MM> billable scrapes in one month
 *   USAGE#<customerId>#trial    free scrapes used, ever
 *   OAUTH#<kind>#<id>           an OAuth client, authorization code or token (id is a hash for secrets);
 *                               short-lived ones expire through `ttl`
 *   SETTING#<name>              an operator-settings document
 *   SUPPORT#<key>               a support-responder reply counter (per sender or overall, per day);
 *                               expires through `ttl`
 */
export class DynamoStore implements Store {
  private readonly db = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true },
  });
  constructor(private readonly table: string) {}

  async getByKeyHash(keyHash: string) {
    const out = await this.db.send(
      new QueryCommand({
        TableName: this.table,
        IndexName: 'byKeyHash',
        KeyConditionExpression: 'keyHash = :h',
        ExpressionAttributeValues: { ':h': keyHash },
        Limit: 1,
      }),
    );
    return toAccount(out.Items?.[0]);
  }
  async getAccount(customerId: string) {
    const out = await this.db.send(
      new GetCommand({ TableName: this.table, Key: { pk: `CUST#${customerId}` }, ConsistentRead: true }),
    );
    return toAccount(out.Item);
  }
  async createAccount(account: Account) {
    try {
      await this.db.send(
        new PutCommand({
          TableName: this.table,
          Item: { pk: `CUST#${account.customerId}`, ...account },
          ConditionExpression: 'attribute_not_exists(pk)',
        }),
      );
      return true;
    } catch (err) {
      if (err instanceof ConditionalCheckFailedException) return false;
      throw err;
    }
  }
  async setKey(customerId: string, keyHash: string, keyPrefix: string) {
    await this.update(customerId, 'SET keyHash = :h, keyPrefix = :p', { ':h': keyHash, ':p': keyPrefix });
  }
  async setStatus(customerId: string, status: AccountStatus) {
    await this.update(customerId, 'SET #s = :s', { ':s': status }, { '#s': 'status' });
  }
  async patchAccount(customerId: string, patch: AccountPatch) {
    const set: string[] = [];
    const remove: string[] = [];
    const names: Record<string, string> = {};
    const values: Record<string, unknown> = {};
    Object.entries(patch).forEach(([field, value], i) => {
      if (value === undefined) return;
      names[`#f${i}`] = field;
      if (value === null) remove.push(`#f${i}`);
      else {
        set.push(`#f${i} = :v${i}`);
        values[`:v${i}`] = value;
      }
    });
    if (set.length + remove.length === 0) return this.getAccount(customerId);
    try {
      const out = await this.db.send(
        new UpdateCommand({
          TableName: this.table,
          Key: { pk: `CUST#${customerId}` },
          UpdateExpression: [set.length ? `SET ${set.join(', ')}` : '', remove.length ? `REMOVE ${remove.join(', ')}` : ''].join(' ').trim(),
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: set.length ? values : undefined,
          ConditionExpression: 'attribute_exists(pk)',
          ReturnValues: 'ALL_NEW',
        }),
      );
      return toAccount(out.Attributes);
    } catch (err) {
      if (err instanceof ConditionalCheckFailedException) return undefined;
      throw err;
    }
  }
  private async update(
    customerId: string,
    expression: string,
    values: Record<string, unknown>,
    names?: Record<string, string>,
  ) {
    try {
      await this.db.send(
        new UpdateCommand({
          TableName: this.table,
          Key: { pk: `CUST#${customerId}` },
          UpdateExpression: expression,
          ExpressionAttributeValues: values,
          ExpressionAttributeNames: names,
          ConditionExpression: 'attribute_exists(pk)',
        }),
      );
    } catch (err) {
      if (!(err instanceof ConditionalCheckFailedException)) throw err;
    }
  }
  private async add(pk: string, by: number, ttl?: number): Promise<number> {
    const out = await this.db.send(
      new UpdateCommand({
        TableName: this.table,
        Key: { pk },
        UpdateExpression: ttl ? 'ADD n :by SET #ttl = if_not_exists(#ttl, :ttl)' : 'ADD n :by',
        ExpressionAttributeValues: ttl ? { ':by': by, ':ttl': ttl } : { ':by': by },
        ExpressionAttributeNames: ttl ? { '#ttl': 'ttl' } : undefined,
        ReturnValues: 'UPDATED_NEW',
      }),
    );
    return Number(out.Attributes?.n ?? 0);
  }
  hitRateLimit(customerId: string, minute: number) {
    return this.add(`RATE#${customerId}#${minute}`, 1, minute * 60 + 600);
  }
  async getUsage(customerId: string, period: string) {
    const out = await this.db.send(
      new GetCommand({ TableName: this.table, Key: { pk: `USAGE#${customerId}#${period}` } }),
    );
    return Number(out.Item?.n ?? 0);
  }
  addUsage(customerId: string, period: string, count: number) {
    return this.add(`USAGE#${customerId}#${period}`, count);
  }
  async putOAuth(kind: OAuthKind, id: string, data: OAuthRecord, expiresAt?: number) {
    await this.db.send(
      new PutCommand({ TableName: this.table, Item: { pk: `OAUTH#${kind}#${id}`, data, ttl: expiresAt } }),
    );
  }
  async getOAuth(kind: OAuthKind, id: string) {
    const out = await this.db.send(
      new GetCommand({ TableName: this.table, Key: { pk: `OAUTH#${kind}#${id}` }, ConsistentRead: true }),
    );
    return liveOAuth(out.Item);
  }
  async takeOAuth(kind: OAuthKind, id: string) {
    const out = await this.db.send(
      new DeleteCommand({ TableName: this.table, Key: { pk: `OAUTH#${kind}#${id}` }, ReturnValues: 'ALL_OLD' }),
    );
    return liveOAuth(out.Attributes);
  }
  countSupport(key: string, expiresAt: number) {
    return this.add(`SUPPORT#${key}`, 1, expiresAt);
  }
  private async scanPrefix(prefix: string): Promise<Array<Record<string, unknown>>> {
    const items: Array<Record<string, unknown>> = [];
    let start: Record<string, unknown> | undefined;
    do {
      const page = await this.db.send(
        new ScanCommand({
          TableName: this.table,
          FilterExpression: 'begins_with(pk, :p)',
          ExpressionAttributeValues: { ':p': prefix },
          ExclusiveStartKey: start,
        }),
      );
      items.push(...(page.Items ?? []));
      start = page.LastEvaluatedKey;
    } while (start);
    return items;
  }
  async listAccounts() {
    return (await this.scanPrefix('CUST#')).flatMap((item) => toAccount(item) ?? []);
  }
  async listUsage() {
    return (await this.scanPrefix('USAGE#')).flatMap((item) => parseUsageKey(String(item.pk), Number(item.n ?? 0)) ?? []);
  }
  async listOAuth(kind: OAuthKind) {
    const prefix = `OAUTH#${kind}#`;
    return (await this.scanPrefix(prefix)).flatMap((item) => {
      const data = liveOAuth(item);
      return data ? [{ id: String(item.pk).slice(prefix.length), data }] : [];
    });
  }
  async getSetting(name: string) {
    const out = await this.db.send(
      new GetCommand({ TableName: this.table, Key: { pk: `SETTING#${name}` }, ConsistentRead: true }),
    );
    return out.Item?.data as Record<string, unknown> | undefined;
  }
  async putSetting(name: string, value: Record<string, unknown>) {
    await this.db.send(new PutCommand({ TableName: this.table, Item: { pk: `SETTING#${name}`, data: value } }));
  }
}

/** DynamoDB removes expired items lazily, so expiry is checked here as well. */
function liveOAuth(item: Record<string, unknown> | undefined): OAuthRecord | undefined {
  if (!item) return undefined;
  if (typeof item.ttl === 'number' && item.ttl <= nowSeconds()) return undefined;
  return item.data as OAuthRecord;
}

function toAccount(item: Record<string, unknown> | undefined): Account | undefined {
  if (!item) return undefined;
  const { pk: _pk, ...account } = item;
  return account as unknown as Account;
}

let store: Store | undefined;

export function getStore(): Store {
  store ??= config.tableName ? new DynamoStore(config.tableName) : new MemoryStore();
  return store;
}

/** Tests only. */
export function setStoreForTest(value: Store | undefined): void {
  store = value;
}
