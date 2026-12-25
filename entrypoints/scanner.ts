export interface ScannedMediaRaw {
  url: string;
  kind: 'video' | 'audio' | 'subtitle';
  isPlaying?: boolean;
  mime?: string;
  size?: number;
  duration?: number;
  resolution?: string;
  poster?: string;
  filename?: string;
  domOrder?: number;
  forceInclude?: boolean;
  fromResourceTiming?: boolean;
}

export default defineUnlistedScript(() => {
  const MEDIA_EXT_RE =
    /\.(mp4|webm|mkv|flv|mov|avi|m4v|mp3|aac|flac|wav|ogg|m4a|opus|m3u8|mpd|ts|m4s)(\?[^"'`\s<>\\]*)?$/i;
  const URL_IN_TEXT_RE =
    /https?:\\?\/\\?\/[^\s"'`<>\\]+?\.(?:m3u8|mpd|mp4|webm|flv|mp3|m4a|aac|flac|wav)(?:\?[^\s"'`<>\\]*)?/gi;

  const found: ScannedMediaRaw[] = [];
  const seen = new Set<string>();

  function add(entry: ScannedMediaRaw) {
    if (!entry || !entry.url) return;
    const url = entry.url.trim();
    if (!url || url.startsWith('data:')) return;
    if (seen.has(url)) return;
    seen.add(url);
    found.push({ ...entry, url });
  }

  function resolveUrl(raw: string): string {
    if (!raw) return '';
    try {
      return new URL(raw, location.href).href;
    } catch {
      return raw;
    }
  }

  document.querySelectorAll<HTMLMediaElement>('video, audio').forEach((el, domIdx) => {
    const kind = el.tagName.toLowerCase() as 'video' | 'audio';
    const isPlaying = !el.paused && !el.ended && el.readyState >= 2;
    const duration = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
    const resolution =
      kind === 'video' && (el as HTMLVideoElement).videoWidth && (el as HTMLVideoElement).videoHeight
        ? `${(el as HTMLVideoElement).videoWidth}x${(el as HTMLVideoElement).videoHeight}`
        : '';
    const poster =
      kind === 'video'
        ? (el as HTMLVideoElement).poster
          ? resolveUrl((el as HTMLVideoElement).poster)
          : (() => {
              const v = el as HTMLVideoElement;
              if (v.readyState < 2 || !v.videoWidth || !v.videoHeight) return '';
              try {
                const maxW = 240;
                const scale = Math.min(1, maxW / v.videoWidth);
                const c = document.createElement('canvas');
                c.width = Math.max(1, Math.round(v.videoWidth * scale));
                c.height = Math.max(1, Math.round(v.videoHeight * scale));
                const ctx = c.getContext('2d');
                if (!ctx) return '';
                ctx.drawImage(v, 0, 0, c.width, c.height);
                return c.toDataURL('image/jpeg', 0.65);
              } catch {
                return '';
              }
            })()
        : '';
    const rawAttrTitle = (el.getAttribute('title') || el.getAttribute('aria-label') || '').trim();
    const isGeneric = /^(嵌入式视频|embedded video|video|audio|media)$/i.test(rawAttrTitle);
    const titleHint = !isGeneric && rawAttrTitle ? rawAttrTitle : document.title || '';

    const candidates: Array<{ url: string; mime: string }> = [];
    if (el.currentSrc) candidates.push({ url: el.currentSrc, mime: '' });
    if (el.src) candidates.push({ url: el.src, mime: '' });
    el.querySelectorAll('source').forEach((srcEl) => {
      if (srcEl.src) candidates.push({ url: srcEl.src, mime: srcEl.type || '' });
    });

    for (const c of candidates) {
      const resolved = resolveUrl(c.url);
      add({
        url: resolved,
        kind,
        isPlaying,
        mime: c.mime,
        duration,
        resolution,
        poster,
        domOrder: domIdx,
        filename:
          titleHint && !resolved.startsWith('blob:')
            ? ''
            : titleHint
              ? `${titleHint}.${kind === 'audio' ? 'mp3' : 'mp4'}`
              : '',
        forceInclude: true
      });
    }
  });

  try {
    const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    for (const entry of entries || []) {
      if (!entry.name) continue;
      if (MEDIA_EXT_RE.test(entry.name)) {
        add({
          url: entry.name,
          kind: /\.(mp3|aac|flac|wav|ogg|m4a|opus)(\?|$)/i.test(entry.name) ? 'audio' : 'video',
          size: entry.transferSize || entry.decodedBodySize || 0,
          fromResourceTiming: true
        });
      }
    }
  } catch {
    // ignore
  }

  document.querySelectorAll('track[src]').forEach((tr) => {
    const src = tr.getAttribute('src');
    if (!src) return;
    const label = tr.getAttribute('label') || tr.getAttribute('srclang') || 'subtitle';
    add({
      url: resolveUrl(src),
      kind: 'subtitle',
      filename: `${label}.vtt`,
      forceInclude: true
    });
  });

  document
    .querySelectorAll(
      'meta[property="og:video"], meta[property="og:video:url"], meta[property="og:video:secure_url"], meta[property="og:audio"], meta[name="twitter:player:stream"]'
    )
    .forEach((meta) => {
      const content = meta.getAttribute('content');
      if (content) {
        const prop = (meta.getAttribute('property') || meta.getAttribute('name') || '').toLowerCase();
        add({
          url: resolveUrl(content),
          kind: prop.includes('audio') ? 'audio' : 'video',
          forceInclude: true
        });
      }
    });

  document.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href');
    if (href && MEDIA_EXT_RE.test(href)) {
      add({
        url: resolveUrl(href),
        kind: /\.(mp3|aac|flac|wav|ogg|m4a|opus)(\?|$)/i.test(href) ? 'audio' : 'video'
      });
    }
  });

  const scripts = document.querySelectorAll('script:not([src])');
  let scannedChars = 0;
  for (const script of scripts) {
    const text = script.textContent || '';
    if (!text || text.length > 300000) continue;
    scannedChars += text.length;
    if (scannedChars > 1200000) break;

    const matches = text.match(URL_IN_TEXT_RE);
    if (matches) {
      for (const raw of matches) {
        const normalized = raw.replace(/\\\//g, '/');
        add({
          url: normalized,
          kind: /\.(mp3|aac|flac|wav|m4a)(\?|$)/i.test(normalized) ? 'audio' : 'video'
        });
      }
    }
  }

  (window as unknown as { __mediaSnifferScanResult?: ScannedMediaRaw[] }).__mediaSnifferScanResult = found;
});
