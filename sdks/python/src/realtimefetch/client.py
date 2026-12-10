"""The Realtime Fetch client. Standard library only."""
import json
import os
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

__version__ = "0.1.0"

DEFAULT_API_URL = "https://api.realtimefetch.com"


class RealtimeFetchError(Exception):
    """A scrape that did not return a page.

    `code` is the API's error code, such as UNAUTHORIZED, INVALID_REQUEST, BLOCKED,
    SITE_RATE_LIMITED, TIMEOUT, RATE_LIMITED, QUOTA_EXCEEDED or TRIAL_ENDED. `status` is the HTTP status.
    When the API could not be reached at all, `code` is CONNECTION_FAILED and
    `status` is None.
    """

    def __init__(self, code: str, message: str, status: Optional[int] = None) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
        self.status = status


@dataclass
class ScrapeResult:
    """One scraped page. `markdown`, `html`, `raw_html` and `links` are set only
    when that format was requested."""

    url: str
    final_url: str
    status_code: int
    content_type: str
    rendered_with: str
    fetched_at: str
    cached: bool
    elapsed_ms: int
    metadata: Dict[str, Any] = field(default_factory=dict)
    markdown: Optional[str] = None
    html: Optional[str] = None
    raw_html: Optional[str] = None
    links: Optional[List[str]] = None
    raw: Dict[str, Any] = field(default_factory=dict, repr=False)
    """The API's `data` object as it was returned."""

    @classmethod
    def from_api(cls, data: Dict[str, Any]) -> "ScrapeResult":
        return cls(
            url=data.get("url", ""),
            final_url=data.get("finalUrl", ""),
            status_code=data.get("statusCode", 0),
            content_type=data.get("contentType", ""),
            rendered_with=data.get("renderedWith", ""),
            fetched_at=data.get("fetchedAt", ""),
            cached=bool(data.get("cached", False)),
            elapsed_ms=data.get("elapsedMs", 0),
            metadata=data.get("metadata") or {},
            markdown=data.get("markdown"),
            html=data.get("html"),
            raw_html=data.get("rawHtml"),
            links=data.get("links"),
            raw=data,
        )


class RealtimeFetch:
    """Client for the Realtime Fetch API.

    api_key  Your key. Defaults to the REALTIME_API_KEY environment variable.
             A self-hosted server may not need one.
    api_url  Defaults to REALTIME_API_URL, then the hosted API.
    timeout  Seconds to wait for the API to answer.
    """

    def __init__(
        self,
        api_key: Optional[str] = None,
        api_url: Optional[str] = None,
        timeout: float = 70.0,
    ) -> None:
        self.api_key = api_key if api_key is not None else os.environ.get("REALTIME_API_KEY", "")
        self.api_url = (api_url or os.environ.get("REALTIME_API_URL") or DEFAULT_API_URL).rstrip("/")
        self.timeout = timeout

    def scrape(
        self,
        url: str,
        *,
        formats: Optional[List[str]] = None,
        render: Optional[str] = None,
        only_main_content: Optional[bool] = None,
        wait_for: Optional[int] = None,
        timeout: Optional[int] = None,
        max_age: Optional[int] = None,
        headers: Optional[Dict[str, str]] = None,
    ) -> ScrapeResult:
        """Scrape one page. Options left as None use the API's defaults.

        formats            Any of "markdown", "html", "rawHtml", "links". Default ["markdown"].
        render             "auto" (default), "always" or "never" use a headless browser.
        only_main_content  Strip menus, footers and other page chrome. Default True.
        wait_for           Extra milliseconds to wait after load when rendering (0-15000).
        timeout            Time budget for the scrape in milliseconds (1000-60000).
        max_age            Accept a cached copy up to this many seconds old. 0 forces a fresh fetch.
        headers            Extra request headers to send to the page.

        Raises RealtimeFetchError when the page could not be returned.
        """
        body: Dict[str, Any] = {"url": url}
        options = {
            "formats": formats,
            "render": render,
            "onlyMainContent": only_main_content,
            "waitFor": wait_for,
            "timeout": timeout,
            "maxAge": max_age,
            "headers": headers,
        }
        body.update({k: v for k, v in options.items() if v is not None})
        return ScrapeResult.from_api(self._post("/v1/scrape", body))

    def markdown(self, url: str, **options: Any) -> str:
        """Scrape one page and return just its markdown. Takes the same options as scrape()."""
        options["formats"] = ["markdown"]
        return self.scrape(url, **options).markdown or ""

    def _post(self, path: str, body: Dict[str, Any]) -> Dict[str, Any]:
        request_headers = {
            "content-type": "application/json",
            "user-agent": f"realtimefetch-python/{__version__}",
        }
        if self.api_key:
            request_headers["Authorization"] = f"Bearer {self.api_key}"
        request = urllib.request.Request(
            self.api_url + path, data=json.dumps(body).encode(), headers=request_headers, method="POST"
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as res:
                status, text = res.status, res.read()
        except urllib.error.HTTPError as err:
            # Errors come back as JSON too, with a 4xx or 5xx status.
            status, text = err.code, err.read()
        except (urllib.error.URLError, OSError) as err:
            reason = getattr(err, "reason", err)
            raise RealtimeFetchError("CONNECTION_FAILED", f"Could not reach {self.api_url}: {reason}") from err

        try:
            payload = json.loads(text)
        except ValueError:
            payload = None
        if not isinstance(payload, dict):
            raise RealtimeFetchError(f"HTTP_{status}", f"The API answered with HTTP {status} and no JSON.", status)
        if not payload.get("success"):
            error = payload.get("error") or {}
            raise RealtimeFetchError(
                error.get("code") or f"HTTP_{status}",
                error.get("message") or f"The API answered with HTTP {status}.",
                status,
            )
        return payload.get("data") or {}
