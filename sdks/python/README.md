# Realtime Fetch for Python

Get the live contents of any public web page as clean markdown, from Python.
This is the official client for the [Realtime Fetch](https://realtimefetch.com) API.
It has no dependencies and works on Python 3.8 and later.

This client reads public pages. Pages behind your login are read in your own browser by the
[Realtime Fetch browser extension](https://realtimefetch.com/docs#signed-in), from your AI tool.

## Install

```
pip install realtimefetch
```

## Use

Sign in at [realtimefetch.com/account](https://realtimefetch.com/account) to get an API key.
Your first 100 scrapes are free and need no card.

```python
from realtimefetch import RealtimeFetch

client = RealtimeFetch(api_key="rt_live_...")  # or set REALTIME_API_KEY

print(client.markdown("https://example.com"))
```

`scrape()` returns the whole result:

```python
page = client.scrape("https://example.com", formats=["markdown", "links"])

page.markdown       # the main content as markdown
page.links          # every link on the page
page.metadata       # title, description and other page metadata
page.status_code    # the page's HTTP status
page.rendered_with  # "http", or "browser" when the page needed JavaScript
page.cached         # True when the result came from the cache
```

### Options

| Option | What it does |
| --- | --- |
| `formats` | Any of `"markdown"`, `"html"`, `"rawHtml"`, `"links"`. Default `["markdown"]`. |
| `render` | `"auto"` (default) tries plain HTTP first, then a headless browser if the page looks empty or unfinished (an empty report, blank values, "Loading..."). `"always"` and `"never"` force one or the other. |
| `only_main_content` | Strip menus, footers and other page chrome. Default `True`. |
| `wait_for` | Extra milliseconds to wait after load when rendering in the browser, up to 15000. |
| `timeout` | Time budget for the scrape in milliseconds, 1000 to 60000. |
| `max_age` | Accept a cached copy up to this many seconds old. `0` forces a fresh fetch. |
| `headers` | Extra request headers to send to the page. |

### Errors

A scrape that does not return a page raises `RealtimeFetchError`:

```python
from realtimefetch import RealtimeFetch, RealtimeFetchError

try:
    page = RealtimeFetch().scrape("https://example.com")
except RealtimeFetchError as err:
    print(err.code, err.status, err.message)
```

`err.code` is the API's error code, for example `UNAUTHORIZED`, `INVALID_REQUEST`,
`BLOCKED`, `SITE_RATE_LIMITED`, `TIMEOUT`, `RATE_LIMITED`, `QUOTA_EXCEEDED` or `TRIAL_ENDED`. It is
`CONNECTION_FAILED` when the API could not be reached.

### Command line

```
REALTIME_API_KEY=rt_live_... realtimefetch https://example.com
```

### Self-hosted servers

Point the client at your own server with `api_url`, or set `REALTIME_API_URL`:

```python
client = RealtimeFetch(api_url="http://localhost:3040")
```

## Develop

```
python -m unittest discover -s tests
```

## Licence

MIT. The Realtime Fetch server in this repository is licensed separately under AGPL-3.0.
