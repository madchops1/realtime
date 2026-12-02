// Scrape one page and print its markdown. Node 18+, no dependencies.
// Usage: REALTIME_API_KEY=rt_live_... node scrape.mjs https://example.com
const url = process.argv[2] ?? 'https://example.com';
const api = (process.env.REALTIME_API_URL ?? 'https://api.realtimefetch.com').replace(/\/+$/, '');

const res = await fetch(`${api}/v1/scrape`, {
  method: 'POST',
  headers: {
    authorization: `Bearer ${process.env.REALTIME_API_KEY ?? ''}`,
    'content-type': 'application/json',
  },
  body: JSON.stringify({ url, formats: ['markdown', 'links'] }),
});

const payload = await res.json();
if (!payload.success) {
  console.error(`${payload.error.code}: ${payload.error.message}`);
  process.exit(1);
}

const { data } = payload;
console.error(`${data.statusCode} via ${data.renderedWith} in ${data.elapsedMs} ms, ${data.links?.length ?? 0} links`);
console.log(data.markdown);
