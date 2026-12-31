<h3 align="center">
  <a name="readme-top"></a>
  <img
    src="https://raw.githubusercontent.com/madchops1/realtime/main/apps/plugin/.claude-plugin/icon.png"
    height="200"
    alt="Realtime Fetch"
  >
</h3>

<div align="center">
  <a href="https://github.com/madchops1/realtime/blob/main/LICENSE">
    <img src="https://img.shields.io/github/license/madchops1/realtime" alt="License">
  </a>
  <a href="https://github.com/madchops1/realtime/stargazers">
    <img src="https://img.shields.io/github/stars/madchops1/realtime" alt="GitHub stars">
  </a>
  <a href="https://pepy.tech/project/realtimefetch">
    <img src="https://img.shields.io/pepy/dt/realtimefetch?label=pip%20downloads" alt="PyPI downloads">
  </a>
  <a href="https://www.npmjs.com/package/realtimefetch">
    <img src="https://img.shields.io/npm/dt/realtimefetch?label=npm%20downloads" alt="npm downloads">
  </a>
  <a href="https://github.com/madchops1/realtime/graphs/contributors">
    <img src="https://img.shields.io/github/contributors/madchops1/realtime.svg" alt="GitHub Contributors">
  </a>
  <a href="https://glama.ai/mcp/servers/madchops1/realtime">
    <img src="https://glama.ai/mcp/servers/madchops1/realtime/badges/score.svg" alt="madchops1/realtime MCP server">
  </a>
  <a href="https://mcprush.com/to/realtime-fetch-mcp?ref=badge">
    <img src="https://mcprush.com/badge/realtime-fetch-mcp/compact.svg" alt="Realtime Fetch MCP server on mcprush">
  </a>
  <a href="https://realtimefetch.com">
    <img src="https://img.shields.io/badge/Visit-realtimefetch.com-1f3cff" alt="Visit realtimefetch.com">
  </a>
</div>

<div>
  <p align="center">
    <a href="https://www.youtube.com/@RealtimeFetch">
      <img src="https://img.shields.io/badge/Subscribe%20on%20YouTube-FF0000?style=for-the-badge&logo=youtube&logoColor=white" alt="Subscribe on YouTube" />
    </a>
    <a href="https://www.instagram.com/realtimefetch">
      <img src="https://img.shields.io/badge/Follow%20on%20Instagram-E4405F?style=for-the-badge&logo=instagram&logoColor=white" alt="Follow on Instagram" />
    </a>
    <a href="https://www.tiktok.com/@realtimefetch">
      <img src="https://img.shields.io/badge/Follow%20on%20TikTok-000000?style=for-the-badge&logo=tiktok&logoColor=white" alt="Follow on TikTok" />
    </a>
  </p>
</div>

---

# **Realtime Fetch**

**Paste a link. Your AI reads the page.**

Realtime Fetch gives Claude, ChatGPT, Cursor and other AI tools the live contents of any public web page, and of the pages you are signed in to. AI tools answer questions about web pages from memory, from a stale index, or not at all. Realtime Fetch reads the page at the moment you ask and hands your AI the main content as clean markdown, with menus and other page chrome stripped. Pages that build their content with JavaScript are rendered in a real browser first.

