#!/usr/bin/env sh
# Scrape one page and print its markdown.
# Usage: REALTIME_API_KEY=rt_live_... ./scrape.sh https://example.com
set -eu

URL="${1:-https://example.com}"
API="${REALTIME_API_URL:-https://api.realtimefetch.com}"

curl -sS "$API/v1/scrape" \
  -H "Authorization: Bearer ${REALTIME_API_KEY:-}" \
  -H "content-type: application/json" \
  -d "{\"url\": \"$URL\"}"
