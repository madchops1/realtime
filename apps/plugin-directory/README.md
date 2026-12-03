# Realtime Fetch for Claude

Realtime Fetch reads a public web page at the moment you ask and gives Claude its main content as
clean markdown. Pages that build their content with JavaScript are rendered in a real browser first.

This folder is the copy of the plugin listed in Anthropic's plugin directory. It is generated from
[`apps/plugin`](../plugin) by `scripts/build-directory-plugin.mjs`; do not edit it by hand.

## Install

```
/plugin install realtime --marketplace madchops1/realtime
```

## What you get

- A `scrape` tool that reads any public URL right now.
- The `realtime` skill, which has Claude read links you paste with that tool.
- The `read-docs` skill, which answers questions from a library's live documentation.
- `/realtime:setup` to check the connection and `/realtime:scrape <url>` to read one page.

## Sign in

After installing, run `/mcp`, choose **realtime** and sign in. A Realtime Fetch page opens in your
browser: sign in and choose **Allow**. No API key is needed. Accounts are created at
[realtimefetch.com](https://realtimefetch.com).

## Links

[Docs](https://realtimefetch.com/docs) · [Privacy](https://realtimefetch.com/privacy) ·
[Terms](https://realtimefetch.com/terms) · support@realtimefetch.com

MIT licensed.
