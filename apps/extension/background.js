// Realtime Fetch browser extension, background worker.
// It connects to the Realtime Fetch helper on this computer (127.0.0.1 only) and, when the helper
// asks for a page, loads it in a background tab in the user's own session, turns it into markdown
// inside the tab, closes the tab and hands the markdown back.
//
// A page that loads more as it is scrolled (a feed, a photo grid) is scrolled down, the way a
// person would, so that what it loads is read too.
//
// When the helper asks for a video, the page is loaded the same way, the videos it offers are
// found, and one is saved to the user's Downloads folder (see videos.js). That needs the browser's
// downloads permission, which the user is asked for the first time.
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
/** Scrolling for more: how many times a page is scrolled to its end unless the request says otherwise, and the most a request may ask for. */
const SCROLLS = 20;
const MAX_SCROLLS = 100;
/** How long a scrolled page is given to load more before it is taken to have ended. */
const SCROLL_WAIT_MS = 2_500;
const SCROLL_POLL_MS = 300;
/** Time for what a scroll loaded to be drawn before it is read. */
const SCROLL_SETTLE_MS = 500;
/** All the scrolling of one page ends after this long, well inside the helper's wait for an answer. */
const SCROLL_BUDGET_MS = 90_000;
/** The window a page is scrolled in: wide enough that a site shows its desktop layout. */
const SCROLL_WINDOW = { width: 1100, height: 900 };
const MAX_LINKS = 500;
/** Videos: how long a page is given to set up its player when no video is found straight away. */
const PLAYER_WAIT_MS = 6_000;
/** How long the answer waits for a file to finish. A longer download carries on in the browser. */
const SAVE_WAIT_MS = 240_000;
/** A video fetched inside the page (a stream that is joined, or a file the browser could not get directly). */
const GRAB_MAX_BYTES = 2 * 1024 ** 3;
const GRAB_TIMEOUT_MS = 480_000;
/** Sites whose terms, and the Chrome Web Store's, do not allow saving their videos. */
const NO_VIDEO_SAVING = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com|googlevideo\.com)$/i;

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
  if (message.type === 'read' || message.type === 'download') {
    let result;
    try {
      if (!ws.trusted) throw fail('UNKNOWN_HELPER', 'This extension is paired with a different helper');
      result = { ok: true, ...(await read(message, message.type === 'download' ? downloadNow : readNow)) };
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

function read(request, how) {
  // One page at a time, in the order asked.
  const run = queue.then(() => how(request));
  queue = run.catch(() => {});
  return run;
}

/**
 * Checks that a page may be opened at all: an http(s) address, not on the blocked list, and on a
 * site the user has allowed (they are asked when it is new). With `video`, the user must also have
 * allowed saving files.
 */
async function admit(url, video = false) {
  let target;
  try {
    target = new URL(url);
  } catch {
    throw fail('LOAD_FAILED', 'That is not a URL');
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') throw fail('LOAD_FAILED', 'Only http and https pages can be read');
  if (target.username || target.password) throw fail('LOAD_FAILED', 'URLs that carry a user name or password are not read');
  const host = target.hostname;
  if (video && NO_VIDEO_SAVING.test(host)) throw fail('SITE_NOT_SUPPORTED', `Videos on ${host} are not saved`);

  const category = blockedCategory(host);
  if (category) {
    const { unblocked = [] } = await chrome.storage.local.get('unblocked');
    if (!unblocked.includes(host)) throw fail('BLOCKED_SITE', `${host} is ${category} site, which is blocked by default`);
  }

  const wanted = { origins: [originPattern(host)], ...(video ? { permissions: ['downloads'] } : {}) };
  if (!(await chrome.permissions.contains(wanted))) {
    const refused = fail('NOT_APPROVED', video ? `Saving videos from ${host} was not allowed` : `Reading ${host} was not allowed`);
    if (!(await askApproval(host, target.href, video))) throw refused;
    if (!(await chrome.permissions.contains(wanted))) throw refused;
  }
  return { target, host };
}

async function readNow({ url, onlyMainContent, includeLinks, scroll, permit: presented }) {
  const { target, host } = await admit(url);

  const permit = await checkPermit(presented);
  await pace(host);

  const tab = await chrome.tabs.create({ url: target.href, active: false });
  try {
    await loaded(tab.id);
    await sleep(SETTLE_MS);
    const options = { onlyMainContent: onlyMainContent !== false, includeLinks: includeLinks === true, requested: target.href };
    const extract = async () => {
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (o) => globalThis.__realtimeFetchExtract(o),
        args: [options],
      });
      return result;
    };
    let page;
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['vendor/Readability.js', 'vendor/turndown.js', 'vendor/turndown-plugin-gfm.js', 'extract.js'],
      });
      page = await extract();
    } catch {
      throw fail('NOT_READABLE', `The page could not be read. It may have moved to a site other than ${host}, which is not approved`);
    }
    if (!page) throw fail('NOT_READABLE', 'The page returned nothing');
    const scrolls = scroll === false ? 0 : Number.isInteger(scroll) ? Math.min(Math.max(scroll, 0), MAX_SCROLLS) : SCROLLS;
    if (scrolls > 0 && !page.looksLikeLogin && !(page.status >= 400)) page = await scrollForMore(tab.id, page, extract, scrolls);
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

