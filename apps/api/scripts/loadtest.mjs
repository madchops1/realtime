#!/usr/bin/env node
// Load test the API safely: everything runs on this machine.
//
// It starts three things on 127.0.0.1 and nothing else:
//   1. a test-page server with plain pages and pages that need JavaScript
//   2. this API (src/index.ts) in local mode: no TABLE_NAME, so no DynamoDB, SQS or Stripe,
//      no API keys, no fallback tier, loopback only
//   3. simulated users who call it the way the plugin does
// No request leaves the machine: the scraper is pointed at the local test pages only.
//
// Each simulated user loops over a weighted mix of:
//   mcp      the plugin's path: initialize, tools/list, tools/call scrape (fresh page)
//   static   POST /v1/scrape of a plain page, fresh (HTTP tier)
//   cached   POST /v1/scrape of the same page again (cache hit)
//   browser  POST /v1/scrape of a page that needs JavaScript (headless Chromium)
//
// Users ramp through stages; a stage stops early and the run ends if errors pass --max-errors.
//
// Usage (from apps/api):
//   node scripts/loadtest.mjs
//   node scripts/loadtest.mjs --stages 1,10,25,50 --seconds 20
//   node scripts/loadtest.mjs --mix mcp=1,browser=1 --browser-concurrency 8 --json

import { spawn, execFile } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const API_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const KINDS = ["mcp", "static", "cached", "browser"];

function parseArgs(argv) {
  const opts = {
    stages: [1, 5, 10, 25],
    seconds: 15,
    mix: { mcp: 4, static: 2, cached: 2, browser: 1 },
    maxErrors: 0.05,
    browserConcurrency: 4,
    pageDelayMs: 50,
    json: false,
    verbose: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--stages") opts.stages = next().split(",").map(Number);
    else if (a === "--seconds") opts.seconds = Number(next());
    else if (a === "--mix") {
      opts.mix = Object.fromEntries(KINDS.map((k) => [k, 0]));
      for (const part of next().split(",")) {
        const [k, w] = part.split("=");
        if (!KINDS.includes(k)) throw new Error(`unknown mix kind ${k}; choose from ${KINDS.join(", ")}`);
        opts.mix[k] = Number(w ?? 1);
      }
    } else if (a === "--max-errors") opts.maxErrors = Number(next());
    else if (a === "--browser-concurrency") opts.browserConcurrency = Number(next());
    else if (a === "--page-delay") opts.pageDelayMs = Number(next());
    else if (a === "--json") opts.json = true;
    else if (a === "--verbose") opts.verbose = true;
    else if (a === "-h" || a === "--help") {
      console.log(
        "node scripts/loadtest.mjs [--stages 1,5,10,25] [--seconds 15] [--mix mcp=4,static=2,cached=2,browser=1]\n" +
          "  [--max-errors 0.05] [--browser-concurrency 4] [--page-delay 50] [--json] [--verbose]",
      );
      process.exit(0);
    } else throw new Error(`unknown option ${a}`);
  }
  if (!opts.stages.length || opts.stages.some((n) => !Number.isInteger(n) || n < 1 || n > 500))
    throw new Error("--stages must be whole numbers from 1 to 500");
  if (!(opts.seconds > 0 && opts.seconds <= 600)) throw new Error("--seconds must be 1-600");
  if (!Object.values(opts.mix).some((w) => w > 0)) throw new Error("--mix needs at least one kind above 0");
  return opts;
}

// ---------- 1. local test pages ----------

const paragraphs = (n) =>
  Array.from({ length: 12 }, (_, i) => `<p>Paragraph ${i + 1} of test page ${n}. ${"Lorem ipsum dolor sit amet. ".repeat(8)}</p>`).join("\n");

function startPageServer(delayMs) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const n = url.searchParams.get("n") ?? "0";
    let body;
    if (url.pathname === "/static") {
      body = `<!doctype html><html><head><title>Static ${n}</title></head><body>
<nav><a href="/">Home</a> <a href="/about">About</a></nav>
<article><h1>Static page ${n}</h1>${paragraphs(n)}</article>
<footer>Footer</footer></body></html>`;
    } else if (url.pathname === "/js") {
      // An empty shell: the content only exists after the script runs, so the API must render it.
      const html = `<h1>JavaScript page ${n}</h1>${paragraphs(n)}`;
      body = `<!doctype html><html><head><title>JS ${n}</title></head><body><div id="app"></div>
<script>document.getElementById('app').innerHTML = ${JSON.stringify(`<article>${html}</article>`)};</script>
</body></html>`;
    } else {
      res.writeHead(404).end();
      return;
    }
    setTimeout(() => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body), delayMs);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

// ---------- 2. the API, local mode ----------

