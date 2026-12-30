// Runs inside the page a video is wanted from. Two jobs:
//   __realtimeFetchVideos()      lists the videos the page offers: plain files and HLS streams.
//   __realtimeFetchGrab(options) fetches one of them inside the page, the way the page's own player
//                                would, and holds it as one file for the extension to save.
// It does not click, type or change the page, and it sends nothing anywhere: the video goes from
// the site to the user's Downloads folder.
//
// What it leaves alone: video protected by DRM (encrypted media), live streams, and streams whose
// sound and picture are sent apart (they would need to be joined by a media tool).
(() => {
  const FILE = /\.(mp4|m4v|webm|mov|ogv)(?:$|[?#])/i;
  const HLS = /\.m3u8(?:$|[?#])/i;
  const DASH = /\.mpd(?:$|[?#])/i;
  const EMBED = /(youtube(-nocookie)?\.com\/embed|player\.vimeo\.com|dailymotion\.com\/embed|\/embed\/|\/player\/)/i;
  const MAX_LISTED = 20;
  /** Pieces of a stream fetched at the same time. */
  const PARALLEL = 4;

  const fail = (code, message) => Object.assign(new Error(message), { code });

  const absolute = (value) => {
    const trimmed = String(value ?? '').trim();
    if (!trimmed) return undefined;
    try {
      const url = new URL(trimmed, document.baseURI);
      return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
    } catch {
      return undefined;
    }
  };

  const kindOf = (url, type = '') => {
    const mime = type.toLowerCase();
    if (mime.includes('mpegurl') || HLS.test(url)) return 'hls';
    if (mime.includes('dash+xml') || DASH.test(url)) return 'dash';
    if (mime.startsWith('video/') || FILE.test(url)) return 'file';
    return undefined;
  };

  // ---- Finding the videos on the page ----

  globalThis.__realtimeFetchVideos = () => {
    /** url -> candidate, in the order found: the page's players first. */
    const found = new Map();
    const add = (value, type, from, details = {}) => {
      const url = absolute(value);
      if (!url) return;
      // A src on a <video> is a video whatever its address looks like.
      const kind = kindOf(url, type) ?? (from === 'player' ? 'file' : undefined);
      if (!kind || found.has(url)) return;
      found.set(url, { url, kind, from, ...details });
    };

    let protectedVideo = false;
    let streamed = 0;
    const players = [...document.querySelectorAll('video')].map((video) => {
      const box = video.getBoundingClientRect();
      return { video, area: Math.max(0, box.width) * Math.max(0, box.height) };
    });
    // The biggest player on the page is most likely the one that was meant.
    players.sort((a, b) => b.area - a.area);
    for (const { video } of players) {
      if (video.mediaKeys) protectedVideo = true;
      const details = {
        ...(video.videoWidth ? { width: video.videoWidth, height: video.videoHeight } : {}),
        ...(Number.isFinite(video.duration) && video.duration > 0 ? { seconds: Math.round(video.duration) } : {}),
      };
      const sources = [
        [video.currentSrc, ''],
        [video.getAttribute('src'), video.getAttribute('type') ?? ''],
        ...[...video.querySelectorAll('source')].map((s) => [s.getAttribute('src'), s.getAttribute('type') ?? '']),
      ];
      if (sources.some(([src]) => String(src ?? '').startsWith('blob:'))) streamed += 1;
      for (const [src, type] of sources) add(src, type, 'player', details);
    }

    for (const meta of document.querySelectorAll(
      'meta[property="og:video"], meta[property="og:video:url"], meta[property="og:video:secure_url"], meta[name="twitter:player:stream"]',
    )) {
      add(meta.getAttribute('content'), '', 'page');
    }
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      let data;
      try {
        data = JSON.parse(script.textContent);
      } catch {
        continue;
      }
      const walk = (node, depth) => {
        if (depth > 6 || node === null || typeof node !== 'object') return;
        if (Array.isArray(node)) return node.forEach((n) => walk(n, depth + 1));
        if (typeof node.contentUrl === 'string' && [].concat(node['@type'] ?? []).includes('VideoObject')) add(node.contentUrl, '', 'page');
        for (const value of Object.values(node)) walk(value, depth + 1);
      };
      walk(data, 0);
    }
    for (const link of document.querySelectorAll('a[href]')) {
      const href = link.getAttribute('href');
      if (FILE.test(href) || HLS.test(href)) add(href, '', 'link');
    }
    // What the page's player has already fetched: this is where a stream's playlist shows up.
    for (const entry of performance.getEntriesByType('resource')) {
      if (HLS.test(entry.name) || DASH.test(entry.name) || (FILE.test(entry.name) && ['video', 'xmlhttprequest', 'fetch', 'other'].includes(entry.initiatorType))) {
        add(entry.name, '', 'network');
      }
    }

    const embeds = [...new Set([...document.querySelectorAll('iframe[src]')].map((frame) => absolute(frame.getAttribute('src'))).filter((src) => src && EMBED.test(src)))];
    return {
      url: location.href,
      title: document.title.trim(),
      videos: [...found.values()].slice(0, MAX_LISTED),
      protected: protectedVideo,
      streamed,
      embeds: embeds.slice(0, 5),
    };
  };

  // ---- Fetching one video inside the page ----

  /** A fetch as the page's player makes it: first the browser's default, then with the site's cookies. */
  async function get(url, { range, signal } = {}) {
    const headers = range ? { range: `bytes=${range.start}-${range.start + range.length - 1}` } : undefined;
    let lastError;
    for (const credentials of ['same-origin', 'include']) {
      try {
        const res = await fetch(url, { credentials, headers, signal });
        if (res.ok) return res;
        lastError = fail('DOWNLOAD_FAILED', `The site answered HTTP ${res.status} for a part of the video`);
        if (res.status !== 401 && res.status !== 403) break;
      } catch (err) {
        if (signal?.aborted) throw err;
        lastError = fail('DOWNLOAD_FAILED', 'A part of the video could not be fetched from inside the page');
      }
    }
    throw lastError;
  }

  const attributes = (line) => {
    const out = {};
    for (const [, name, value] of line.slice(line.indexOf(':') + 1).matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) {
      out[name] = value.startsWith('"') ? value.slice(1, -1) : value;
    }
    return out;
  };

  const byteRange = (text, previousEnd) => {
    const [length, start] = text.split('@').map(Number);
    return { start: Number.isFinite(start) ? start : previousEnd, length };
  };

  /** The playlist of the best rendition that carries sound and picture together. */
  function chooseVariant(lines, base) {
    const separateAudio = new Set();
    for (const line of lines) {
      if (!line.startsWith('#EXT-X-MEDIA:')) continue;
      const media = attributes(line);
      if (media.TYPE === 'AUDIO' && media.URI) separateAudio.add(media['GROUP-ID']);
    }
    const variants = [];
    lines.forEach((line, i) => {
      if (!line.startsWith('#EXT-X-STREAM-INF:')) return;
      const uri = lines.slice(i + 1).find((next) => next && !next.startsWith('#'));
      if (!uri) return;
      const info = attributes(line);
      variants.push({ url: new URL(uri, base).href, bandwidth: Number(info.BANDWIDTH) || 0, split: separateAudio.has(info.AUDIO) });
    });
    if (!variants.length) throw fail('STREAM_NOT_SUPPORTED', 'The stream lists no renditions');
    const whole = variants.filter((v) => !v.split);
    if (!whole.length) throw fail('STREAM_NOT_SUPPORTED', 'This stream sends its sound and its picture separately, which cannot be joined in the browser');
    return whole.sort((a, b) => b.bandwidth - a.bandwidth)[0].url;
  }

  /** The pieces of a finished (not live) stream, in order, with how each is encrypted. */
  function parseMedia(lines, base) {
    if (!lines.includes('#EXT-X-ENDLIST')) throw fail('LIVE_STREAM', 'This is a live stream, which has no end to save');
    const segments = [];
    let sequence = 0;
    let key;
    let map;
    let range;
    let rangeEnd = 0;
    for (const line of lines) {
      if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) sequence = Number(line.split(':')[1]) || 0;
      else if (line.startsWith('#EXT-X-KEY:')) {
        const k = attributes(line);
        if (k.METHOD === 'NONE') key = undefined;
        else if (k.METHOD === 'AES-128' && k.URI && (!k.KEYFORMAT || k.KEYFORMAT === 'identity')) key = { url: new URL(k.URI, base).href, iv: k.IV };
        else throw fail('DRM_PROTECTED', 'This video is protected by DRM, so it cannot be saved');
      } else if (line.startsWith('#EXT-X-MAP:')) {
        const m = attributes(line);
        map = { url: new URL(m.URI, base).href, range: m.BYTERANGE ? byteRange(m.BYTERANGE, 0) : undefined, key };
      } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
        range = byteRange(line.split(':')[1], rangeEnd);
        rangeEnd = range.start + range.length;
      } else if (line && !line.startsWith('#')) {
        segments.push({ url: new URL(line, base).href, key, map, range, sequence });
        sequence += 1;
        if (!range) rangeEnd = 0;
        range = undefined;
      }
    }
    if (!segments.length) throw fail('STREAM_NOT_SUPPORTED', 'The stream lists no video pieces');
    return segments;
  }

  const keys = new Map();
  async function decrypt(bytes, key, sequence, signal) {
    if (!keys.has(key.url)) {
      keys.set(
        key.url,
        get(key.url, { signal })
          .then((res) => res.arrayBuffer())
          .then((raw) => crypto.subtle.importKey('raw', raw, 'AES-CBC', false, ['decrypt'])),
      );
    }
    const iv = new Uint8Array(16);
    if (key.iv) {
      const hex = key.iv.replace(/^0x/i, '').padStart(32, '0');
      for (let i = 0; i < 16; i++) iv[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    } else {
      // Without an IV of its own, a piece is encrypted with its number in the stream.
      new DataView(iv.buffer).setUint32(12, sequence);
    }
    try {
      return await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, await keys.get(key.url), bytes);
    } catch {
      throw fail('DOWNLOAD_FAILED', 'A part of the video could not be decoded');
    }
  }

  async function grabStream(playlistUrl, { maxBytes, signal }) {
    let url = playlistUrl;
    let lines;
    for (let depth = 0; ; depth++) {
      const res = await get(url, { signal });
      url = res.url || url;
      const text = await res.text();
      if (!text.trimStart().startsWith('#EXTM3U')) throw fail('STREAM_NOT_SUPPORTED', 'The stream\'s playlist could not be read');
      lines = text.split(/\r?\n/).map((line) => line.trim());
      if (!lines.some((line) => line.startsWith('#EXT-X-STREAM-INF:'))) break;
      if (depth >= 2) throw fail('STREAM_NOT_SUPPORTED', 'The stream\'s playlists are nested too deeply');
      url = chooseVariant(lines, url);
    }
    const segments = parseMedia(lines, url);

    const piece = async (target, key, sequence) => {
      for (let attempt = 0; ; attempt++) {
        try {
          const bytes = await (await get(target.url, { range: target.range, signal })).arrayBuffer();
          return key ? await decrypt(bytes, key, sequence, signal) : bytes;
        } catch (err) {
          if (attempt >= 1 || signal.aborted || err.code === 'DRM_PROTECTED') throw err;
        }
      }
    };

    const parts = new Array(segments.length);
    let total = 0;
    let next = 0;
    const worker = async () => {
      while (next < segments.length) {
        const i = next++;
        const segment = segments[i];
        const pieces = [];
        // The header of a fragmented-MP4 stream goes in front of the first piece that uses it.
        if (segment.map && segment.map !== segments[i - 1]?.map) pieces.push(await piece(segment.map, segment.map.key, segment.sequence));
        pieces.push(await piece(segment, segment.key, segment.sequence));
        parts[i] = pieces;
        total += pieces.reduce((n, p) => n + p.byteLength, 0);
        if (total > maxBytes) throw fail('TOO_LARGE', 'The video is larger than the most that can be joined in the browser');
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, segments.length) }, worker));

    const first = new Uint8Array(parts[0][0].slice(0, 12));
    const boxType = String.fromCharCode(...first.slice(4, 8));
    const mp4 = Boolean(segments[0].map) || ['ftyp', 'styp', 'moof'].includes(boxType);
    return { blob: new Blob(parts.flat(), { type: mp4 ? 'video/mp4' : 'video/mp2t' }), extension: mp4 ? 'mp4' : 'ts', pieces: segments.length };
  }

  async function grabFile(url, { maxBytes, signal }) {
    const res = await get(url, { signal });
    const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (type.startsWith('text/') || type.includes('json')) throw fail('DOWNLOAD_FAILED', 'The address did not answer with a video');
    if (Number(res.headers.get('content-length')) > maxBytes) throw fail('TOO_LARGE', 'The video is larger than the most that can be fetched inside the page');
    const blob = await res.blob();
    if (blob.size > maxBytes) throw fail('TOO_LARGE', 'The video is larger than the most that can be fetched inside the page');
    return { blob: type ? blob : new Blob([blob], { type: 'video/mp4' }), type };
  }

  /**
   * Fetches the video and answers with a blob: address the extension saves it from. The address
   * lives as long as this page does, and the extension closes the page once the file is saved.
   * Errors come back as { error: { code, message } }, because only plain values cross to the extension.
   */
  globalThis.__realtimeFetchGrab = async ({ kind, url, maxBytes, timeoutMs }) => {
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const got = kind === 'hls' ? await grabStream(url, { maxBytes, signal }) : await grabFile(url, { maxBytes, signal });
      return { blobUrl: URL.createObjectURL(got.blob), bytes: got.blob.size, type: got.blob.type, extension: got.extension, pieces: got.pieces };
    } catch (err) {
      if (signal.aborted) return { error: { code: 'TOO_LARGE', message: 'The video took too long to fetch' } };
      return { error: { code: err.code ?? 'DOWNLOAD_FAILED', message: err.code ? err.message : 'The video could not be fetched from inside the page' } };
    }
  };
})();