/**
 * Scrolls the page to its end, up to `scrolls` times, for as long as each scroll makes the page
 * load more, and returns the first reading with what the later ones added. A long list often keeps
 * only the rows near the screen in the page, so the page is read after every scroll, not once at
 * the end. A page with nothing to scroll comes back as it was, and no window is opened for it.
 */
async function scrollForMore(tabId, first, extract, scrolls) {
  const look = async (scrollToEnd) => {
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, func: (move) => globalThis.__realtimeFetchScroll(move), args: [scrollToEnd] });
    return result;
  };
  const toEnd = () => look(true);
  const blocks = first.markdown.split(/\n{2,}/);
  const seen = new Set(blocks);
  const links = new Set(first.links ?? []);
  const deadline = Date.now() + SCROLL_BUDGET_MS;
  let loads = 0;
  let unfinished = false;
  try {
    if (!(await look(false))) return { ...first, scrolls: 0 };
    // A page in a background tab is not drawn, and a page that is not drawn does not load more when
    // it is scrolled. So the tab is moved to a window of its own, opened behind the one in use, for
    // as long as the scrolling takes. Closing the tab afterwards closes that window.
    await chrome.windows.create({ tabId, focused: false, type: 'popup', width: SCROLL_WINDOW.width, height: SCROLL_WINDOW.height });
    await sleep(SCROLL_POLL_MS);
    let at = await toEnd();
    while (at) {
      // Each look scrolls to the end again, so a page that grew is followed down.
      let grew = false;
      for (const until = Date.now() + SCROLL_WAIT_MS; !grew && Date.now() < until; ) {
        await sleep(SCROLL_POLL_MS);
        const now = await toEnd();
        if (!now) break;
        grew = now.height > at.height;
        at = now;
      }
      if (grew) await sleep(SCROLL_SETTLE_MS);
      const page = await extract();
      for (const block of page?.markdown.split(/\n{2,}/) ?? []) {
        if (seen.has(block)) continue;
        seen.add(block);
        blocks.push(block);
      }
      for (const link of page?.links ?? []) links.add(link);
      if (!grew) break;
      loads += 1;
      if (loads >= scrolls || Date.now() >= deadline) {
        unfinished = true;
        break;
      }
    }
  } catch {
    // The page went somewhere else or closed part way: what was read so far is still the page.
  }
  if (unfinished) blocks.push(`[The page was still loading more when reading stopped, after ${loads} scrolls. What is above is not all of it.]`);
  return { ...first, markdown: blocks.join('\n\n'), links: first.links && [...links].slice(0, MAX_LINKS), scrolls: loads };
}

// ---- Saving a video ----