function freePort() {
  return new Promise((resolve) => {
    const s = http.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function startApi(opts) {
  const port = await freePort();
  const env = { ...process.env };
  // Strip anything that would switch on hosted mode or reach AWS / Stripe.
  for (const k of Object.keys(env)) {
    if (/^(AWS_|STRIPE|TABLE_NAME|USAGE_QUEUE_URL|SSM_PREFIX|REALTIME_API_KEYS)/.test(k)) delete env[k];
  }
  Object.assign(env, {
    HOST: "127.0.0.1",
    PORT: String(port),
    ALLOW_PRIVATE_NETWORKS: "true", // so it can read the local test pages
    RATE_LIMIT_PER_MINUTE: "1000000", // measure the server, not the rate limiter
    BROWSER_CONCURRENCY: String(opts.browserConcurrency),
    CACHE_MAX_ENTRIES: "100000",
    NODE_ENV: "production",
  });
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: API_DIR,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  const keep = (d) => {
    log = (log + d).slice(-20_000);
    if (opts.verbose) process.stderr.write(d);
  };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`API exited during start-up:\n${log}`);
    try {
      if ((await fetch(`${base}/health`)).ok) return { child, base, log: () => log };
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  child.kill();
  throw new Error(`API did not become healthy:\n${log}`);
}

const execFileP = promisify(execFile);
async function rssMB(pid) {
  // The API plus its Chromium children.
  try {
    const { stdout } = await execFileP("ps", ["-A", "-o", "pid=,ppid=,rss="]);
    const rows = stdout.trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
    const kids = new Map();
    for (const [p, pp] of rows) (kids.get(pp) ?? kids.set(pp, []).get(pp)).push(p);
    const rss = new Map(rows.map(([p, , r]) => [p, r]));
    let total = 0;
    const stack = [pid];
    while (stack.length) {
      const p = stack.pop();
      total += rss.get(p) ?? 0;
      stack.push(...(kids.get(p) ?? []));
    }
    return total / 1024;
  } catch {
    return null;
  }
}

// ---------- 3. simulated users ----------

let seq = 0;
const uniq = () => `${Date.now().toString(36)}-${(seq++).toString(36)}`;

async function post(url, body, headers = {}) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${text.slice(0, 120)}`);
  return text;
}

const MCP_HEADERS = { accept: "application/json, text/event-stream" };
async function mcpCall(base, method, params, id) {
  const text = await post(`${base}/mcp`, { jsonrpc: "2.0", id, method, params }, MCP_HEADERS);
  const msg = JSON.parse(text);
  if (msg.error) throw new Error(`MCP ${method}: ${msg.error.message}`);
  return msg.result;
}

function makeScenarios(api, pages) {
  const cachedUrl = `${pages}/static?n=shared`;
  const restScrape = async (url, extra = {}) => {
    const out = JSON.parse(await post(`${api}/v1/scrape`, { url, ...extra }));
    if (!out.success || !out.data?.markdown?.includes("Paragraph 12")) throw new Error("scrape missing content");
    return out.data;
  };
  return {
    async mcp() {
      await mcpCall(api, "initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "loadtest", version: "1" },
      }, 1);
      const list = await mcpCall(api, "tools/list", {}, 2);
      if (!list.tools?.some((t) => t.name === "scrape")) throw new Error("scrape tool not listed");
      const res = await mcpCall(api, "tools/call", { name: "scrape", arguments: { url: `${pages}/static?n=${uniq()}`, fresh: true } }, 3);
      if (res.isError || !res.content?.[0]?.text?.includes("Paragraph 12")) throw new Error("MCP scrape missing content");
    },
    async static() {
      await restScrape(`${pages}/static?n=${uniq()}`, { maxAge: 0 });
    },
    async cached() {
      await restScrape(cachedUrl);
    },
    async browser() {
      const d = await restScrape(`${pages}/js?n=${uniq()}`, { maxAge: 0 });
      if (d.renderedWith !== "browser") throw new Error(`expected browser render, got ${d.renderedWith}`);
    },
  };
}

function pickerFor(mix) {
  const entries = Object.entries(mix).filter(([, w]) => w > 0);
  const total = entries.reduce((s, [, w]) => s + w, 0);
  return () => {
    let r = Math.random() * total;
    for (const [k, w] of entries) if ((r -= w) < 0) return k;
    return entries[entries.length - 1][0];
  };
}

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : NaN);

async function runStage(users, opts, scenarios, apiPid) {
  const pick = pickerFor(opts.mix);
  const samples = Object.fromEntries(KINDS.map((k) => [k, { ms: [], errors: 0, lastError: "" }]));
  const deadline = Date.now() + opts.seconds * 1000;
  let peakRss = 0;
  let aborted = false;
  const sampler = setInterval(async () => {
    const r = await rssMB(apiPid);
    if (r) peakRss = Math.max(peakRss, r);
  }, 1000);

  const errorRate = () => {
    let n = 0, e = 0;
    for (const s of Object.values(samples)) (n += s.ms.length + s.errors), (e += s.errors);
    return n >= 20 ? e / n : 0;
  };

  const start = Date.now();
  await Promise.all(
    Array.from({ length: users }, async () => {
      while (Date.now() < deadline && !aborted) {
        const kind = pick();
        const t0 = performance.now();
        try {
          await scenarios[kind]();
          samples[kind].ms.push(performance.now() - t0);
        } catch (e) {
          samples[kind].errors++;
          samples[kind].lastError = e.message;
        }
        if (errorRate() > opts.maxErrors) aborted = true;
      }
    }),
  );
  clearInterval(sampler);
  const elapsed = (Date.now() - start) / 1000;

  const byKind = {};
  let ok = 0, errors = 0;
  for (const k of KINDS) {
    const s = samples[k];
    if (!s.ms.length && !s.errors) continue;
    const sorted = [...s.ms].sort((a, b) => a - b);
    ok += s.ms.length;
    errors += s.errors;
    byKind[k] = {
      ok: s.ms.length,
      errors: s.errors,
      p50: Math.round(pct(sorted, 50)),
      p95: Math.round(pct(sorted, 95)),
      p99: Math.round(pct(sorted, 99)),
      max: Math.round(sorted[sorted.length - 1] ?? NaN),
      ...(s.lastError ? { lastError: s.lastError } : {}),
    };
  }
  return {
    users,
    seconds: Number(elapsed.toFixed(1)),
    rps: Number((ok / elapsed).toFixed(1)),
    errorRate: Number((errors / Math.max(1, ok + errors)).toFixed(3)),
    peakRssMB: Math.round(peakRss),
    aborted,
    byKind,
  };
}

function printStage(s) {
  console.log(
    `\n${s.users} user${s.users > 1 ? "s" : ""}  ${s.seconds}s  ${s.rps} ok/s  errors ${(s.errorRate * 100).toFixed(1)}%  ` +
      `peak memory ${s.peakRssMB} MB${s.aborted ? "  STOPPED: error limit" : ""}`,
  );
  const rows = [["kind", "ok", "err", "p50 ms", "p95 ms", "p99 ms", "max ms"]];
  for (const [k, v] of Object.entries(s.byKind)) rows.push([k, v.ok, v.errors, v.p50, v.p95, v.p99, v.max].map(String));
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  for (const r of rows) console.log("  " + r.map((c, j) => (j ? c.padStart(w[j]) : c.padEnd(w[j]))).join("  "));
  for (const [k, v] of Object.entries(s.byKind)) if (v.lastError) console.log(`  ! ${k}: ${v.lastError}`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const pageServer = await startPageServer(opts.pageDelayMs);
  const pages = `http://127.0.0.1:${pageServer.address().port}`;
  const api = await startApi(opts);
  const cleanup = () => {
    api.child.kill("SIGTERM");
    pageServer.close();
  };
  process.on("SIGINT", () => {
    cleanup();
    process.exit(130);
  });

  const scenarios = makeScenarios(api.base, pages);
  if (!opts.json) {
    console.log(`API ${api.base} (local mode)  test pages ${pages}`);
    console.log(`mix ${Object.entries(opts.mix).filter(([, w]) => w).map(([k, w]) => `${k}=${w}`).join(" ")}  ` +
      `browser concurrency ${opts.browserConcurrency}  ${opts.seconds}s per stage`);
  }

  // Warm up: start Chromium and fill the shared cache entry, outside the measurements.
  try {
    await scenarios.browser();
    await scenarios.cached();
  } catch (e) {
    cleanup();
    throw new Error(`warm-up failed: ${e.message}\n${api.log()}`);
  }

  const stages = [];
  for (const users of opts.stages) {
    if (!opts.json) process.stderr.write(`\nramping to ${users} user${users > 1 ? "s" : ""}...`);
    const s = await runStage(users, opts, scenarios, api.child.pid);
    stages.push(s);
    if (!opts.json) printStage(s);
    if (s.aborted) break;
  }
  cleanup();

  if (opts.json) console.log(JSON.stringify({ at: new Date().toISOString(), options: opts, stages }, null, 2));
  else {
    const last = stages[stages.length - 1];
    const firstBad = stages.find((s) => s.aborted);
    console.log(
      firstBad
        ? `\nError rate passed ${opts.maxErrors * 100}% at ${firstBad.users} users.`
        : `\nHeld up to ${last.users} users with ${(last.errorRate * 100).toFixed(1)}% errors.`,
    );
  }
  process.exit(stages.some((s) => s.aborted) ? 1 : 0);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(2);
});
