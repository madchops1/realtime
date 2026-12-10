// The window that asks the user to allow one site. The answer is Chrome's own site permission, so
// the extension cannot read a site the user has not allowed here.
import { originPattern } from './sites.js';

const params = new URLSearchParams(location.search);
const host = params.get('host') ?? '';
document.getElementById('host').textContent = host;
document.getElementById('host2').textContent = host;
document.getElementById('url').textContent = params.get('url') ?? '';

const answer = async (granted) => {
  await chrome.runtime.sendMessage({ type: 'approval', host, granted }).catch(() => {});
  window.close();
};

document.getElementById('deny').addEventListener('click', () => answer(false));
document.getElementById('allow').addEventListener('click', async () => {
  try {
    // Must be called from this click: the browser shows its own confirmation.
    answer(await chrome.permissions.request({ origins: [originPattern(host)] }));
  } catch (err) {
    document.getElementById('error').textContent = `The browser refused: ${err.message}`;
  }
});
