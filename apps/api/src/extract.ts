import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import TurndownService from 'turndown';
// @ts-expect-error no type declarations published
import { gfm } from 'turndown-plugin-gfm';

export interface PageMetadata {
  title?: string;
  description?: string;
  language?: string;
  canonicalUrl?: string;
  siteName?: string;
  publishedTime?: string;
}

export interface Extracted {
  markdown: string;
  /** Cleaned HTML that the markdown was produced from. */
  html: string;
  links: string[];
  metadata: PageMetadata;
}

const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-',
  emDelimiter: '*',
});
turndown.use(gfm);

const NOISE = 'script, style, noscript, template, iframe, svg, canvas, link, meta';
const CHROME =
  'nav, footer, aside, form, [role="navigation"], [role="banner"], [role="contentinfo"], [aria-hidden="true"]';
/** Below this much text we assume Readability picked the wrong node and use the whole body. */
const MIN_ARTICLE_CHARS = 200;

export function extract(rawHtml: string, baseUrl: string, opts: { onlyMainContent: boolean }): Extracted {
  const { document } = parseHTML(rawHtml);

  const meta = (selector: string) =>
    document.querySelector(selector)?.getAttribute('content')?.trim() || undefined;
  const metadata: PageMetadata = {
    title: meta('meta[property="og:title"]') ?? (document.querySelector('title')?.textContent?.trim() || undefined),
    description: meta('meta[name="description"]') ?? meta('meta[property="og:description"]'),
    language: document.documentElement?.getAttribute('lang') || undefined,
    canonicalUrl: resolve(document.querySelector('link[rel="canonical"]')?.getAttribute('href'), baseUrl),
    siteName: meta('meta[property="og:site_name"]'),
    publishedTime: meta('meta[property="article:published_time"]'),
  };

  // Make every link and image absolute so the markdown is usable away from the page.
  const links = new Set<string>();
  for (const a of document.querySelectorAll('a[href]')) {
    const abs = resolve(a.getAttribute('href'), baseUrl);
    if (!abs) continue;
    a.setAttribute('href', abs);
    if (abs.startsWith('http')) links.add(abs);
  }
  for (const img of document.querySelectorAll('img[src]')) {
    const abs = resolve(img.getAttribute('src'), baseUrl);
    if (abs) img.setAttribute('src', abs);
  }

  for (const el of document.querySelectorAll(NOISE)) el.remove();

  let html: string | undefined;
  if (opts.onlyMainContent) {
    try {
      const article = new Readability(document.cloneNode(true) as unknown as Document).parse();
      if (article?.content && (article.textContent ?? '').trim().length >= MIN_ARTICLE_CHARS) {
        html = article.content;
        metadata.title ??= article.title ?? undefined;
      }
    } catch {
      // Readability can throw on unusual documents; the body fallback below still works.
    }
  }
  if (html === undefined) {
    if (opts.onlyMainContent) for (const el of document.querySelectorAll(CHROME)) el.remove();
    html = document.body?.innerHTML ?? document.documentElement?.innerHTML ?? '';
  }

  const markdown = turndown
    .turndown(html)
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { markdown, html, links: [...links], metadata };
}

function resolve(href: string | null | undefined, baseUrl: string): string | undefined {
  if (!href) return undefined;
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#') || /^(javascript|data|mailto|tel):/i.test(trimmed)) return undefined;
  try {
    return new URL(trimmed, baseUrl).href;
  } catch {
    return undefined;
  }
}
