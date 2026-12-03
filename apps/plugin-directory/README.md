<h3 align="center">
  <img
    src="https://raw.githubusercontent.com/madchops1/realtime/main/apps/plugin/.claude-plugin/icon.png"
    height="120"
    alt="Realtime Fetch"
  >
</h3>

<div align="center">
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-green" alt="License: MIT">
  </a>
  <a href="https://realtimefetch.com">
    <img src="https://img.shields.io/badge/Visit-realtimefetch.com-1f3cff" alt="Visit realtimefetch.com">
  </a>
  <a href="https://realtimefetch.com/docs">
    <img src="https://img.shields.io/badge/Read-the%20docs-c8ff2e" alt="Read the docs">
  </a>
</div>

---

# **Realtime Fetch for Claude**

**Paste a link. Claude reads the page.**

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

---

## License

[MIT licensed](LICENSE), so the plugin can be bundled and redistributed freely.
