# Realtime Fetch browser extension: signed-in pages

Lets your AI tool read pages you are signed in to, in your own browser.

The hosted `scrape` tool reads public pages from Realtime Fetch's servers, so it sees what a
signed-out visitor sees. This extension covers the rest: when your AI tool asks for a page behind a
login, the page is opened in your browser, in the session you already have, turned into markdown on
your computer and handed to your AI tool.

- **The page stays on your computer.** The page and its address are not sent to Realtime Fetch. No
  password or cookie is read by the extension or the helper.
- **You approve each site.** The first time a site is asked for, a window asks you to allow it, and
  your browser confirms. Remove a site at any time in the extension's settings.
- **It does not act for you.** It opens a page and reads it. It cannot click, type or submit anything.
- **Saves a video when you ask.** "Download the video on https://example.com/lesson-4" saves it to
  your Downloads folder, on pages you are signed in to as well. It saves plain video files (MP4,
  WebM) and unprotected HLS streams. It does not save video protected by DRM (paid streaming
  services), live streams or YouTube videos. The first time, your browser asks you to let the
  extension manage downloads.
- **Scrolls for more.** A page that loads more as you scroll (a feed, a photo grid) is scrolled to
  its end up to 20 times, and what it loads is read too. While it scrolls, the page sits in a small
  window of its own behind the one you are using, which closes when the page has been read.
- **Human-paced.** One page at a time, at least 3 seconds apart on the same site, at most 60 pages
  an hour per site. It is not a crawler.
- **Sensitive sites are blocked.** Email, banking and money, health and account-security sites are
  refused unless you unblock one yourself in the settings.

Each page delivered, and each video saved, counts as one scrape on your Realtime Fetch account, at the same price as any
other scrape and out of the same free allowance. To count it, the helper sends Realtime Fetch an
empty request before the page is opened: not which page, and never what it said. Realtime Fetch
answers with a signed permit for one page, and the extension reads nothing without one. A page that
fails to load, is refused, or turns out to be a sign-in page or the site's error page (such as "not
found") does not use up its permit: the count
is kept for up to a week and pays for the next page you read.

## Install

Works in Chrome, Edge, Brave and other Chromium browsers (version 120 or newer).

