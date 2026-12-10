<h3 align="center">
  <img
    src="https://raw.githubusercontent.com/madchops1/realtime/main/apps/plugin/.claude-plugin/icon.png"
    height="120"
    alt="Realtime Fetch"
  >
</h3>

<div align="center">
  <a href="https://github.com/madchops1/realtime/blob/main/LICENSE">
    <img src="https://img.shields.io/github/license/madchops1/realtime" alt="License">
  </a>
  <a href="https://realtimefetch.com">
    <img src="https://img.shields.io/badge/Visit-realtimefetch.com-1f3cff" alt="Visit realtimefetch.com">
  </a>
  <a href="https://realtimefetch.com/docs">
    <img src="https://img.shields.io/badge/Read-the%20docs-c8ff2e" alt="Read the docs">
  </a>
</div>

---

# **Examples**

**Scrape one page from curl, Node or Python.**

Each example scrapes one page and prints its markdown. They use the hosted API by default; set
`REALTIME_API_URL` to point them at a [self-hosted](../SELF_HOST.md) server.

| Example | Run it |
| --- | --- |
| [curl](curl/scrape.sh) | `REALTIME_API_KEY=rt_live_... ./curl/scrape.sh https://example.com` |
| [Node](node/scrape.mjs) | `REALTIME_API_KEY=rt_live_... node node/scrape.mjs https://example.com` |
| [Python](python/scrape.py) | `REALTIME_API_KEY=rt_live_... python python/scrape.py https://example.com` |

These call the API directly, with nothing to install. If you would rather use a package, there is a
client for [Python](../sdks/python) (`pip install realtimefetch`) and for [Node](../sdks/node)
(`npm install realtimefetch`).
