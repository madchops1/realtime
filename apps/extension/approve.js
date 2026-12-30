// The window that asks the user to allow one site. The answer is Chrome's own site permission, so
// the extension cannot read a site the user has not allowed here.
import { originPattern } from './sites.js';

const params = new URLSearchParams(location.search);
const host = params.get('host') ?? '';
document.getElementById('host').textContent = host;
document.getElementById('host2').textContent = host;
document.getElementById('host3').textContent = host;
document.getElementById('url').textContent = params.get('url') ?? '';
// Asked for a video: the same window, worded for saving, and it asks for the downloads permission too.
const video = params.get('video') === '1';
if (video) {
  document.title = 'Allow Realtime Fetch to save videos from this site?';
  document.getElementById('verb').textContent = 'saving videos from';
  document.getElementById('asked').textContent = 'Your AI tool asked to save a video from this page, using the sign-in already in this browser:';
  document.getElementById('read-terms').hidden = true;
  document.getElementById('video-terms').hidden = false;
}

const answer = async (granted) => {
  await chrome.runtime.sendMessage({ type: 'approval', host, video, granted }).catch(() => {});
  window.close();
};

document.getElementById('deny').addEventListener('click', () => answer(false));
document.getElementById('allow').addEventListener('click', async () => {
  try {
    // Must be called from this click: the browser shows its own confirmation.
    answer(await chrome.permissions.request({ origins: [originPattern(host)], ...(video ? { permissions: ['downloads'] } : {}) }));
  } catch (err) {
    document.getElementById('error').textContent = `The browser refused: ${err.message}`;
  }
});