1. Add the extension to your browser from the
   [Chrome Web Store](https://chromewebstore.google.com/detail/realtime-fetch-signed-in/clogpoegkdenhnhbiogjdflpheconghc).
   Edge and Brave install it from the same page; Edge asks you to allow extensions from other stores
   first. To run it from source instead, open `chrome://extensions`, turn on **Developer mode**,
   choose **Load unpacked** and pick this folder; a copy loaded this way still needs a permit from
   the hosted service unless you change `permit-key.js` (see [SELF_HOST.md](../../SELF_HOST.md)).
2. Install the Realtime Fetch plugin in Claude Code (`/plugin install realtime@realtime`) if you have
   not already. From version 1.3.0 it starts the local helper for you.
3. The first time you ask for a signed-in page, a Realtime Fetch page opens in your browser. Sign in
   and choose **Allow**, so that the pages you read are counted on your account. If you have set
   `REALTIME_API_KEY`, that key is used and this step is skipped.

Click the extension's icon to open its settings. **Connection** shows **Connected** once your AI
tool is running.

For another AI tool that can run a local MCP server, add the helper yourself. It is the
[realtimefetch-browser](https://www.npmjs.com/package/realtimefetch-browser) package on npm
(Node 18 or newer), so there is nothing to download first:

```json
{
  "mcpServers": {
    "realtime-browser": {
      "command": "npx",
      "args": ["-y", "realtimefetch-browser"]
    }
  }
}
```

The helper reads two optional environment variables: `REALTIME_API_KEY`, to count reads with your
API key without signing in through the browser, and `REALTIME_API_URL`, for a
[self-hosted server](../../SELF_HOST.md). A self-hosted server without accounts counts nothing.

## Use

Ask for the page: "read my saved listings at https://example.com/saved". The tool is
`scrape_signed_in`. The first time a site comes up you are asked to allow it.

A long feed ends with a note when it was still loading more after 20 scrolls: what you got is then
the newest part, not all of it.

If the result says the page looks like a sign-in page, sign in to the site in your browser and ask
again.

## Save a video

Ask for it: "download the video on https://example.com/lesson-4". The tool is `download_video`
(extension 0.4.0 and helper 0.3.0, or newer). The page is opened the same way as for reading, the
videos it offers are found, and the main one is saved to your Downloads folder under the page's
title. The answer gives the path of the file and lists any other videos on the page, which you can
ask for by number.

- A plain file is downloaded by the browser itself. If the site serves it only to its own page, it
  is fetched from inside the page instead.
- An HLS stream is fetched piece by piece inside the page and joined into one file: an `.mp4` when
  the stream is fragmented MP4, otherwise an MPEG-TS file (`.ts`), which VLC and most editors play.
  A stream joined this way can be up to 2 GB.
- A large file may still be downloading when the answer comes back. It then says so, and the
  browser's downloads list shows the progress.

| Result | Meaning |
| --- | --- |
| `NO_VIDEO` | No video was found. If you must be signed in to see it, sign in to the site and ask again. A player embedded from another site is named in the answer; ask for that address. |
| `DRM_PROTECTED` | The video is encrypted with DRM. It is not saved. |
| `STREAM_NOT_SUPPORTED` | The stream is not one that can be joined in the browser: MPEG-DASH, or sound and picture sent separately. |
| `LIVE_STREAM` | A live stream has no end to save. |
| `SITE_NOT_SUPPORTED` | Videos on that site (YouTube) are not saved, under its terms and the Chrome Web Store's. |
| `TOO_LARGE` | A stream over 2 GB, or one that took more than 8 minutes to fetch. |
| `DOWNLOAD_FAILED`, `NOT_A_VIDEO` | The site refused the download or answered with a web page. Sign in to the site and ask again. |

None of these is counted. Save only videos you have the right to keep: the site's terms and
copyright still apply to you.

## How it works

```
AI tool  <- MCP (stdio) ->  local helper  <- WebSocket, 127.0.0.1 only ->  extension  ->  background tab
```

| File | What it does |
| --- | --- |
| `background.js` | Connects to the helper, checks the blocked list and the site permission, paces reads, opens the page in a background tab, reads it, scrolls it for more in a window of its own, and closes it. |
| `videos.js` | Runs in the page a video is wanted from. Lists the videos the page offers, and fetches a stream (or a file its site serves only to its own page) inside the page as one file. |
| `extract.js` | Runs in the page. Scrolls it to its end when asked, and turns a copy of it into markdown, the same way as the API (`apps/api/src/extract.ts`). |
| `sites.js` | The sites blocked by default. |
| `approve.html`, `approve.js` | The window that asks you to allow a site. |
| `options.html`, `options.js` | Settings: connection, allowed sites, unblocked sites, recently read pages. |
| `vendor/` | Mozilla Readability (Apache-2.0), Turndown and its GFM plugin (MIT), unmodified. |
| [`../plugin/local/server.mjs`](../plugin/local/server.mjs) | The helper: an MCP server with the `scrape_signed_in` and `download_video` tools. Signs in to your Realtime Fetch account and counts each page delivered and each video saved. No dependencies. |
| [`store/`](store) | The Chrome Web Store listing text and screenshots. `node scripts/package-extension.mjs` builds the zip to upload. |

Safeguards in the connection:

- The helper listens on `127.0.0.1` only and accepts a WebSocket only from a browser extension. The
  first extension to connect is remembered, and others are refused.
- The extension remembers the first helper it met and refuses any other, so another program that
  takes the port cannot ask for pages. **Forget helper** in the settings resets this, and
  `npx -y realtimefetch-browser --forget` resets the helper's side.
- Allowing a site grants Chrome's own site permission for that one host. Without it the extension
  cannot read the page at all.
- The helper's sign-in to Realtime Fetch is kept in `~/.realtimefetch/local.json`, readable only by
  you. The count it sends (`POST /v1/local-read`) has an empty body.

The site's own terms still apply to you. Some sites do not allow automated reading even of your own
account, so use it for the occasional page you would otherwise copy and paste.

## Tests

```
node --test apps/plugin/local/test/*.test.mjs
```

Needs Node 22 or newer. The tests cover the helper with a stand-in for the extension and for the
API. `node apps/extension/test/videos.e2e.mjs` saves videos through the real extension in a real
Chromium (it needs ffmpeg and a Chromium installed by Playwright, and is not part of CI). `apps/api/test/localHelper.test.ts` runs the helper against the real API: sign-in, then billing.
