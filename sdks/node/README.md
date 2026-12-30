# Realtime Fetch for Node

Get the live contents of any public web page as clean markdown, from JavaScript or TypeScript.
This is the official client for the [Realtime Fetch](https://realtimefetch.com) API.
It has no dependencies, ships its own types, and works on Node 18 and later.

This client reads public pages. Pages behind your login are read in your own browser by the
[Realtime Fetch browser extension](https://realtimefetch.com/docs#signed-in), from your AI tool.

## Install

```
npm install realtimefetch
```

## Use

Sign in at [realtimefetch.com/account](https://realtimefetch.com/account) to get an API key.
Your first 100 scrapes are free and need no card.

```js
import { RealtimeFetch } from 'realtimefetch';

const client = new RealtimeFetch({ apiKey: 'rt_live_...' }); // or set REALTIME_API_KEY

console.log(await client.markdown('https://example.com'));
```

`scrape()` returns the whole result:

```js
const page = await client.scrape('https://example.com', { formats: ['markdown', 'links'] });

page.markdown;      // the main content as markdown
page.links;         // every link on the page
page.metadata;      // title, description and other page metadata
page.statusCode;    // the page's HTTP status
page.renderedWith;  // "http", or "browser" when the page needed JavaScript
page.cached;        // true when the result came from the cache
```

The package is an ES module. From CommonJS, load it with `await import('realtimefetch')`.

### Options

| Option | What it does |
| --- | --- |
| `formats` | Any of `"markdown"`, `"html"`, `"rawHtml"`, `"links"`. Default `["markdown"]`. |
| `render` | `"auto"` (default) tries plain HTTP first, then a headless browser if the page looks empty or unfinished (an empty report, blank values, "Loading..."). `"always"` and `"never"` force one or the other. |
| `onlyMainContent` | Strip menus, footers and other page chrome. Default `true`. |
| `waitFor` | Extra milliseconds to wait after load when rendering in the browser, up to 15000. |
| `timeout` | Time budget for the scrape in milliseconds, 1000 to 60000. |
| `maxAge` | Accept a cached copy up to this many seconds old. `0` forces a fresh fetch. |
| `headers` | Extra request headers to send to the page. |

### Errors

A scrape that does not return a page rejects with `RealtimeFetchError`:

```js
import { RealtimeFetch, RealtimeFetchError } from 'realtimefetch';

try {
  const page = await new RealtimeFetch().scrape('https://example.com');
} catch (err) {
  if (err instanceof RealtimeFetchError) console.error(err.code, err.status, err.detail);
  else throw err;
}
```

`err.code` is the API's error code, for example `UNAUTHORIZED`, `INVALID_REQUEST`,
`BLOCKED`, `SITE_RATE_LIMITED`, `TIMEOUT`, `RATE_LIMITED`, `QUOTA_EXCEEDED` or `TRIAL_ENDED`. It is
`CONNECTION_FAILED` when the API could not be reached.

### Command line

```
REALTIME_API_KEY=rt_live_... npx realtimefetch https://example.com
```

### Self-hosted servers

Point the client at your own server with `apiUrl`, or set `REALTIME_API_URL`:

```js
const client = new RealtimeFetch({ apiUrl: 'http://localhost:3040' });
```

## Develop

```
npm test
```

## Licence

MIT. The Realtime Fetch server in this repository is licensed separately under AGPL-3.0.
