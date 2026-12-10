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
/**
 * Readability is built for articles. On a listing page (a shop category, search results) it tends to
 * pick one small block, such as a newsletter sign-up, and drop the listing. So a short "article" is
 * only kept when the rest of the page is not several times longer.
 */
const SHORT_ARTICLE_CHARS = 1_500;
const BODY_DWARFS_ARTICLE = 4;

export function extract(rawHtml: string, baseUrl: string, opts: { onlyMainContent: boolean }): Extracted {
  const { document } = parseHTML(rawHtml);
  // An empty response parses to a document with no root element, which the steps below cannot read.
  if (!document.documentElement) return { markdown: '', html: '', links: [], metadata: {} };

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
    const src = img.getAttribute('src');
    const abs = resolve(src, baseUrl);
    if (abs) {
      img.setAttribute('src', abs);
      continue;
    }
    // An image written into the page as data would fill the markdown with its encoding. Use the
    // address a lazy-loading page keeps beside it, or leave the image out.
    if (!/^\s*data:/i.test(src ?? '')) continue;
    const real = resolve(img.getAttribute('data-src'), baseUrl);
    if (real) img.setAttribute('src', real);
    else img.remove();
  }

  // Read before the scripts are removed: shops publish price and stock here even when the visible
  // page only shows them after JavaScript runs.
  const productData = productMarkdown(document, baseUrl);

  for (const el of document.querySelectorAll(NOISE)) el.remove();

  let html: string | undefined;
  if (opts.onlyMainContent) {
    try {
      const article = new Readability(document.cloneNode(true) as unknown as Document).parse();
      const articleChars = (article?.textContent ?? '').trim().length;
      if (article?.content && articleChars >= MIN_ARTICLE_CHARS) {
        const tooSmall =
          articleChars < SHORT_ARTICLE_CHARS && bodyTextChars(document) >= articleChars * BODY_DWARFS_ARTICLE;
        if (!tooSmall) html = article.content;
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

  const body = turndown
    .turndown(html)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const markdown = productData ? `${productData}\n\n${body}`.trim() : body;

  return { markdown, html, links: [...links], metadata };
}

/** Length of the page's text once navigation and other chrome are set aside. */
function bodyTextChars(document: Document): number {
  const body = document.body?.cloneNode(true) as Element | undefined;
  if (!body) return 0;
  for (const el of body.querySelectorAll(CHROME)) el.remove();
  return (body.textContent ?? '').replace(/\s+/g, ' ').trim().length;
}

type Json = Record<string, unknown>;
const MAX_PRODUCTS = 3;
const MAX_VARIANTS = 60;

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : value == null ? [] : [value]);
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const hasType = (node: Json, type: string) => asArray(node['@type']).includes(type);
const text = (value: unknown): string | undefined => {
  const v = isObject(value) ? value.name : value;
  if (typeof v !== 'string' && typeof v !== 'number') return undefined;
  // One line, and nothing that could break out of a table cell.
  return String(v).replace(/[\r\n|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) || undefined;
};

/**
 * Price and availability from the page's schema.org product data (JSON-LD), as a short markdown
 * section. Undefined when the page describes no product.
 */
function productMarkdown(document: Document, baseUrl: string): string | undefined {
  const products: Json[] = [];
  const visit = (node: unknown, depth = 0): void => {
    if (depth > 4) return;
    if (Array.isArray(node)) return node.forEach((n) => visit(n, depth + 1));
    if (!isObject(node)) return;
    if (hasType(node, 'Product') || hasType(node, 'ProductGroup')) products.push(node);
    else visit(node['@graph'] ?? node.mainEntity, depth + 1);
  };
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      visit(JSON.parse(script.textContent ?? ''));
    } catch {
      // Malformed structured data is common; the page text is still returned.
    }
  }
  if (products.length === 0) return undefined;

  // Pages often describe the same product twice (once from the theme, once from a reviews widget).
  const byName = new Map<string, Json>();
  for (const product of products) {
    const name = text(product.name) ?? '';
    byName.set(name, { ...product, ...byName.get(name) });
  }
  const sections = [...byName.values()].slice(0, MAX_PRODUCTS).map((product) => {
    const lines = [`**${text(product.name) ?? 'Product'}**`];
    const brand = text(product.brand);
    if (brand) lines[0] += ` by ${brand}`;
    const rating = isObject(product.aggregateRating) ? product.aggregateRating : undefined;
    const variants = asArray(product.hasVariant).filter(isObject);
    if (variants.length === 0) {
      const offer = describeOffers(product.offers);
      if (offer) lines.push(`- Price: ${offer}`);
    }
    if (rating && text(rating.ratingValue)) {
      const count = text(rating.reviewCount) ?? text(rating.ratingCount);
      lines.push(`- Rating: ${text(rating.ratingValue)}${count ? ` from ${count} reviews` : ''}`);
    }
    if (variants.length > 0) {
      lines.push('', '| Variant | Price | Availability |', '| --- | --- | --- |');
      for (const variant of variants.slice(0, MAX_VARIANTS)) {
        const offer = asArray(variant.offers).filter(isObject)[0];
        lines.push(
          `| ${text(variant.name) ?? text(variant.sku) ?? '-'} | ${(offer && price(offer)) ?? '-'} | ${(offer && availability(offer)) ?? '-'} |`,
        );
      }
      if (variants.length > MAX_VARIANTS) lines.push('', `(${variants.length - MAX_VARIANTS} more variants not shown)`);
    }
    return lines.join('\n');
  });
  // A bare name adds nothing the page text does not already say.
  if (!sections.some((section) => section.includes('\n'))) return undefined;
  const source = (() => {
    try {
      return new URL(baseUrl).hostname;
    } catch {
      return 'the page';
    }
  })();
  return [`## Product data`, `Price and stock as published in the structured data of ${source}.`, '', sections.join('\n\n')].join('\n');
}

function price(offer: Json): string | undefined {
  const currency = text(offer.priceCurrency);
  const spec = asArray(offer.priceSpecification).filter(isObject)[0];
  const amount = text(offer.price) ?? (spec && text(spec.price));
  if (amount) return [amount, currency ?? (spec && text(spec.priceCurrency))].filter(Boolean).join(' ');
  const low = text(offer.lowPrice);
  const high = text(offer.highPrice);
  if (!low) return undefined;
  return [high && high !== low ? `${low} to ${high}` : low, currency].filter(Boolean).join(' ');
}

/** "https://schema.org/OutOfStock" becomes "Out of stock". */
function availability(offer: Json): string | undefined {
  const name = text(offer.availability)?.split('/').pop();
  if (!name) return undefined;
  const words = name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function describeOffers(offers: unknown): string | undefined {
  const described = asArray(offers)
    .filter(isObject)
    .map((offer) => [price(offer), availability(offer)].filter(Boolean).join(', '))
    .filter(Boolean);
  const unique = [...new Set(described)];
  return unique.length ? unique.slice(0, 5).join('; ') : undefined;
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
