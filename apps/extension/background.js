// Realtime Fetch browser extension, background worker.
// It connects to the Realtime Fetch helper on this computer (127.0.0.1 only) and, when the helper
// asks for a page, loads it in a background tab in the user's own session, turns it into markdown
// inside the tab, closes the tab and hands the markdown back.
//
// What it will not do: read a site the user has not approved, read a site on the blocked list,
// click, type or submit anything, read faster than a person would, or read a page that has not
// been counted on the user's Realtime Fetch account (see permit-key.js).
import { PERMIT_KEY } from './permit-key.js';
import { blockedCategory, originPattern } from './sites.js';

const HELPER = 'ws://127.0.0.1:47821';
const APPROVAL_WAIT_MS = 120_000;
const LOAD_WAIT_MS = 30_000;
/** Time for a page to fill itself in after it reports that it has loaded. */
const SETTLE_MS = 1_500;
/** Pacing, per site: at least this long between reads, and no more than this many an hour. */
const MIN_GAP_MS = 3_000;
const MAX_PER_HOUR = 60;
const RECENT_KEPT = 50;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fail = (code, message) => Object.assign(new Error(message), { code });

// ---- Connection to the helper ----

let socket;
let pinger;

const setStatus = (status) => chrome.storage.session.set({ status });

async function sha256(text) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function connect() {
  if (socket && socket.readyState <= WebSocket.OPEN) return;
  let ws;
  try {
    ws = new WebSocket(HELPER);
  } catch {
    return;
  }
  socket = ws;
  ws.trusted = false;
  ws.onmessage = (event) => onMessage(ws, event.data);
  ws.onerror = () => {};
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = undefined;
    clearInterval(pinger);
    setStatus('disconnected');
  };
  ws.onopen = () => {
    // Messages on the socket keep this worker running while the helper is there.
    clearInterval(pinger);
    pinger = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send('{"type":"ping"}'), 20_000);
  };
}

async function onMessage(ws, data) {
  let message;
  try {
    message = JSON.parse(data);
  } catch {
    return;
  }
  if (message.type === 'hello') {
    // The first helper seen is remembered; a different one is not served until the user forgets it.
    const seen = await sha256(String(message.token ?? ''));
    const { helper } = await chrome.storage.local.get('helper');
    if (!helper) await chrome.storage.local.set({ helper: seen });
    ws.trusted = !helper || helper === seen;
    setStatus(ws.trusted ? 'connected' : 'unknown-helper');
    ws.send(JSON.stringify({ type: 'hello', version: chrome.runtime.getManifest().version }));
    return;
  }
  if (message.type === 'read') {
    let result;
    try {
      if (!ws.trusted) throw fail('UNKNOWN_HELPER', 'This extension is paired with a different helper');
      result = { ok: true, ...(await read(message)) };
    } catch (err) {
      result = { ok: false, code: err.code ?? 'LOAD_FAILED', message: err.message };
    }
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'result', id: message.id, ...result }));
  }
}

chrome.alarms.create('connect', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => alarm.name === 'connect' && connect());
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
connect();

// ---- Reading a page ----

let queue = Promise.resolve();

function read(request) {
  // One page at a time, in the order asked.
  const run = queue.then(() => readNow(request));
  queue = run.catch(() => {});
  return run;
}

async function readNow({ url, onlyMainContent, includeLinks, permit: presented }) {
  let target;
  try {
    target = new URL(url);
  } catch {
    throw fail('LOAD_FAILED', 'That is not a URL');
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') throw fail('LOAD_FAILED', 'Only http and https pages can be read');
  if (target.username || target.password) throw fail('LOAD_FAILED', 'URLs that carry a user name or password are not read');
  const host = target.hostname;

  const category = blockedCategory(host);
  if (category) {
    const { unblocked = [] } = await chrome.storage.local.get('unblocked');
    if (!unblocked.includes(host)) throw fail('BLOCKED_SITE', `${host} is ${category} site, which is blocked by default`);
  }

  const origins = [originPattern(host)];
  if (!(await chrome.permissions.contains({ origins }))) {
    if (!(await askApproval(host, target.href))) throw fail('NOT_APPROVED', `Reading ${host} was not allowed`);
    if (!(await chrome.permissions.contains({ origins }))) throw fail('NOT_APPROVED', `Reading ${host} was not allowed`);
  }

  const permit = await checkPermit(presented);
  await pace(host);

  const tab = await chrome.tabs.create({ url: target.href, active: false });
  try {
    await loaded(tab.id);
    await sleep(SETTLE_MS);
    let page;
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['vendor/Readability.js', 'vendor/turndown.js', 'vendor/turndown-plugin-gfm.js', 'extract.js'],
      });
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (options) => globalThis.__realtimeFetchExtract(options),
        args: [{ onlyMainContent: onlyMainContent !== false, includeLinks: includeLinks === true, requested: target.href }],
      });
      page = result;
    } catch {
      throw fail('NOT_READABLE', `The page could not be read. It may have moved to a site other than ${host}, which is not approved`);
    }
    if (!page) throw fail('NOT_READABLE', 'The page returned nothing');
    // The permit is spent once a real page is handed over. A page that failed, a sign-in page
    // shown in place of the one asked for, or an error page (HTTP 404 and the like) leaves it good
    // for the next read.
    if (permit && !page.looksLikeLogin && !(page.status >= 400)) await spendPermit(permit);
    const readAt = new Date().toISOString();
    remember({ at: readAt, url: page.url });
    return { ...page, readAt };
  } finally {
    // Closed before the answer goes back, so no tab is left behind.
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

/** Resolves when the tab has loaded, or after LOAD_WAIT_MS so a page that never settles is still read. */
function loaded(tabId) {
  return new Promise((resolve, reject) => {
    const done = (finish, value) => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      finish(value);
    };
    const onUpdated = (id, info) => id === tabId && info.status === 'complete' && done(resolve);
    const onRemoved = (id) => id === tabId && done(reject, fail('LOAD_FAILED', 'The tab was closed before the page loaded'));
    const timer = setTimeout(() => done(resolve), LOAD_WAIT_MS);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.get(tabId).then((tab) => tab.status === 'complete' && done(resolve), () => {});
  });
}

