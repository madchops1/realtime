import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { closeBrowser } from '../src/browser.js';
import { config } from '../src/config.js';
import { extract } from '../src/extract.js';
import { registerFallback } from '../src/fallback.js';
import { clearCache, preferRendered, scrape } from '../src/scrape.js';
import { looksUnfinished } from '../src/unfinished.js';

const prose = '<p>Our snow report is your pre-ski checklist: overnight snowfall, base depth and which lifts are spinning.</p>'.repeat(5);
const page = (body: string, script = '<script src="/app.js"></script>') =>
  `<!doctype html><html><head><title>Mountain report</title></head><body><nav><a href="/">Home</a></nav>${body}<footer>Footer</footer>${script}</body></html>`;

/** Named containers with nothing in them, among ordinary prose: where a script puts the report. */
const EMPTY_SLOTS = page(
  `<main><div id="snow_report_1" class="snow_report"></div><ul id="forecastToday"></ul><h3>Weather Ahead</h3><div id="forecastAccordion"></div>${prose}</main>`,
);
/** Every value is there and blank. */
const PLACEHOLDERS = page(
  `<main>${['Arapahoe Basin', 'Aspen Highlands', 'Buttermilk', 'Cooper'].map((r) => `<h3>${r}</h3><p>24hr</p><p>0"</p><p>48hr</p><p>0"</p><p>Lifts Open</p><p>0/</p>`).join('')}</main>`,
);
const LOADING = page(`<main><h2>Current Air Quality</h2><p>Loading...</p><h2>Forecast</h2><p>Not Available</p>${prose}</main>`);
/** All the text is in the menu and the footer. */
const EMPTY_MAIN = page(
  `<header>${'<a href="/x">Tickets and passes, lodging, lessons and rentals</a> '.repeat(12)}</header><div id="root"></div>`,
);
const FINISHED = page(`<main><h1>Mountain report</h1><div id="modal-root"></div><div id="search-results"></div><p>Base depth 27 inches. 19 of 23 lifts open.</p>${prose}</main>`);

const judge = (html: string) => looksUnfinished(html, extract(html, 'https://example.com/', { onlyMainContent: true }).markdown);

describe('looksUnfinished', () => {
  it('names what a page is still waiting for', () => {
    assert.equal(judge(EMPTY_SLOTS), 'empty-slots');
    assert.equal(judge(PLACEHOLDERS), 'placeholders');
    assert.equal(judge(LOADING), 'loading');
    assert.equal(judge(EMPTY_MAIN), 'empty-main');
  });

  it('leaves a finished page alone', () => {
    assert.equal(judge(FINISHED), undefined);
    // Empty overlays, search boxes and heading anchors are ordinary markup.
    assert.equal(judge(page(`<main><div id="cookie-banner"></div><div id="nav-drawer"></div><div id="tooltip"></div><span id="install"></span><span id="usage"></span><span id="api"></span>${prose}</main>`)), undefined);
    // Real zeros in a table of figures are data, not blanks.
    assert.equal(judge(page(`<main>${prose}<table><tr><th>Resort</th><th>New snow</th></tr><tr><td>Vail</td><td>0"</td></tr><tr><td>Breckenridge</td><td>0"</td></tr></table></main>`)), undefined);
  });

  it('calls a page with no scripts finished, whatever it looks like', () => {
    assert.equal(judge(page('<main><p>Loading...</p><div id="a"></div><div id="b"></div><div id="c"></div></main>', '')), undefined);
  });
});

describe('preferRendered', () => {
  const plain = { markdown: 'x'.repeat(2000) };
  it('takes the rendered page when it is longer, or shorter but still most of a page', () => {
    assert.equal(preferRendered(plain, { markdown: 'y'.repeat(2400) }), true);
    // Real values often take less room than the placeholders they replace.
    assert.equal(preferRendered(plain, { markdown: 'y'.repeat(1300) }), true);
  });
  it('compares what can be read, not the addresses of images and links', () => {
    const padded = { markdown: '![Dial](https://example.com/themes/custom/images/dial_black_circle_top.svg) '.repeat(30) + 'Not Available '.repeat(30) };
    assert.equal(preferRendered(padded, { markdown: 'PM10 53 Moderate. Ozone 32 Good. PM2.5 16 Good. '.repeat(10) }), true);
  });
  it('keeps the plain page when the browser was shown far less, or next to nothing', () => {
    assert.equal(preferRendered(plain, { markdown: 'y'.repeat(600) }), false);
    assert.equal(preferRendered({ markdown: 'x'.repeat(250) }, { markdown: 'y'.repeat(150) }), false);
  });
});

describe('a second look in the browser', () => {
  let origin: string;
  let site: http.Server;
  let asked = 0;

  before(async () => {
    site = http.createServer((req, res) => {
      if (req.url === '/app.js') {
        res.writeHead(200, { 'content-type': 'text/javascript' }).end(
          'document.getElementById("snow_report_1").textContent = "Base depth 27 inches. Lifts open 19 of 23. filled-by-script";',
        );
      } else res.writeHead(200, { 'content-type': 'text/html' }).end(EMPTY_SLOTS);
    });
    await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  });
  beforeEach(() => {
    clearCache();
    config.allowPrivateNetworks = true;
    asked = 0;
    registerFallback({
      label: 'stand-in',
      ready: async () => true,
      assess: () => undefined,
      fetch: async (url) => {
        asked++;
        return { finalUrl: url, status: 200, contentType: 'text/html', body: FINISHED };
      },
    });
  });
  after(async () => {
    registerFallback(undefined);
    // Where a browser is installed the second look started one; the test run cannot end while it is open.
    await closeBrowser();
    await new Promise((resolve) => site.close(resolve));
  });

  // Where no browser is installed (CI), the second look fails and the plain page must stand.
  it('returns the plain page or a fuller one, and never asks the fallback tier', async () => {
    const result = await scrape({ url: `${origin}/report` });
    assert.equal(asked, 0);
    assert.match(result.markdown ?? '', /pre-ski checklist/);
    if (result.renderedWith === 'browser') assert.match(result.markdown ?? '', /filled-by-script/);
    else assert.equal(result.renderedWith, 'http');
  });

  it('does not take a second look when asked for plain HTTP only', async () => {
    const result = await scrape({ url: `${origin}/report`, render: 'never' });
    assert.equal(result.renderedWith, 'http');
  });
});
