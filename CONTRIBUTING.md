# Contributing

Thanks for helping. This page covers how the repository is laid out, how to run each part, and what
a pull request should include.

## Layout

| Path | What it is | Stack |
| --- | --- | --- |
| `apps/api` | The scraping API and MCP server | TypeScript, Fastify, Playwright |
| `apps/plugin` | The Claude Code plugin: a prompt hook, the MCP connection, skills, commands and the local helper for signed-in pages | Plain Node, no dependencies |
| `apps/extension` | The browser extension that reads signed-in pages in the user's own browser | Plain JS (Manifest V3), no build step |
| `apps/site` | realtimefetch.com: brochure site, docs, signup and account pages | Static HTML, CSS and JS, no build step |
| `infra` | AWS CDK stack for the hosted service | TypeScript, CDK |
| `examples` | Small runnable examples of calling the API | curl, Node, Python |
| `sdks` | The client packages published to PyPI and npm as `realtimefetch`, and `sdks/browser`, which publishes the plugin's local helper to npm as `realtimefetch-browser` | Python, plain Node, no dependencies |

## Run the API

```sh
cd apps/api
npm install
npx playwright-core install chromium-headless-shell
npm run dev          # http://127.0.0.1:3040, no auth, no billing
```

See [SELF_HOST.md](SELF_HOST.md) for every setting.

## Run the tests

```sh
cd apps/api
npm test             # node:test, no network needed
npm run typecheck
```

The local helper and the extension have their own tests, which need Node 22 or newer:

```sh
node --test apps/plugin/local/test/*.test.mjs
```

Every push and pull request runs these, the client packages' tests and a check that
`apps/plugin-directory` is current ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)).

To try a change to the extension, load `apps/extension` with **Load unpacked** at
`chrome://extensions` and press its reload button after each edit.

## Try the plugin against your local API

```sh
export REALTIME_API_URL="http://127.0.0.1:3040"
claude --plugin-dir apps/plugin
```

Paste a URL into a prompt; the hook fetches it through your local server. Against the hosted API
without `REALTIME_API_KEY`, the hook asks Claude to read the link with the `scrape` tool instead.

After changing anything in `apps/plugin`, rebuild the copy that is listed in Anthropic's plugin
directory and commit it with your change:

```sh
node scripts/build-directory-plugin.mjs
```

## Preview the site

The site is static. Serve the folder with anything that maps `/docs` to `docs.html`:

```sh
npx serve apps/site
```

## Pull requests

- Keep a change to one concern. A scraper fix and a site copy change are two pull requests.
- Add or update a test in `apps/api/test` when you change scraping, auth, limits or billing behaviour.
- Run `npm test` and `npm run typecheck` in `apps/api` before opening the pull request.
- If you change an API field, an error code or a plugin setting, update `apps/site/docs.html` and the README in the same pull request.
- Do not commit secrets. Keys belong in your environment, never in the repository.

## Reporting a security issue

Email [support@realtimefetch.com](mailto:support@realtimefetch.com) instead of opening a public issue.
