import { parseHTML } from 'linkedom';

/**
 * Why a page fetched over plain HTTP looks as if its scripts have yet to fill it in:
 * `empty-main`: outside the menus and the footer there is almost no text.
 * `empty-slots`: named containers that hold nothing, where a script puts a report, a table or a widget.
 * `placeholders`: the values are there but blank: rows of `0"`, `0/`, `--`.
 * `loading`: the page says so itself ("Loading...", "No data available").
 */
export type Unfinished = 'empty-main' | 'empty-slots' | 'placeholders' | 'loading';

/** Parsing a page a second time is not worth it past this size. */
const MAX_HTML_CHARS = 3_000_000;
/** Less text than this outside the page chrome means the content is still to come. */
const EMPTY_MAIN_CHARS = 200;
/** This many named, empty containers is a page waiting for its scripts; one or two is ordinary markup. */
const EMPTY_SLOTS = 3;
/** Blank values only count when there are this many of them, and they are this much of the page. */
const PLACEHOLDER_LINES = 8;
const PLACEHOLDER_SHARE = 0.25;
/** One "loading" on a long page is a corner of it (a map, a sidebar); on a short page it is the page. */
const LOADING_SHORT_PAGE_LINES = 150;
const LOADING_LINES_ON_LONG_PAGE = 3;

const NOT_CONTENT =
  'script, style, noscript, template, iframe, svg, canvas, nav, header, footer, aside, dialog, [hidden], ' +
  '[role="navigation"], [role="banner"], [role="contentinfo"], [role="dialog"], [aria-hidden="true"]';
/** Containers a script fills with content. Not `span` or `a`: with an id and nothing in them, those are heading anchors and icons. */
const SLOT_TAGS = new Set(['DIV', 'SECTION', 'ARTICLE', 'MAIN', 'UL', 'OL', 'DL', 'TABLE', 'TBODY']);
/** Containers that are empty on a finished page too: overlays, messages, advertising, search and menus. */
const NOT_A_SLOT =
  /overlay|modal|dialog|popup|portal|toast|flash|alert|notif|tooltip|tippy|banner|cookie|consent|interstitial|(^|[-_])ads?([-_]|$)|advert|gpt|dotcom|sponsor|promo|search|menu|nav|skip|start-of|anchor|marker|marks|spinner|loader|curtain|sentinel|live-?region|announce|notice|sr-only|screen-?reader|panel|sidebar|sticky|recaptcha|tracking|pixel|analytics/i;

/** A line that is all the page has to say about a value that has not arrived. */
const LOADING_LINE =
  /^(loading|please wait|fetching(?: \w+){0,3}|no data available|not available|no (?:\w+ ){1,2}available|data (?:is )?(?:not|un)available)\s*(?:\.{2,}|…)?$/i;
/** A blank value: zeros, dashes and units with no figure in them (`0"`, `0/`, `0%`, `--`, `°/°`). */
const PLACEHOLDER_LINE = /^(?=.*[0°–—]|-{2,}$)[\s0"“”″'’%°/.,:$–—-]+$/;
const TABLE_RULE = /^[\s|:-]+$/;

/**
 * Judges a page fetched over plain HTTP: does it look as if scripts would add its content? A page
 * with no scripts is finished by definition. This is a reason to try the browser, not a verdict:
 * the caller keeps the plain page when the browser brings back no more.
 */
export function looksUnfinished(rawHtml: string, markdown: string): Unfinished | undefined {
  if (!/<script\b/i.test(rawHtml)) return undefined;

  const lines = markdown
    .split('\n')
    .map((line) => line.replace(/^[\s>#*+-]+|[\s*_]+$/g, '').trim())
    .filter(Boolean);
  const loading = lines.filter((line) => LOADING_LINE.test(line)).length;
  if (loading >= (lines.length <= LOADING_SHORT_PAGE_LINES ? 1 : LOADING_LINES_ON_LONG_PAGE)) return 'loading';
  const blanks = lines.filter((line) => PLACEHOLDER_LINE.test(line) && !TABLE_RULE.test(line)).length;
  if (blanks >= PLACEHOLDER_LINES && blanks >= lines.length * PLACEHOLDER_SHARE) return 'placeholders';

  if (rawHtml.length > MAX_HTML_CHARS) return undefined;
  const { document } = parseHTML(rawHtml);
  // Some pages close their head late, and the parser then leaves the body empty: read the whole document.
  const body = document.body?.textContent?.trim() ? document.body : document.documentElement;
  if (!body) return undefined;
  for (const el of body.querySelectorAll(`${NOT_CONTENT}, head, title`)) el.remove();

  if ((body.textContent ?? '').replace(/\s+/g, ' ').trim().length < EMPTY_MAIN_CHARS) return 'empty-main';

  let slots = 0;
  for (const el of body.querySelectorAll('[id]')) {
    if (!SLOT_TAGS.has(el.tagName) || el.children.length > 0 || (el.textContent ?? '').trim()) continue;
    const id = el.id;
    // A run of digits is one item of a list (a vote arrow, a row), and `mwAbc` is an id MediaWiki generates: neither is a container.
    if (!id || /\d{4,}/.test(id) || /^mw[A-Z0-9_-]/.test(id) || NOT_A_SLOT.test(id) || NOT_A_SLOT.test(String(el.className ?? ''))) continue;
    if (++slots >= EMPTY_SLOTS) return 'empty-slots';
  }
  return undefined;
}
