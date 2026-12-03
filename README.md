<h1 align="center">Realtime Fetch</h1>

<p align="center">
  <strong>Paste a link. Your AI reads the page.</strong><br>
  A plugin that gives Claude, ChatGPT, Cursor and other AI tools the live contents of any public web page, as clean markdown.
</p>

<p align="center">
  <a href="https://realtimefetch.com">Website</a> ·
  <a href="https://realtimefetch.com/docs">Docs</a> ·
  <a href="https://realtimefetch.com/#pricing">Pricing</a> ·
  <a href="SELF_HOST.md">Self-host</a>
</p>

---

## What is Realtime Fetch?

AI tools answer questions about web pages from memory, from a stale index, or not at all. Realtime
Fetch reads the page at the moment you ask and hands your AI the main content as markdown, with
menus and other page chrome stripped. Pages that build their content with JavaScript are rendered in
a real browser first.

- **A plugin for your AI tools.** One install per tool, one account for all of them.
- **An HTTP API** for your own code: `POST /v1/scrape` with a URL, get JSON back.
- **Hosted or self-hosted.** Use [realtimefetch.com](https://realtimefetch.com): 100 free scrapes with no card, then $0.01 per page. Or run the scraper yourself.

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

### Anything else

Any MCP client that speaks Streamable HTTP can connect to `https://api.realtimefetch.com/mcp`, either
by signing in with OAuth (the client needs only the URL and opens the sign-in page for you) or with
your API key in an `Authorization: Bearer` or `x-api-key` header. Windsurf and the rest are covered
in the [install guides](https://realtimefetch.com/docs#install).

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

Request options, response fields and error codes are in the
[API reference](https://realtimefetch.com/docs#scrape). Runnable versions in curl, Node and Python
are in [`examples/`](examples).

## Hosted or self-hosted

| | Hosted | Self-hosted |
| --- | --- | --- |
| Setup | Sign up with Google or GitHub | Run `apps/api` yourself |
| Price | $0.01 per page returned; errors and cached repeats are free | Your own compute |
| Browsers | Managed | You run headless Chromium |
| Accounts, limits, billing | Included | Not included |

To run it yourself, see [SELF_HOST.md](SELF_HOST.md). The short version:

```sh
cd apps/api
npm install
npx playwright-core install chromium-headless-shell
npm run dev          # http://127.0.0.1:3040
```

## Repository layout

| Path | What it is |
| --- | --- |
| [`apps/api`](apps/api) | The scraping API and MCP server (TypeScript, Fastify). Runs as a plain server locally and as an AWS Lambda function in production. |
| [`apps/plugin`](apps/plugin) | The Claude Code plugin: a prompt hook that reads pasted links, the MCP connection, two skills and two commands. |
| [`apps/plugin-directory`](apps/plugin-directory) | The copy of the plugin submitted to Anthropic's plugin directory: skills, commands and the MCP connection, without the prompt hook. Generated by `scripts/build-directory-plugin.mjs`. |
| [`apps/site`](apps/site) | realtimefetch.com: the site, docs, signup and account pages. Static, no build step. |
| [`examples`](examples) | Small runnable examples of calling the API. |
| [`infra`](infra) | AWS CDK stack for the hosted service. See [infra/README.md](infra/README.md). |
| `.claude-plugin` | Marketplace manifest, so the plugin installs with `/plugin marketplace add madchops1/realtime`. |

## Contributing

Bug reports and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers how to run each
part and what a pull request should include.

## License

Realtime Fetch is licensed under the [GNU Affero General Public License v3.0](LICENSE). If you run a
modified version as a network service, the AGPL asks you to offer its source to your users.

The Claude Code plugin in [`apps/plugin`](apps/plugin) is [MIT licensed](apps/plugin/LICENSE), so it
can be bundled and redistributed freely.
