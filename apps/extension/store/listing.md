# Chrome Web Store listing

Published on 10 December 2026 (version 0.2.0); version 0.4.0 live since 31 December 2026:
https://chromewebstore.google.com/detail/realtime-fetch-signed-in/clogpoegkdenhnhbiogjdflpheconghc

The text and files for the store listing of this extension. Paste each part into the field named in
its heading. Build the zip to upload with `node scripts/package-extension.mjs`.

## Store listing tab

### Title (from the package)

Realtime Fetch: signed-in pages

### Summary (from the package)

Lets your AI tool read pages you are signed in to, and save videos from them, in your own browser. You approve each site.

### Description

Realtime Fetch lets AI tools such as Claude Code read a web page at the moment you ask. This extension adds the pages you have to be signed in to.

When your AI tool asks for a page behind a login, the page is opened in a background tab in your own browser, in the session you already have. It is turned into clean text on your computer and handed to your AI tool. The tab is then closed. A page that loads more as you scroll, such as a feed or a photo grid, is scrolled down so that what it loads is read too; while it scrolls it sits in a small window of its own, which closes when the page has been read.

When you ask your AI tool to download a video from a page, the page is opened the same way and the video is saved to your Downloads folder. It saves plain video files and unprotected HLS streams. It does not save video protected by DRM, live streams or YouTube videos.

What it does
• Saves a video from a page to your Downloads folder, when you ask your AI tool for it.
• Reads one page at a time, when your AI tool asks for it.
• Asks you to allow each site the first time. Your browser confirms, and you can remove a site at any time in the settings.
• Keeps a list of the last 50 pages it read, in your browser only, so you can see what was read.

What it does not do
• It does not send the page, a video, their addresses, your passwords or your cookies to Realtime Fetch or anyone else.
• It does not click, type, fill in forms or submit anything. It reads, scrolling down where a page loads more as it is scrolled, and saves a video when you ask for one.
• It does not crawl. Reads are paced: at least 3 seconds apart on a site, at most 60 pages an hour per site.
• It does not read email, banking, health or account-security sites unless you unblock one yourself.
• It does not read any site you have not allowed.

What you need
• A small helper program on your computer that the extension talks to. The Realtime Fetch plugin for Claude Code starts it for you. In another AI tool that can run a local MCP server, such as Cursor, VS Code, Codex or Gemini CLI, add it as an MCP server with the command: npx -y realtimefetch-browser (it needs Node 18 or newer). Setup: https://realtimefetch.com/docs#signed-in
• A Realtime Fetch account. Each page delivered counts as one scrape (your first 100 are free, then $0.01 each). To count it, the helper tells Realtime Fetch only that a page is being read, not which page.

The extension and the helper are open source: https://github.com/madchops1/realtime

### Category

Developer Tools

### Language

English

### Store icon

`icon-128.png` (128x128 PNG, artwork 96x96 with 16 px of transparent padding)

### Screenshots (1280x800)

1. `screenshot-1-allow-a-site.png`: the window that asks you to allow a site
2. `screenshot-2-settings.png`: the settings page and connection status
3. `screenshot-3-sites.png`: the sites you allowed and the sites blocked by default
4. `screenshot-4-recent.png`: the list of recently read pages

### Additional fields

- Homepage URL: https://realtimefetch.com
- Support URL: https://realtimefetch.com/docs#signed-in (support email: support@realtimefetch.com)

## Privacy tab

### Single purpose description

Fetches content from a web page in the user's own browser when the user's AI tool asks for it, on sites the user has allowed: the page's text is handed to that AI tool on the same computer, and a video on the page is saved to the user's Downloads folder.

### Permission justifications

**scripting**
Used to read the content of the page the user's AI tool asked for. After the page loads in a background tab, the extension runs its own bundled script in that tab to turn the page into text. The script only reads the page and, where the page loads more as it is scrolled, scrolls it down; it does not change the page's content, click or type. When the user asks for a video, a second bundled script lists the videos the page offers and, for a stream, fetches its pieces inside the page so they can be saved as one file.

**storage**
Stores the user's settings in the browser: the sites they unblocked, the list of the last 50 pages read (shown to the user in the settings page, and clearable), an identifier of the local helper program the extension is paired with, counters used to pace reads, and the identifiers of the read permits already used (so that one permit cannot be used for two pages; each is dropped when it expires).

**downloads (optional permission)**
Used to save a video from a page to the user's Downloads folder when the user asks their AI tool to download it. The permission is not requested at install. It is requested at runtime, together with access to the one site, in a window that names the site and the page, and only when the user clicks "Allow this site". The extension uses chrome.downloads.download to save the video, chrome.downloads.search to follow that one download, and cancel and erase to remove it if what arrived is not a video. It does not read or change the user's other downloads. Videos on YouTube are refused, as are videos protected by DRM.

**alarms**
Wakes the background worker every 30 seconds to check whether the local helper program has started, so the extension is connected when the user's AI tool asks for a page.

**Host permission (optional_host_permissions: `*://*/*`)**
The extension requests no site access at install. Site access is requested at runtime, one host at a time, when the user's AI tool first asks for a page on that host: the extension shows a window naming the host and the page, and calls chrome.permissions.request for that single host (for example `*://www.example.com/*`) only when the user clicks "Allow this site". The broad optional pattern is needed because the extension cannot know in advance which sites a user will want read. The user can remove any site in the settings page, which calls chrome.permissions.remove.

### Remote code

No, I am not using remote code. All scripts are in the package. `vendor/` holds unmodified, unminified copies of Mozilla Readability, Turndown and turndown-plugin-gfm.

### Data usage

What the extension handles:

- **Website content.** The text of pages on sites the user allowed, read when the user's AI tool asks. It is passed to a helper program on the same computer (WebSocket to 127.0.0.1) and from there to the user's AI tool. It is not sent to the developer or any server by the extension.
- **Web history.** The addresses of the last 50 pages the extension itself read, kept in the browser's local storage and shown to the user. Not transmitted.

It does not handle personally identifiable information, health information, financial and payment information, authentication information, personal communications, location or user activity as categories of their own. Email, banking, health and account-security sites are blocked by default.

Certifications that apply: the data is not sold to third parties, is not used or transferred for purposes unrelated to the extension's single purpose, and is not used or transferred to determine creditworthiness or for lending purposes.

### Privacy policy URL

https://realtimefetch.com/privacy

## Distribution tab

- Visibility: Public
- Regions: All regions
- Not a paid item. The extension is free; the Realtime Fetch service it is used with is billed separately on realtimefetch.com.

## Test instructions tab

Username and password are left empty. The "Additional instructions" field holds at most 500
characters, so the text is short. The dashboard's copy carries the real API key of the reviewers'
test account in place of `REVIEWER_KEY` (40 characters, which brings the text to 461). Do not put
that key in this file.

```
Needs Node.js 18+.
1. Download https://github.com/madchops1/realtime
2. In that folder run:
node apps/plugin/local/test/demo.mjs https://example.com/ --key=REVIEWER_KEY
3. A window asks to allow example.com. Click "Allow this site" and confirm Chrome's prompt.
4. The page's text prints in the terminal. The extension's settings (click its icon) list it under "Recently read".
The key is a test account's. No other sign-in is needed.
```
