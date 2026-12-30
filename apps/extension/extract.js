// Runs inside the page that is being read, after vendor/Readability.js, vendor/turndown.js and
// vendor/turndown-plugin-gfm.js. Turns the page as the user's browser shows it into markdown.
// It works on a copy of the page, so the page itself is not changed, and it sends nothing anywhere:
// the result goes back to the extension.
//
// This follows apps/api/src/extract.ts, so a page read here and a page read by the API come out alike.
/* global Readability, TurndownService, turndownPluginGfm */
(() => {
  const NOISE = 'script, style, noscript, template, iframe, svg, canvas, link, meta';
  const CHROME = 'nav, footer, aside, form, [role="navigation"], [role="banner"], [role="contentinfo"], [aria-hidden="true"]';
  /** Below this much text we assume Readability picked the wrong node and use the whole body. */
  const MIN_ARTICLE_CHARS = 200;
  /** A short "article" on a page that is several times longer is a listing page read wrongly. */
  const SHORT_ARTICLE_CHARS = 1500;
  const BODY_DWARFS_ARTICLE = 4;
  const MAX_LINKS = 500;
  const MAX_PRODUCTS = 3;
  const MAX_VARIANTS = 60;

  const resolve = (href, base) => {
    const trimmed = (href ?? '').trim();
    if (!trimmed || trimmed.startsWith('#') || /^(javascript|data|mailto|tel):/i.test(trimmed)) return undefined;
    try {
      return new URL(trimmed, base).href;
    } catch {
      return undefined;
    }
  };

  const bodyTextChars = (doc) => {
    const body = doc.body?.cloneNode(true);
    if (!body) return 0;
    for (const el of body.querySelectorAll(CHROME)) el.remove();
    return (body.textContent ?? '').replace(/\s+/g, ' ').trim().length;
  };

  const asArray = (value) => (Array.isArray(value) ? value : value == null ? [] : [value]);
  const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
  const hasType = (node, type) => asArray(node['@type']).includes(type);
  const text = (value) => {
    const v = isObject(value) ? value.name : value;
    if (typeof v !== 'string' && typeof v !== 'number') return undefined;
    return String(v).replace(/[\r\n|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) || undefined;
  };

  const price = (offer) => {
    const currency = text(offer.priceCurrency);
    const spec = asArray(offer.priceSpecification).filter(isObject)[0];
    const amount = text(offer.price) ?? (spec && text(spec.price));
    if (amount) return [amount, currency ?? (spec && text(spec.priceCurrency))].filter(Boolean).join(' ');
    const low = text(offer.lowPrice);
    const high = text(offer.highPrice);
    if (!low) return undefined;
    return [high && high !== low ? `${low} to ${high}` : low, currency].filter(Boolean).join(' ');
  };

  const availability = (offer) => {
    const name = text(offer.availability)?.split('/').pop();
    if (!name) return undefined;
    const words = name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
  };

  const describeOffers = (offers) => {
    const described = asArray(offers)
      .filter(isObject)
      .map((offer) => [price(offer), availability(offer)].filter(Boolean).join(', '))
      .filter(Boolean);
    const unique = [...new Set(described)];
    return unique.length ? unique.slice(0, 5).join('; ') : undefined;
  };

  /** Price and availability from the page's schema.org product data, as a short markdown section. */
  const productMarkdown = (doc) => {
    const products = [];
    const visit = (node, depth = 0) => {
      if (depth > 4) return;
      if (Array.isArray(node)) return node.forEach((n) => visit(n, depth + 1));
      if (!isObject(node)) return;
      if (hasType(node, 'Product') || hasType(node, 'ProductGroup')) products.push(node);
      else visit(node['@graph'] ?? node.mainEntity, depth + 1);
    };
    for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        visit(JSON.parse(script.textContent ?? ''));
      } catch {
        // Malformed structured data is common; the page text is still returned.
      }
    }
    if (products.length === 0) return undefined;

    const byName = new Map();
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
          lines.push(`| ${text(variant.name) ?? text(variant.sku) ?? '-'} | ${(offer && price(offer)) ?? '-'} | ${(offer && availability(offer)) ?? '-'} |`);
        }
        if (variants.length > MAX_VARIANTS) lines.push('', `(${variants.length - MAX_VARIANTS} more variants not shown)`);
      }
      return lines.join('\n');
    });
    if (!sections.some((section) => section.includes('\n'))) return undefined;
    return ['## Product data', `Price and stock as published in the structured data of ${location.hostname}.`, '', sections.join('\n\n')].join('\n');
  };

  /**
   * True when the site showed a sign-in form in place of the page that was asked for: a password
   * box the person can see, on a page that either moved to another address or has little else on it.
   * A hidden password box (a sign-in form kept in the page for later) or a long page that happens
   * to have one (account settings) is the real page.
   */
  const SHORT_PAGE_CHARS = 1500;
  const looksLikeLogin = (requested, markdown) => {
    const visible = [...document.querySelectorAll('input[type="password"]')].some((el) =>
      typeof el.checkVisibility === 'function' ? el.checkVisibility({ visibilityProperty: true }) : el.getClientRects().length > 0,
    );
    if (!visible) return false;
    let moved = false;
    try {
      const asked = new URL(requested);
      moved = asked.origin !== location.origin || asked.pathname.replace(/\/$/, '') !== location.pathname.replace(/\/$/, '');
    } catch {
      // No address to compare with: judge by the page alone.
    }
    return moved || markdown.length < SHORT_PAGE_CHARS;
  };

  /**
   * Scrolls the page to its end, as far as it has loaded, and says how tall it now is. With
   * `move` false it only says, and scrolls nothing. When the
   * page itself does not scroll (an app that scrolls a panel inside a fixed frame), the panel with
   * the most below its fold is scrolled. Returns nothing when there is nothing to scroll.
   */
  globalThis.__realtimeFetchScroll = (move = true) => {
    const page = document.scrollingElement ?? document.documentElement;
    let target = page;
    if (page.scrollHeight <= page.clientHeight + 1) {
      let most = 1;
      target = undefined;
      for (const el of document.body?.querySelectorAll('*') ?? []) {
        const below = el.scrollHeight - el.clientHeight;
        if (below > most && /auto|scroll/.test(getComputedStyle(el).overflowY)) {
          most = below;
          target = el;
        }
      }
      if (!target) return undefined;
    }
    if (move) target.scrollTo({ top: target.scrollHeight, behavior: 'instant' });
    return { height: target.scrollHeight };
  };

  globalThis.__realtimeFetchExtract = (options = {}) => {
    const onlyMainContent = options.onlyMainContent !== false;
    const base = document.baseURI;
    const doc = document.cloneNode(true);
    const meta = (selector) => doc.querySelector(selector)?.getAttribute('content')?.trim() || undefined;
    // The page's own title first: behind a login the sharing title is often the site's tagline.
    let title = document.title.trim() || meta('meta[property="og:title"]');

    // Make every link and image absolute so the markdown is usable away from the page.
    const links = new Set();
    for (const a of doc.querySelectorAll('a[href]')) {
      const abs = resolve(a.getAttribute('href'), base);
      if (!abs) continue;
      a.setAttribute('href', abs);
      if (abs.startsWith('http')) links.add(abs);
    }
    for (const img of doc.querySelectorAll('img[src]')) {
      const src = img.getAttribute('src');
      const abs = resolve(src, base);
      if (abs) {
        img.setAttribute('src', abs);
        continue;
      }
      // An image written into the page as data would fill the markdown with its encoding. Use the
      // address a lazy-loading page keeps beside it, or leave the image out.
      if (!/^\s*data:/i.test(src ?? '')) continue;
      const real = resolve(img.getAttribute('data-src'), base);
      if (real) img.setAttribute('src', real);
      else img.remove();
    }

    const productData = productMarkdown(doc);
    for (const el of doc.querySelectorAll(NOISE)) el.remove();

    let html;
    if (onlyMainContent) {
      try {
        const article = new Readability(doc.cloneNode(true)).parse();
        const articleChars = (article?.textContent ?? '').trim().length;
        if (article?.content && articleChars >= MIN_ARTICLE_CHARS) {
          const tooSmall = articleChars < SHORT_ARTICLE_CHARS && bodyTextChars(doc) >= articleChars * BODY_DWARFS_ARTICLE;
          if (!tooSmall) html = article.content;
          title ??= article.title ?? undefined;
        }
      } catch {
        // Readability can throw on unusual documents; the body fallback below still works.
      }
    }
    if (html === undefined) {
      if (onlyMainContent) for (const el of doc.querySelectorAll(CHROME)) el.remove();
      html = doc.body?.innerHTML ?? '';
    }

    const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '*' });
    turndown.use(turndownPluginGfm.gfm);
    const body = turndown.turndown(html).replace(/\n{3,}/g, '\n\n').trim();

    return {
      url: location.href,
      // The HTTP status the site answered with, so an error page is not taken for the page asked for.
      status: performance.getEntriesByType('navigation')[0]?.responseStatus || undefined,
      title,
      markdown: productData ? `${productData}\n\n${body}`.trim() : body,
      links: options.includeLinks ? [...links].slice(0, MAX_LINKS) : undefined,
      looksLikeLogin: looksLikeLogin(options.requested, body),
    };
  };
})();
