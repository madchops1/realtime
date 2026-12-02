"""Scrape one page and print its markdown. Python 3.8+, standard library only.

Usage: REALTIME_API_KEY=rt_live_... python scrape.py https://example.com
"""
import json
import os
import sys
import urllib.error
import urllib.request

url = sys.argv[1] if len(sys.argv) > 1 else "https://example.com"
api = os.environ.get("REALTIME_API_URL", "https://api.realtimefetch.com").rstrip("/")

request = urllib.request.Request(
    f"{api}/v1/scrape",
    data=json.dumps({"url": url, "formats": ["markdown", "links"]}).encode(),
    headers={
        "Authorization": f"Bearer {os.environ.get('REALTIME_API_KEY', '')}",
        "content-type": "application/json",
    },
)
try:
    with urllib.request.urlopen(request, timeout=60) as res:
        payload = json.load(res)
except urllib.error.HTTPError as err:
    # Errors come back as JSON too, with a 4xx or 5xx status.
    payload = json.load(err)

if not payload["success"]:
    sys.exit(f"{payload['error']['code']}: {payload['error']['message']}")

data = payload["data"]
print(f"{data['statusCode']} via {data['renderedWith']} in {data['elapsedMs']} ms", file=sys.stderr)
print(data["markdown"])