/** A file name made from the page's title: no path, nothing a file system refuses. */
function fileName(title, extension) {
  const name = String(title ?? '')
    .replace(/[\\/:*?"<>|~\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+|[. ]+$/g, '')
    .slice(0, 80)
    .trim();
  return `${name || 'video'}.${extension}`;
}

const extensionOf = (url, type = '') =>
  /\.(mp4|m4v|webm|mov|ogv)(?:$|[?#])/i.exec(new URL(url).pathname)?.[1].toLowerCase() ?? (type.includes('webm') ? 'webm' : type.includes('quicktime') ? 'mov' : 'mp4');

/**
 * Starts a download and follows it. Resolves with the browser's record of it once it is complete,
 * or still under way with data arriving after `waitMs`. Throws when it fails, or when what arrives
 * is a web page and not a video (a sign-in page, an error page).
 */
async function save(url, filename, waitMs) {
  let id;
  try {
    id = await chrome.downloads.download({ url, filename, conflictAction: 'uniquify', saveAs: false });
  } catch (err) {
    throw fail('DOWNLOAD_FAILED', `The browser refused to download it (${err.message})`);
  }
  const drop = async () => {
    await chrome.downloads.cancel(id).catch(() => {});
    await chrome.downloads.erase({ id }).catch(() => {});
  };
  for (const until = Date.now() + waitMs; ; ) {
    const [item] = await chrome.downloads.search({ id });
    if (!item) throw fail('DOWNLOAD_FAILED', 'The download was removed before it finished');
    const mime = (item.mime ?? '').toLowerCase();
    if (mime.startsWith('text/') || mime.includes('json') || mime.includes('xml')) {
      await drop();
      throw fail('NOT_A_VIDEO', 'The address answered with a web page, not a video');
    }
    if (item.state === 'interrupted') {
      await chrome.downloads.erase({ id }).catch(() => {});
      throw fail('DOWNLOAD_FAILED', `The download stopped (${String(item.error ?? 'unknown reason').toLowerCase().replace(/_/g, ' ')})`);
    }
    if (item.state === 'complete') return item;
    if (Date.now() >= until) {
      if (item.bytesReceived > 0) return item;
      await drop();
      throw fail('DOWNLOAD_FAILED', 'The download did not start in time. The browser may be set to ask where to save each file');
    }
    await sleep(400);
  }
}

async function downloadNow({ url, index, permit: presented }) {
  const { target, host } = await admit(url, true);
  const permit = await checkPermit(presented);
  await pace(host);

  const tab = await chrome.tabs.create({ url: target.href, active: false });
  try {
    await loaded(tab.id);
    await sleep(SETTLE_MS);
    const inPage = async (func, args = []) => {
      const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func, args });
      return result;
    };
    let page;
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['videos.js'] });
      page = await inPage(() => globalThis.__realtimeFetchVideos());
      // A player that sets itself up after the page has loaded gets a little longer.
      for (const until = Date.now() + PLAYER_WAIT_MS; page && !page.videos.length && Date.now() < until; ) {
        await sleep(1_000);
        page = await inPage(() => globalThis.__realtimeFetchVideos());
      }
    } catch {
      throw fail('NOT_READABLE', `The page could not be read. It may have moved to a site other than ${host}, which is not approved`);
    }
    if (!page) throw fail('NOT_READABLE', 'The page returned nothing');

    const usable = page.videos.filter((v) => v.kind !== 'dash' && !NO_VIDEO_SAVING.test(new URL(v.url).hostname));
    if (!usable.length) {
      if (page.protected) throw fail('DRM_PROTECTED', 'The video on this page is protected by DRM, so it cannot be saved');
      if (page.videos.length || page.streamed) throw fail('STREAM_NOT_SUPPORTED', 'The video on this page is streamed in a way that cannot be saved (only plain video files and HLS streams can)');
      const embedded = page.embeds.length ? ` It embeds a player from another site: ${page.embeds.join(', ')}` : '';
      throw fail('NO_VIDEO', `No video was found on the page.${embedded}`);
    }
    const chosen = usable[Number.isInteger(index) ? index - 1 : 0];
    if (!chosen) throw fail('NO_VIDEO', `The page has ${usable.length} video${usable.length === 1 ? '' : 's'}, so there is no number ${index}`);

    /** Fetches the video inside the page, as the page's player would, and saves what comes back. */
    const throughPage = async () => {
      const got = await inPage((options) => globalThis.__realtimeFetchGrab(options), [{ kind: chosen.kind, url: chosen.url, maxBytes: GRAB_MAX_BYTES, timeoutMs: GRAB_TIMEOUT_MS }]);
      if (!got || got.error) throw fail(got?.error.code ?? 'DOWNLOAD_FAILED', got?.error.message ?? 'The video could not be fetched');
      const extension = got.extension ?? extensionOf(chosen.url, got.type);
      // The file is whole in the page by now, so this is a copy to disk; the page stays open for it.
      return { item: await save(got.blobUrl, fileName(page.title, extension), GRAB_TIMEOUT_MS), extension };
    };

    let saved;
    if (chosen.kind === 'hls') {
      saved = await throughPage();
    } else {
      try {
        const extension = extensionOf(chosen.url);
        saved = { item: await save(chosen.url, fileName(page.title, extension), SAVE_WAIT_MS), extension };
      } catch (err) {
        // Some sites serve a video only to their own page. Then it is fetched from inside the page.
        if (err.code !== 'DOWNLOAD_FAILED' && err.code !== 'NOT_A_VIDEO') throw err;
        try {
          saved = await throughPage();
        } catch (second) {
          throw second.code === 'TOO_LARGE' ? second : err;
        }
      }
    }

    // The permit is spent once a video is on its way to the disk.
    if (permit) await spendPermit(permit);
    const { item, extension } = saved;
    const complete = item.state === 'complete';
    const readAt = new Date().toISOString();
    remember({ at: readAt, url: page.url, saved: item.filename.split(/[\\/]/).pop() });
    return {
      url: page.url,
      title: page.title,
      readAt,
      video: {
        url: chosen.url,
        kind: chosen.kind,
        format: extension,
        path: item.filename,
        complete,
        bytes: complete ? item.fileSize : item.bytesReceived,
        ...(item.totalBytes > 0 ? { totalBytes: item.totalBytes } : {}),
        ...(chosen.seconds ? { seconds: chosen.seconds } : {}),
        ...(chosen.width ? { width: chosen.width, height: chosen.height } : {}),
      },
      // The others the page offers, numbered as `index` counts them.
      videos: usable.map(({ url: address, kind, seconds, width, height }, i) => ({ index: i + 1, url: address, kind, seconds, width, height })),
    };
  } finally {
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

const approvalKey = (host, video) => (video ? `${host} video` : host);

function askApproval(host, url, video = false) {
  const key = approvalKey(host, video);
  const open = approvals.get(key);
  if (open) return open.promise;
  const entry = {};
  entry.promise = new Promise((resolve) => {
    let windowId;
    const finish = (granted) => {
      clearTimeout(timer);
      chrome.windows.onRemoved.removeListener(onRemoved);
      approvals.delete(key);
      if (windowId !== undefined) chrome.windows.remove(windowId).catch(() => {});
      resolve(granted);
    };
    const onRemoved = (id) => id === windowId && finish(false);
    const timer = setTimeout(() => finish(false), APPROVAL_WAIT_MS);
    entry.resolve = finish;
    chrome.windows.onRemoved.addListener(onRemoved);
    chrome.windows
      .create({
        url: `approve.html?host=${encodeURIComponent(host)}&url=${encodeURIComponent(url)}${video ? '&video=1' : ''}`,
        type: 'popup',
        width: 460,
        height: video ? 460 : 420,
        focused: true,
      })
      .then((win) => (windowId = win.id), () => finish(false));
  });
  approvals.set(key, entry);
  return entry.promise;
}

chrome.runtime.onMessage.addListener((message, sender) => {
  // Only this extension's own pages are listened to.
  if (sender.id !== chrome.runtime.id || sender.tab?.url?.startsWith('http')) return;
  if (message?.type === 'approval') approvals.get(approvalKey(message.host, message.video === true))?.resolve(message.granted === true);
  if (message?.type === 'connect') connect();
  if (message?.type === 'forget-helper') {
    chrome.storage.local.remove('helper').then(() => {
      socket?.close();
      setTimeout(connect, 300);
    });
  }
});
