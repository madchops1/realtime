#!/usr/bin/env node
// Download the repo from GitHub the way a new user would, and report numbers.
//
// Each run starts in an empty temp folder, with no GitHub credentials, and tries
// the three ways people get the repo:
//   full     git clone over HTTPS (what someone following SELF_HOST.md does)
//   shallow  git clone --depth 1 (what `/plugin marketplace add` fetches)
//   zip      the "Download ZIP" button on github.com
// Then it checks the downloaded copy installs: the marketplace manifest parses and
// every plugin it lists has a valid plugin.json whose name matches.
//
// Usage:
//   node scripts/download-test.mjs                 one run of every method
//   node scripts/download-test.mjs --runs 3        min / median / max over 3 runs
//   node scripts/download-test.mjs --only zip,shallow
//   node scripts/download-test.mjs --ref some-branch --json
//
// Each git run shows up in the repo's Insights > Traffic clone count, so runs are
// capped at 10.

import { spawn } from "node:child_process";
import { mkdtemp, rm, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const METHODS = ["full", "shallow", "zip"];
const MAX_RUNS = 10;

function parseArgs(argv) {
  const opts = { repo: "madchops1/realtime", ref: "main", runs: 1, only: METHODS, json: false, keep: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--repo") opts.repo = next();
    else if (a === "--ref") opts.ref = next();
    else if (a === "--runs") opts.runs = Number(next());
    else if (a === "--only") opts.only = next().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--json") opts.json = true;
    else if (a === "--keep") opts.keep = true;
    else if (a === "-h" || a === "--help") {
      console.log("node scripts/download-test.mjs [--repo owner/name] [--ref main] [--runs N] [--only full,shallow,zip] [--json] [--keep]");
      process.exit(0);
    } else throw new Error(`unknown option ${a}`);
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(opts.repo)) throw new Error(`--repo must look like owner/name`);
  if (!Number.isInteger(opts.runs) || opts.runs < 1 || opts.runs > MAX_RUNS) throw new Error(`--runs must be 1-${MAX_RUNS}`);
  const bad = opts.only.filter((m) => !METHODS.includes(m));
  if (bad.length) throw new Error(`unknown method ${bad.join(", ")}; choose from ${METHODS.join(", ")}`);
  return opts;
}

function run(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      // Behave like a stranger: no prompts, no saved credentials, no user git config.
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_ASKPASS: "",
        SSH_ASKPASS: "",
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}: ${stderr.trim().split("\n").pop()}`)),
    );
  });
}

async function walk(dir, skipGit = true) {
  let files = 0;
  let bytes = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (skipGit && entry.name === ".git") continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = await walk(p, skipGit);
      files += sub.files;
      bytes += sub.bytes;
    } else if (entry.isFile()) {
      files += 1;
      bytes += (await stat(p)).size;
    }
  }
  return { files, bytes };
}

async function dirBytes(dir) {
  if (!existsSync(dir)) return 0;
  return (await walk(dir, false)).bytes;
}

// Does the downloaded copy install? Mirrors what /plugin marketplace add reads.
async function verify(root) {
  const problems = [];
  const plugins = [];
  let manifest;
  try {
    manifest = JSON.parse(await readFile(path.join(root, ".claude-plugin/marketplace.json"), "utf8"));
  } catch (e) {
    return { ok: false, plugins, problems: [`marketplace.json: ${e.message}`] };
  }
  for (const p of manifest.plugins ?? []) {
    const src = typeof p.source === "string" ? p.source : null;
    if (!src) {
      problems.push(`${p.name}: source is not a local path, skipped`);
      continue;
    }
    const pj = path.join(root, src, ".claude-plugin/plugin.json");
    try {
      const meta = JSON.parse(await readFile(pj, "utf8"));
      if (meta.name !== p.name) problems.push(`${p.name}: plugin.json name is "${meta.name}"`);
      plugins.push(`${p.name}@${meta.version ?? "?"}`);
    } catch (e) {
      problems.push(`${p.name}: ${src}/.claude-plugin/plugin.json ${e.code === "ENOENT" ? "missing" : e.message}`);
    }
  }
  if (!plugins.length && !problems.length) problems.push("marketplace lists no plugins");
  return { ok: problems.length === 0, plugins, problems };
}

async function gitClone(opts, work, shallow) {
  const dest = path.join(work, "repo");
  const url = `https://github.com/${opts.repo}.git`;
  const args = ["-c", "credential.helper=", "clone", "--quiet", "--branch", opts.ref, "--single-branch"];
  if (shallow) args.push("--depth", "1");
  const t0 = performance.now();
  await run("git", [...args, url, dest], work);
  const seconds = (performance.now() - t0) / 1000;
  const tree = await walk(dest);
  return { seconds, downloadBytes: await dirBytes(path.join(dest, ".git")), ...tree, root: dest };
}

