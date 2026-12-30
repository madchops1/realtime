# Realtime Fetch local helper

Lets your AI tool read pages you are signed in to, and save a video from a page, in your own
browser. This is the local MCP server that the [Realtime Fetch](https://realtimefetch.com) browser
extension talks to. It adds two tools, `scrape_signed_in` and `download_video`.

If you use the Realtime Fetch plugin for Claude Code, you do not need this package: the plugin
starts the same helper for you. It is for other AI tools that can run a local MCP server, such as
Cursor, VS Code, Codex, Gemini CLI, Windsurf and Cline.

## Set it up

1. Add the extension to your browser:
   [Realtime Fetch: signed-in pages](https://chromewebstore.google.com/detail/realtime-fetch-signed-in/clogpoegkdenhnhbiogjdflpheconghc)
   in the Chrome Web Store. It works in Chrome, Edge, Brave and other Chromium browsers.
2. Add the helper to your AI tool's MCP configuration:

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

3. Restart the tool and ask for a page behind a login, for example "read my saved listings at
   https://example.com/saved". The first time, a Realtime Fetch page opens in your browser: sign in
   and choose **Allow**, so the pages you read are counted on your account.

It needs Node 18 or later and has no dependencies.

## What it does

- **The page stays on your computer.** It is opened in the session you already have, turned into
  markdown in your browser and handed to your AI tool. The page and its address are not sent to
  Realtime Fetch, and the helper never sees a password or cookie.
- **You approve each site.** The first time a site is asked for, a window asks you to allow it.
- **It does not act for you.** It opens a page and reads it. It cannot click, type or submit anything.
- **Saves a video when you ask.** "Download the video on https://example.com/lesson-4" saves it to
  your Downloads folder: plain video files and unprotected HLS streams. Not video protected by DRM,
  live streams or YouTube videos. Needs version 0.4.0 of the extension.
- **Scrolls for more.** A page that loads more as you scroll (a feed, a photo grid) is scrolled to
  its end up to 20 times, and what it loads is read too. While it scrolls, the page sits in a small
  window of its own behind the one you are using, which closes when the page has been read. The
  `scroll` argument of `scrape_signed_in` asks for fewer or more scrolls, from 0 to 100.
- **Local only.** The helper listens on `127.0.0.1` and talks only to the extension.

Each page delivered, and each video saved, counts as one scrape on your Realtime Fetch account, at the same price as any
other scrape and out of the same free allowance.

## Options

| Environment variable | What it does |
| --- | --- |
| `REALTIME_API_KEY` | Counts reads with your API key, so you do not sign in through the browser. |
| `REALTIME_API_URL` | The address of a [self-hosted server](https://github.com/madchops1/realtime/blob/main/SELF_HOST.md). |

Run `npx realtimefetch-browser --forget` to forget the paired browser extension.

Full setup, results and how pages are counted: [realtimefetch.com/docs#signed-in](https://realtimefetch.com/docs#signed-in).
