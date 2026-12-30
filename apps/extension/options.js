// Settings page: connection state, allowed sites, unblocked sites and the list of recent reads.
import { blockedCategory, cleanHost, originPattern } from './sites.js';

const $ = (id) => document.getElementById(id);

const STATUS = {
  connected: ['ok', 'Connected', 'Your AI tool can ask for pages on the sites you allowed.'],
  disconnected: [
    'off',
    'Not connected',
    'The Realtime Fetch helper is not running. It starts with your AI tool once the Realtime Fetch plugin is installed. This page checks again every few seconds.',
  ],
  'unknown-helper': [
    'bad',
    'Different helper',
    'A helper other than the one this extension first paired with is running, so nothing is read. If you reinstalled the plugin or reset it, choose "Forget helper".',
  ],
};

function row(label, button, onClick, extra) {
  const li = document.createElement('li');
  const span = document.createElement('span');
  span.textContent = label;
  li.append(span);
  if (extra) li.append(extra);
  if (button) {
    const b = document.createElement('button');
    b.className = 'small';
    b.textContent = button;
    b.addEventListener('click', onClick);
    li.append(b);
  }
  return li;
}

function fill(list, rows, emptyText) {
  list.replaceChildren(...(rows.length ? rows : [Object.assign(document.createElement('li'), { className: 'empty', textContent: emptyText })]));
}

async function showStatus() {
  const { status = 'disconnected' } = await chrome.storage.session.get('status');
  const [kind, label, help] = STATUS[status] ?? STATUS.disconnected;
  $('status').className = `status ${kind}`;
  $('status').textContent = label;
  $('status-help').textContent = help;
}

async function showAllowed() {
  const { origins = [] } = await chrome.permissions.getAll();
  const hosts = origins.map((o) => /^\*:\/\/([^/]+)\/\*$/.exec(o)?.[1]).filter(Boolean).sort();
  fill(
    $('allowed'),
    hosts.map((host) => row(host, 'Remove', async () => {
      await chrome.permissions.remove({ origins: [originPattern(host)] });
      showAllowed();
    })),
    'No sites yet.',
  );
}

async function showUnblocked() {
  const { unblocked = [] } = await chrome.storage.local.get('unblocked');
  fill(
    $('unblocked'),
    unblocked.map((host) => row(host, 'Block again', async () => {
      await chrome.storage.local.set({ unblocked: unblocked.filter((h) => h !== host) });
      await chrome.permissions.remove({ origins: [originPattern(host)] }).catch(() => {});
      showUnblocked();
      showAllowed();
    })),
    'Nothing unblocked.',
  );
}

async function showRecent() {
  const { recent = [] } = await chrome.storage.local.get('recent');
  fill(
    $('recent'),
    recent.map(({ at, url, saved }) => {
      const time = document.createElement('time');
      time.textContent = new Date(at).toLocaleString();
      return row(saved ? `${url} (video saved as ${saved})` : url, undefined, undefined, time);
    }),
    'Nothing read yet.',
  );
}

$('allow-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const host = cleanHost($('allow-host').value);
  const error = $('allow-error');
  error.textContent = '';
  if (!host) return (error.textContent = 'Enter a site, for example example.com.');
  const category = blockedCategory(host);
  const { unblocked = [] } = await chrome.storage.local.get('unblocked').catch(() => ({}));
  if (category && !unblocked.includes(host)) {
    return (error.textContent = `${host} is ${category} site, which is blocked by default. Unblock it below first.`);
  }
  try {
    if (await chrome.permissions.request({ origins: [originPattern(host)] })) $('allow-host').value = '';
  } catch (err) {
    error.textContent = `The browser refused: ${err.message}`;
  }
  showAllowed();
});

$('unblock-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const host = cleanHost($('unblock-host').value);
  const error = $('unblock-error');
  error.textContent = '';
  if (!host) return (error.textContent = 'Enter a site, for example mail.example.com.');
  const category = blockedCategory(host);
  if (!category) return (error.textContent = `${host} is not blocked. Allow it above.`);
  if (!confirm(`${host} is ${category} site. Your AI tool would be able to read what you can see there when it asks. Unblock it?`)) return;
  const { unblocked = [] } = await chrome.storage.local.get('unblocked');
  await chrome.storage.local.set({ unblocked: [...new Set([...unblocked, host])].sort() });
  $('unblock-host').value = '';
  showUnblocked();
});

$('clear-recent').addEventListener('click', async () => {
  await chrome.storage.local.set({ recent: [] });
  showRecent();
});

$('forget').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'forget-helper' }).catch(() => {}));

chrome.storage.onChanged.addListener((changes) => {
  if (changes.status) showStatus();
  if (changes.recent) showRecent();
});
chrome.permissions.onAdded.addListener(showAllowed);
chrome.permissions.onRemoved.addListener(showAllowed);

// Opening this page wakes the extension and has it look for the helper straight away.
const look = () => chrome.runtime.sendMessage({ type: 'connect' }).catch(() => {});
look();
setInterval(look, 5_000);

showStatus();
showAllowed();
showUnblocked();
showRecent();