async function pace(host) {
  const { reads = {} } = await chrome.storage.session.get('reads');
  const now = Date.now();
  const recent = (reads[host] ?? []).filter((t) => now - t < 3_600_000);
  if (recent.length >= MAX_PER_HOUR) {
    throw fail('RATE_LIMITED', `${MAX_PER_HOUR} pages on ${host} were read in the last hour, which is the limit`);
  }
  const wait = recent.length ? recent[recent.length - 1] + MIN_GAP_MS - now : 0;
  if (wait > 0) await sleep(wait);
  await chrome.storage.session.set({ reads: { ...reads, [host]: [...recent, Date.now()] } });
}

async function remember(entry) {
  const { recent = [] } = await chrome.storage.local.get('recent');
  await chrome.storage.local.set({ recent: [entry, ...recent].slice(0, RECENT_KEPT) });
}

// ---- Permits: proof that the page was counted ----

const fromBase64Url = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
let permitKey;

/** The permit's id and expiry when it is genuine, unexpired and unused. Undefined when this build needs no permits. */
async function checkPermit(permit) {
  if (!PERMIT_KEY) return undefined;
  if (typeof permit !== 'string' || !permit.includes('.')) {
    throw fail('PERMIT_NEEDED', 'This page was not counted on a Realtime Fetch account, so it was not read. The Realtime Fetch plugin may need updating');
  }
  const [payload, signature] = permit.split('.');
  let claims;
  try {
    permitKey ??= await crypto.subtle.importKey('jwk', PERMIT_KEY, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const genuine = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, permitKey, fromBase64Url(signature), new TextEncoder().encode(payload));
    if (!genuine) throw new Error('bad signature');
    claims = JSON.parse(new TextDecoder().decode(fromBase64Url(payload)));
  } catch {
    throw fail('PERMIT_INVALID', 'The permit for this page was not issued by Realtime Fetch');
  }
  if (typeof claims.id !== 'string' || !(claims.exp * 1000 > Date.now())) throw fail('PERMIT_INVALID', 'The permit for this page has expired');
  const { spentPermits = {} } = await chrome.storage.local.get('spentPermits');
  if (spentPermits[claims.id]) throw fail('PERMIT_INVALID', 'The permit for this page has already been used');
  return { id: claims.id, exp: claims.exp };
}

async function spendPermit({ id, exp }) {
  const { spentPermits = {} } = await chrome.storage.local.get('spentPermits');
  const now = Date.now() / 1000;
  // Only unexpired ones need remembering: an expired permit is refused anyway.
  const kept = Object.fromEntries(Object.entries(spentPermits).filter(([, until]) => until > now));
  await chrome.storage.local.set({ spentPermits: { ...kept, [id]: exp } });
}

// ---- Asking the user to approve a site ----

/** host -> { promise, resolve } for approvals that are on screen */
const approvals = new Map();

function askApproval(host, url) {
  const open = approvals.get(host);
  if (open) return open.promise;
  const entry = {};
  entry.promise = new Promise((resolve) => {
    let windowId;
    const finish = (granted) => {
      clearTimeout(timer);
      chrome.windows.onRemoved.removeListener(onRemoved);
      approvals.delete(host);
      if (windowId !== undefined) chrome.windows.remove(windowId).catch(() => {});
      resolve(granted);
    };
    const onRemoved = (id) => id === windowId && finish(false);
    const timer = setTimeout(() => finish(false), APPROVAL_WAIT_MS);
    entry.resolve = finish;
    chrome.windows.onRemoved.addListener(onRemoved);
    chrome.windows
      .create({
        url: `approve.html?host=${encodeURIComponent(host)}&url=${encodeURIComponent(url)}`,
        type: 'popup',
        width: 460,
        height: 420,
        focused: true,
      })
      .then((win) => (windowId = win.id), () => finish(false));
  });
  approvals.set(host, entry);
  return entry.promise;
}

chrome.runtime.onMessage.addListener((message, sender) => {
  // Only this extension's own pages are listened to.
  if (sender.id !== chrome.runtime.id || sender.tab?.url?.startsWith('http')) return;
  if (message?.type === 'approval') approvals.get(message.host)?.resolve(message.granted === true);
  if (message?.type === 'connect') connect();
  if (message?.type === 'forget-helper') {
    chrome.storage.local.remove('helper').then(() => {
      socket?.close();
      setTimeout(connect, 300);
    });
  }
});