async function zipDownload(opts, work) {
  const url = `https://codeload.github.com/${opts.repo}/zip/refs/heads/${opts.ref}`;
  const t0 = performance.now();
  const res = await fetch(url, { headers: { "User-Agent": "download-test" } });
  if (!res.ok) throw new Error(`zip download HTTP ${res.status}`);
  const firstByte = (performance.now() - t0) / 1000;
  const buf = Buffer.from(await res.arrayBuffer());
  const seconds = (performance.now() - t0) / 1000;
  const zipPath = path.join(work, "repo.zip");
  await writeFile(zipPath, buf);
  const out = path.join(work, "unzipped");
  await run("unzip", ["-q", zipPath, "-d", out], work);
  const [top] = await readdir(out); // GitHub wraps everything in <name>-<ref>/
  const root = path.join(out, top);
  return { seconds, firstByte, downloadBytes: buf.length, ...(await walk(root)), root };
}

async function oneRun(opts, method) {
  const work = await mkdtemp(path.join(tmpdir(), `download-test-${method}-`));
  try {
    const r = method === "zip" ? await zipDownload(opts, work) : await gitClone(opts, work, method === "shallow");
    const check = await verify(r.root);
    delete r.root;
    return { method, ok: check.ok, ...r, plugins: check.plugins, problems: check.problems, ...(opts.keep ? { kept: work } : {}) };
  } catch (e) {
    return { method, ok: false, error: e.message };
  } finally {
    if (!opts.keep) await rm(work, { recursive: true, force: true });
  }
}

const mb = (b) => (b / 1024 / 1024).toFixed(2);
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

function summarize(results) {
  return METHODS.map((method) => {
    const rs = results.filter((r) => r.method === method);
    if (!rs.length) return null;
    const good = rs.filter((r) => !r.error);
    const secs = good.map((r) => r.seconds);
    return {
      method,
      runs: rs.length,
      passed: rs.filter((r) => r.ok).length,
      seconds: secs.length ? { min: Math.min(...secs), median: median(secs), max: Math.max(...secs) } : null,
      downloadMB: good.length ? Number(mb(median(good.map((r) => r.downloadBytes)))) : null,
      files: good[0]?.files ?? null,
      checkoutMB: good.length ? Number(mb(good[0].bytes)) : null,
      plugins: good[0]?.plugins ?? [],
      problems: [...new Set(rs.flatMap((r) => r.problems ?? (r.error ? [r.error] : [])))],
    };
  }).filter(Boolean);
}

function printTable(opts, summary) {
  console.log(`\n${opts.repo}@${opts.ref}  ${opts.runs} run${opts.runs > 1 ? "s" : ""} per method\n`);
  const rows = [["method", "passed", "time (s) min/med/max", "download MB", "files", "checkout MB"]];
  for (const s of summary) {
    const t = s.seconds ? `${s.seconds.min.toFixed(2)} / ${s.seconds.median.toFixed(2)} / ${s.seconds.max.toFixed(2)}` : "-";
    rows.push([s.method, `${s.passed}/${s.runs}`, t, s.downloadMB ?? "-", s.files ?? "-", s.checkoutMB ?? "-"].map(String));
  }
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  for (const [i, r] of rows.entries()) {
    console.log(r.map((c, j) => c.padEnd(widths[j])).join("  "));
    if (i === 0) console.log(widths.map((w) => "-".repeat(w)).join("  "));
  }
  const plugins = [...new Set(summary.flatMap((s) => s.plugins))];
  if (plugins.length) console.log(`\ninstallable: ${plugins.join(", ")}`);
  for (const s of summary) for (const p of s.problems) console.log(`! ${s.method}: ${p}`);
  console.log();
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const results = [];
  for (let i = 0; i < opts.runs; i++) {
    for (const method of opts.only) {
      if (!opts.json) process.stderr.write(`run ${i + 1}/${opts.runs} ${method}...\n`);
      results.push(await oneRun(opts, method));
    }
  }
  const summary = summarize(results);
  if (opts.json) console.log(JSON.stringify({ repo: opts.repo, ref: opts.ref, at: new Date().toISOString(), summary, results }, null, 2));
  else printTable(opts, summary);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(2);
});