**Pages behind a login are built in.** Your orders, your saved listings, a members' forum: they are
read in your own browser, in the session you already have, with your approval for each site. No
password, cookie or page is sent to us. See [Read pages behind a login](#read-pages-behind-a-login).

You can use Realtime Fetch four ways. This repo holds the code for all four.

- **[The plugin](#install-the-plugin).** One install per AI tool, one account for all of them. Sign in through your browser, with no API key to copy.
- **[The browser extension](#read-pages-behind-a-login).** Adds the pages you are signed in to, read in your own browser.
- **[The API](#use-the-api).** For your own code: `POST /v1/scrape` with a URL, get JSON back.
- **[Self-hosting](#self-hosting).** Run the scraper from `apps/api` on your own machine or infrastructure.

Try it now in Claude Code. Your first 100 scrapes are free and need no card:

```
/plugin marketplace add madchops1/realtime
/plugin install realtime@realtime
```

_If it saves you a copy and paste, a star helps others find it._

<a href="https://github.com/madchops1/realtime">
  <img src="https://img.shields.io/github/stars/madchops1/realtime.svg?style=social&label=Star&maxAge=2592000" alt="GitHub stars">
</a>

---

## Install the plugin

Sign up at [realtimefetch.com](https://realtimefetch.com) with Google or GitHub. Your first 100
scrapes are free and need no card. You can also skip this step: signing in from a tool for the first
time creates the account.

Every tool below then signs in through your browser: there is no API key to copy or set. If a
tool's sign-in does not work for you, or it runs on a machine with no browser, you can
[send your API key instead](#use-your-api-key-instead).

### Claude Code

The full plugin: links you paste are read automatically (up to 3 per prompt), and Claude gets a
`scrape` tool for any other page.

```
/plugin marketplace add madchops1/realtime
/plugin install realtime@realtime
```

Then run `/mcp`, choose **realtime** and sign in. A Realtime Fetch page opens in your browser: sign
in and choose **Allow**. No API key is needed.

The plugin also adds two commands and two skills:

| | What it does |
| --- | --- |
| `/realtime:setup` | Checks the connection and gives the sign-in steps if it is missing. |
| `/realtime:scrape <url>` | Reads one page now. Add a question after the URL to have it answered from the page. |
| `realtime` skill | Teaches Claude when to use `scrape` and how to handle JavaScript pages, stale copies and long pages. |
| `read-docs` skill | Answers a question from a library's live documentation, reading at most 5 pages. |

### Claude (web and desktop)

1. Open **Customize → Connectors → Add → Add custom connector**.
2. Enter the URL `https://api.realtimefetch.com/mcp` and choose **Connect**.
3. On the Realtime Fetch page that opens, sign in or paste your API key, and choose **Allow**.

### ChatGPT

1. Open [chatgpt.com/plugins](https://chatgpt.com/plugins), choose **+**, then **Add custom MCP server**.
2. Enter the URL `https://api.realtimefetch.com/mcp` and leave authentication on **OAuth**.
3. Tick **I understand and want to continue** and choose **Create as a plugin**.
4. On the Realtime Fetch page that opens, sign in or paste your API key, and choose **Allow**.
5. Install the plugin, start a new chat, type `@` and choose Realtime Fetch.

### Cursor

`~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "realtime": {
      "url": "https://api.realtimefetch.com/mcp"
    }
  }
}
```

Then open Cursor's MCP settings. **realtime** is listed as needing authentication: choose it, sign in
on the Realtime Fetch page that opens and choose **Allow**.

### VS Code (GitHub Copilot)

`.mcp.json` in your workspace root:

```json
{
  "mcpServers": {
    "realtime": {
      "type": "http",
      "url": "https://api.realtimefetch.com/mcp"
    }
  }
}
```

When the server starts, VS Code asks to sign in to it. Allow that, then sign in on the Realtime Fetch
page and choose **Allow**.

### Codex

```sh
codex mcp add realtime --url https://api.realtimefetch.com/mcp
codex mcp login realtime
```

The second command opens the Realtime Fetch page: sign in and choose **Allow**.

### Gemini CLI

```sh
gemini mcp add --transport http realtime https://api.realtimefetch.com/mcp
```

Then start Gemini CLI and run `/mcp auth realtime`. Sign in on the Realtime Fetch page that opens
and choose **Allow**.

### Cline

In the Cline panel, open **MCP Servers**, then the **Remote Servers** tab:

1. Server Name: `realtime`
2. Server URL: `https://api.realtimefetch.com/mcp`
3. Transport Type: **Streamable HTTP**
4. Choose **Add Server**.

Or add it to `cline_mcp_settings.json` yourself (**MCP Servers → Configure → Configure MCP
Servers**). The `type` line is needed: without it Cline uses the older SSE transport.

```json
{
  "mcpServers": {
    "realtime": {
      "type": "streamableHttp",
      "url": "https://api.realtimefetch.com/mcp"
    }
  }
}
```

Cline then asks you to sign in to the server. Sign in on the Realtime Fetch page that opens and
choose **Allow**.

In the Cline CLI:

```sh
cline mcp add realtime https://api.realtimefetch.com/mcp --transport http --yes
```

Then run `cline mcp`, choose **Authorize OAuth** and pick **realtime**.

### How signing in works

Each tool signs in with OAuth: it gets its own token and never sees your API key. Rotating your key
on the [account page](https://realtimefetch.com/account) disconnects every connected tool, and each
one signs in again.

### Use your API key instead

Any tool can send your API key in place of the browser sign-in. The key starts with `rt_live_` and
is shown once, on the account page you land on after signing up. If you did not keep it, choose
**Rotate API key** on the [account page](https://realtimefetch.com/account) to get a new one.

Set it in your shell profile (`~/.zshrc` or `~/.bashrc`) and restart the tool:

```sh
export REALTIME_API_KEY="rt_live_..."
```

Then add it to the tool's server entry:

| Tool | What to add |
| --- | --- |
| Claude Code | `claude mcp add --transport http realtime https://api.realtimefetch.com/mcp --header "Authorization: Bearer $REALTIME_API_KEY"` |
| Cursor | `"headers": { "Authorization": "Bearer ${env:REALTIME_API_KEY}" }` |
| VS Code | `"headers": { "Authorization": "Bearer ${REALTIME_API_KEY}" }` |
| Codex | `--bearer-token-env-var REALTIME_API_KEY` on `codex mcp add` |
| Gemini CLI | `--header "Authorization: Bearer $REALTIME_API_KEY"` on `gemini mcp add` |
| Cline | `"headers": { "Authorization": "Bearer rt_live_..." }`, with the key itself in place of `rt_live_...` |

### Anything else

Any MCP client that speaks Streamable HTTP can connect to `https://api.realtimefetch.com/mcp`, either
by signing in with OAuth (the client needs only the URL and opens the sign-in page for you) or with
your API key in an `Authorization: Bearer` or `x-api-key` header. Windsurf and the rest are covered
in the [install guides](https://realtimefetch.com/docs#install).

---

## Read pages behind a login

The `scrape` tool reads public pages from our servers, so it sees what a signed-out visitor sees.
For a page you have to be signed in to, the [browser extension](apps/extension) reads it in your own
browser instead.

- **The page stays on your computer.** It is opened in the session you already have, turned into
  markdown locally and handed to your AI tool. No password, cookie, page or page address is sent to
  Realtime Fetch.
- **You approve each site**, once, and can remove it at any time.
- **Read-only and human-paced.** It cannot click, type or submit, and it reads one page at a time.
- **Email, banking, health and account-security sites are blocked** unless you unblock one yourself.
- **Same price.** Each page delivered counts as one scrape on your account. Realtime Fetch is told
  only that a page was read, not which one.

Add the extension from the
[Chrome Web Store](https://chromewebstore.google.com/detail/realtime-fetch-signed-in/clogpoegkdenhnhbiogjdflpheconghc).
The Claude Code plugin (1.3.0 or newer) starts the local helper and adds the
`scrape_signed_in` tool. Then ask: "read my saved listings at https://example.com/saved". The first
time, a Realtime Fetch page opens so you can sign in and choose **Allow**.

In another AI tool that can run a local MCP server, such as Cursor, VS Code or Codex, add the helper
with `npx -y realtimefetch-browser`. [apps/extension/README.md](apps/extension/README.md) has that
setup and explains how it works.

## Use the API

Your own code authenticates with your API key (see
[where to find it](#use-your-api-key-instead)), as a bearer token or in an `x-api-key` header.

```sh
curl https://api.realtimefetch.com/v1/scrape \
  -H "Authorization: Bearer $REALTIME_API_KEY" \
  -H "content-type: application/json" \
  -d '{"url": "https://quotes.toscrape.com/js/"}'
```

```json
{
  "success": true,
  "data": {
    "url": "https://quotes.toscrape.com/js/",
    "statusCode": 200,
    "renderedWith": "browser",
    "fetchedAt": "2026-12-02T20:30:18.557Z",
    "cached": false,
    "metadata": { "title": "Quotes to Scrape", "language": "en" },
    "markdown": "“The world as we have created it is a process of our thinking…” by Albert Einstein\n\n…"
  }
}
```

There is a client package for [Python](sdks/python) and for [Node](sdks/node). Both read
`REALTIME_API_KEY` from the environment.

```sh
pip install realtimefetch
```

```python
from realtimefetch import RealtimeFetch

print(RealtimeFetch().markdown("https://quotes.toscrape.com/js/"))
```

```sh
npm install realtimefetch
```

```js
import { RealtimeFetch } from 'realtimefetch';

console.log(await new RealtimeFetch().markdown('https://quotes.toscrape.com/js/'));
```

Request options, response fields and error codes are in the
[API reference](https://realtimefetch.com/docs#scrape). Runnable versions in curl, Node and Python
with no package to install are in [`examples/`](examples).

---

## What runs where

| | Hosted | Self-hosted |
| --- | --- | --- |
| Setup | Sign up with Google or GitHub | Run `apps/api` yourself |
| Price | 100 free scrapes, then $0.01 per page returned; errors and cached repeats are free | Your own compute |
| Browsers | Managed | You run headless Chromium |
| Plugin and MCP server | ✅ | ✅ |
| Signed-in pages, read in your own browser | ✅ | ✅ |
| Accounts, limits, billing | ✅ | |

---

## Self-hosting

The scraping API and MCP server in [`apps/api`](apps/api) run as a plain Node server with headless
Chromium beside it. If you'd rather not run anything yourself,
[realtimefetch.com](https://realtimefetch.com) gives you the same scraper with no setup.

```sh
cd apps/api
npm install
npx playwright-core install chromium-headless-shell
npm run dev          # http://127.0.0.1:3040
```

[SELF_HOST.md](SELF_HOST.md) covers configuration, pointing the plugin at your own server and
running it in production.

---

## Repository layout

| Path | What it is |
| --- | --- |
| [`apps/api`](apps/api) | The scraping API and MCP server (TypeScript, Fastify). Runs as a plain server locally and as an AWS Lambda function in production. |
| [`apps/plugin`](apps/plugin) | The Claude Code plugin: a prompt hook that reads pasted links, the MCP connection, two skills, two commands and the local helper for signed-in pages. |
| [`apps/extension`](apps/extension) | The browser extension that reads pages behind a login in your own browser, with your approval for each site. |
| [`apps/plugin-directory`](apps/plugin-directory) | The copy of the plugin submitted to Anthropic's plugin directory: skills, commands and the MCP connection, without the prompt hook. Generated by `scripts/build-directory-plugin.mjs`. |
| [`apps/site`](apps/site) | realtimefetch.com: the site, docs, signup and account pages. Static, no build step. |
| [`examples`](examples) | Small runnable examples of calling the API. |
| [`sdks`](sdks) | The client packages: [`realtimefetch` on PyPI](https://pypi.org/project/realtimefetch/) and [`realtimefetch` on npm](https://www.npmjs.com/package/realtimefetch). |
| [`infra`](infra) | AWS CDK stack for the hosted service. See [infra/README.md](infra/README.md). |
| `.claude-plugin` | Marketplace manifest, so the plugin installs with `/plugin marketplace add madchops1/realtime`. |

---

## Contributing

Bug reports and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers how to run each
part and what a pull request should include.

### Contributors

<a href="https://github.com/madchops1/realtime/graphs/contributors">
  <img alt="contributors" src="https://contrib.rocks/image?repo=madchops1/realtime"/>
</a>

---

## License

Realtime Fetch is licensed under the [GNU Affero General Public License v3.0](LICENSE). If you run a
modified version as a network service, the AGPL asks you to offer its source to your users.

The Claude Code plugin in [`apps/plugin`](apps/plugin) is [MIT licensed](apps/plugin/LICENSE), so it
can be bundled and redistributed freely.

---

**It is the sole responsibility of end users to respect websites' policies when scraping.** Users are
advised to adhere to applicable privacy policies and terms of use, and to the Realtime Fetch
[acceptable use policy](https://realtimefetch.com/acceptable-use) on the hosted service.

<p align="right" style="font-size: 14px; color: #555; margin-top: 20px;">
  <a href="#readme-top" style="text-decoration: none; color: #007bff; font-weight: bold;">
    ↑ Back to Top ↑
  </a>
</p>
