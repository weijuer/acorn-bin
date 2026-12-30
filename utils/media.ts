import { shouldIgnoreByPlatform } from './platforms/index.ts';
import { decodeInstagramEfg, instagramAdapter } from './platforms/instagram.ts';
import { YT_AUDIO_ITAGS } from './platforms/youtube.ts';
import type { MediaCategory, MediaItem, MediaSettings } from './types';

export const STREAM_EXTS = new Set(['m3u8', 'mpd']);
export const SEGMENT_EXTS = new Set(['ts', 'm4s']);
export const VIDEO_EXTS = new Set([
  'mp4', 'webm', 'mkv', 'flv', 'mov', 'avi', 'wmv', 'm4v', '3gp', 'f4v', 'rmvb', 'ogv'
]);
export const AUDIO_EXTS = new Set([
  'mp3', 'aac', 'flac', 'wav', 'ogg', 'm4a', 'opus', 'wma', 'oga', 'weba'
]);
export const SUBTITLE_EXTS = new Set(['vtt', 'srt', 'ass', 'ssa']);

export const DEFAULT_SETTINGS: MediaSettings = {
  enabled: true,
  onlyActiveTab: true,
  onlyActivePlayback: true,
  minSize: 0,
  hideSegments: true,
  showBadge: true,
  soundEnabled: true,
  notifyEnabled: true,
  lang: 'zh-CN',
  theme: 'auto',
  filenameTemplate: '',
  useFilenameTemplate: true,
  autoRemuxToMp4: true,
  targetContainer: 'mp4',
  transcodeToH264: false,
  customExtensions: [],
  ignoredHosts: []
};

export function sanitizeFilename(rawName: string, fallbackExt = 'mp4'): string {
  let name = (rawName || '').trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
  name = name.replace(/^[\s.]+/, '').replace(/[\s.]+$/, '');
  if (!name) name = `media_${Date.now()}`;
  const dotIdx = name.lastIndexOf('.');
  if (dotIdx > 0 && dotIdx < name.length - 1) {
    const base = name.slice(0, dotIdx).slice(0, 100);
    const ext = name.slice(dotIdx + 1).slice(0, 10);
    return `${base}.${ext}`;
  }
  return `${name.slice(0, 100)}.${fallbackExt}`;
}

const GENERIC_TITLES = new Set([
  '嵌入式视频',
  'embedded video',
  'video',
  'audio',
  'media',
  'untitled',
  '未知'
]);

export function buildUniqueMediaName(rawTitle: string, ext = 'mp4'): string {
  const now = new Date();
  const ts = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
    now.getDate()
  ).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(
    2,
    '0'
  )}${String(now.getSeconds()).padStart(2, '0')}`;
  const rand = Math.random().toString(36).slice(2, 6);
  const cleanTitle = (rawTitle || '').trim();
  const isGeneric = !cleanTitle || GENERIC_TITLES.has(cleanTitle.toLowerCase());
  const prefix = isGeneric
    ? 'media'
    : cleanTitle
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
        .replace(/\s+/g, '_')
        .slice(0, 28);
  return `${prefix}_${ts}_${rand}.${ext}`;
}

export function applyFilenameTemplate(
  template: string,
  ctx: { title?: string; res?: string; resolution?: string; original?: string; ext?: string } = {}
): string {
  if (!template || !template.trim()) return ctx.original || 'media.mp4';
  const now = new Date();
  const dateStr = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
    now.getDate()
  ).padStart(2, '0')}`;
  const timeStr = `${dateStr}_${String(now.getHours()).padStart(2, '0')}${String(
    now.getMinutes()
  ).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
  const ext = (ctx.ext || 'mp4').replace(/^\./, '');
  const rawTitle = (ctx.title || '').trim();
  const safeTitle =
    rawTitle && !GENERIC_TITLES.has(rawTitle.toLowerCase()) ? rawTitle : 'media';
  const res = ctx.res || ctx.resolution || 'auto';
  const origBase = (ctx.original || 'media').replace(/\.[^.]+$/, '');

  const out = template
    .replace(/\{title\}/gi, safeTitle)
    .replace(/\{res\}/gi, res)
    .replace(/\{time\}/gi, timeStr)
    .replace(/\{date\}/gi, dateStr)
    .replace(/\{original\}/gi, origBase)
    .replace(/\{ext\}/gi, ext);

  return sanitizeFilename(out.endsWith(`.${ext}`) ? out : `${out}.${ext}`, ext);
}

export function getUrlExtension(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const lastSegment = u.pathname.split('/').pop() || '';
    const dotIdx = lastSegment.lastIndexOf('.');
    if (dotIdx > 0 && dotIdx < lastSegment.length - 1) {
      return lastSegment.slice(dotIdx + 1).toLowerCase().split(/[?#]/)[0];
    }
    const fmt = u.searchParams.get('format') || u.searchParams.get('ext');
    if (fmt && /^[a-z0-9]{2,5}$/i.test(fmt)) {
      return fmt.toLowerCase();
    }
    const mimeParam = u.searchParams.get('mime') || u.searchParams.get('mime_type');
    if (mimeParam) {
      const normalizedMime = mimeParam.includes('/') ? mimeParam : mimeParam.replace('_', '/');
      if (normalizedMime.includes('/')) {
        const sub = normalizedMime.split('/')[1]?.split(';')[0]?.trim().toLowerCase();
        if (sub) return sub === 'mpeg' ? 'mp3' : sub.replace('x-', '');
      }
    }
  } catch {
    // ignore invalid URL
  }
  return '';
}

export function normalizeMediaUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    let changed = false;
    if (u.searchParams.has('bytestart') || u.searchParams.has('byteend')) {
      u.searchParams.delete('bytestart');
      u.searchParams.delete('byteend');
      changed = true;
    }
    if (u.pathname === '/videoplayback' && u.searchParams.has('itag')) {
      for (const k of ['range', 'rn', 'rbuf', 'ump', 'srfvp']) {
        if (u.searchParams.has(k)) {
          u.searchParams.delete(k);
          changed = true;
        }
      }
    }
    if (changed) return u.toString();
  } catch {
    // ignore
  }
  return rawUrl;
}

function isInstagramAudioUrl(rawUrl: string): boolean {
  return Boolean(instagramAdapter.isAudioUrl?.(rawUrl));
}

export function extractInstagramAssetId(rawUrl: string): string {
  return instagramAdapter.extractAssetId?.(rawUrl) || '';
}

export function extractCodecHint(item: Pick<MediaItem, 'url' | 'mime'>): 'H264' | 'HEVC' | 'VP9' | 'AV1' | '' {
  const combined = `${item.mime || ''} ${item.url || ''} ${decodeInstagramEfg(item.url || '')}`.toLowerCase();
  if (/avc1|h\.?264|x264|dash_baseline|dash_high/.test(combined)) return 'H264';
  if (/hvc1|hev1|h\.?265|hevc/.test(combined)) return 'HEVC';
  if (/vp0?9/.test(combined)) return 'VP9';
  if (/av0?1/.test(combined)) return 'AV1';
  return '';
}

export function isHostIgnored(rawUrl: string, ignoredHosts: string[] | undefined): boolean {
  if (!rawUrl || !Array.isArray(ignoredHosts) || ignoredHosts.length === 0) return false;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return ignoredHosts.some((raw) => {
      const rule = raw.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^\*\./, '');
      if (!rule) return false;
      return host === rule || host.endsWith(`.${rule}`);
    });
  } catch {
    return false;
  }
}

export function buildCurlCommand(url: string, referer = '', filename = ''): string {
  const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const parts = ['curl', '-L', quote(url)];
  if (referer && /^https?:\/\//i.test(referer)) {
    parts.push('-H', quote(`Referer: ${referer}`));
    try {
      const origin = new URL(referer).origin;
      parts.push('-H', quote(`Origin: ${origin}`));
    } catch {
      // ignore
    }
  }
  if (filename) {
    parts.push('-o', quote(sanitizeFilename(filename)));
  }
  return parts.join(' ');
}

/**
 * Filters out `blob:` MSE items that duplicate a real `http(s)` video/stream item
 * sharing the exact same `poster` thumbnail (e.g. X/Instagram re-buffering on scroll).
 * Always prefers the real `http(s)` stream over the `blob:` fallback.
 */
export function deduplicateBlobAgainstRealStreams<
  T extends Pick<MediaItem, 'url' | 'isBlob' | 'category' | 'poster' | 'resolution' | 'duration' | 'size'> & {
    referer?: string;
    domOrder?: number;
  }
>(items: T[], hideSegments = false): T[] {
  const realPosters = new Set<string>();
  const realIgStreams: T[] = [];
  const filtered: T[] = [];
  for (const item of items) {
    if (item.category === 'segment' && item.size > 0 && item.size < 4096) continue;
    if (hideSegments && item.category === 'segment') continue;
    const isBlob = Boolean(item.isBlob || item.url?.startsWith('blob:'));
    if (!isBlob && (item.category === 'video' || item.category === 'stream')) {
      if (item.poster) realPosters.add(hashString(item.poster));
      if (/(?:cdninstagram\.com|fbcdn\.net)/i.test(item.url || '')) {
        realIgStreams.push(item);
      }
    }
    filtered.push(item);
  }
  if (realPosters.size === 0 && realIgStreams.length === 0) return filtered;
  return filtered.filter((item) => {
    const isBlob = Boolean(item.isBlob || item.url?.startsWith('blob:'));
    if (!isBlob) return true;
    if (item.poster && realPosters.has(hashString(item.poster))) return false;
    if (
      realIgStreams.length > 0 &&
      (item.category === 'video' || item.category === 'stream') &&
      /instagram\.com/i.test(`${item.url || ''} ${item.referer || ''}`)
    ) {
      const matchedReal = realIgStreams.some((r) => {
        if (typeof item.domOrder === 'number' && typeof r.domOrder === 'number' && item.domOrder === r.domOrder) {
          return true;
        }
        if (
          typeof item.duration === 'number' &&
          item.duration > 0 &&
          typeof r.duration === 'number' &&
          r.duration > 0 &&
          Math.abs(item.duration - r.duration) <= 1.0
        ) {
          return true;
        }
        return false;
      });
      if (matchedReal) return false;
    }
    return true;
  });
}

export function countMediaGroups(
  items: Array<Pick<MediaItem, 'url' | 'isBlob' | 'category' | 'poster' | 'resolution' | 'duration' | 'size'>>,
  hideSegments = false
): { all: number; video: number; audio: number; stream: number; subtitle: number } {
  const allKeys = new Set<string>();
  const videoKeys = new Set<string>();
  const audioKeys = new Set<string>();
  const streamKeys = new Set<string>();
  const subtitleKeys = new Set<string>();

  for (const item of deduplicateBlobAgainstRealStreams(items, hideSegments)) {
    const key = getMediaGroupKey(item);
    allKeys.add(key);
    if (item.category === 'video') videoKeys.add(key);
    else if (item.category === 'audio') audioKeys.add(key);
    else if (item.category === 'stream') streamKeys.add(key);
    else if (item.category === 'subtitle') subtitleKeys.add(key);
  }

  return {
    all: allKeys.size,
    video: videoKeys.size,
    audio: audioKeys.size,
    stream: streamKeys.size,
    subtitle: subtitleKeys.size
  };
}

/**
 * Strictly pairs a DASH video item with an audio item belonging to the EXACT SAME asset.
 * Never falls back to random audio on the same CDN host (prevents attaching another
 * video's audio onto silent videos, e.g. Instagram feed/Reels).
 */
export function findPairedAudioUrl(
  videoItem: Pick<MediaItem, 'url' | 'category' | 'isBlob' | 'ext'>,
  audioCandidates: Array<Pick<MediaItem, 'url' | 'category' | 'isBlob' | 'ext'>>
): string {
  if (!videoItem || videoItem.category !== 'video' || videoItem.isBlob || videoItem.ext === 'm3u8') {
    return '';
  }
  const audios = audioCandidates.filter((x) => x.category === 'audio' && !x.isBlob && x.ext !== 'm3u8');
  if (audios.length === 0) return '';

  try {
    const vUrl = new URL(videoItem.url);

    // 1. YouTube: exact same video `id` query parameter
    if (vUrl.pathname === '/videoplayback') {
      const ytId = vUrl.searchParams.get('id') || '';
      if (!ytId) return '';
      const match = audios.find((a) => {
        try {
          const au = new URL(a.url);
          return au.pathname === '/videoplayback' && au.searchParams.get('id') === ytId;
        } catch {
          return false;
        }
      });
      return match ? match.url : '';
    }

    // 2. Instagram / Facebook CDN: exact same `xpv_asset_id` in `efg`
    if (/(fbcdn\.net|cdninstagram\.com)/i.test(vUrl.hostname)) {
      const vAssetId = extractInstagramAssetId(videoItem.url);
      if (!vAssetId) return '';
      const match = audios.find((a) => extractInstagramAssetId(a.url) === vAssetId);
      return match ? match.url : '';
    }

    // 3. Generic platforms: exact same normalized directory/group key (ignoring category)
    const vKey = getMediaGroupKey({ url: videoItem.url, isBlob: false, category: 'stream' });
    if (vKey && vKey !== 'unknown') {
      const match = audios.find(
        (a) => getMediaGroupKey({ url: a.url, isBlob: false, category: 'stream' }) === vKey
      );
      if (match) return match.url;
    }
  } catch {
    // ignore
  }
  return '';
}

/**
 * Ensures at most ONE item in a tab's media list has `isPlaying === true`.
 * - If `activeUrl` is provided (non-empty), only the item matching `activeUrl` is marked playing.
 * - If `activeUrl === ''`, all items are marked not playing.
 * - If `activeUrl` is omitted, keeps only the most recently seen playing item and clears the rest.
 */
export function enforceSinglePlaying(items: MediaItem[], activeUrl?: string): boolean {
  let changed = false;
  if (activeUrl !== undefined) {
    for (const item of items) {
      const shouldPlay = Boolean(activeUrl) && item.url === activeUrl;
      if (Boolean(item.isPlaying) !== shouldPlay) {
        item.isPlaying = shouldPlay;
        changed = true;
      }
    }
    return changed;
  }

  let winnerIdx = -1;
  let winnerTs = -1;
  for (let i = 0; i < items.length; i++) {
    if (!items[i].isPlaying) continue;
    const ts = items[i].timestamp || 0;
    if (winnerIdx === -1 || ts > winnerTs) {
      winnerIdx = i;
      winnerTs = ts;
    }
  }
  for (let i = 0; i < items.length; i++) {
    const shouldPlay = i === winnerIdx;
    if (Boolean(items[i].isPlaying) !== shouldPlay) {
      items[i].isPlaying = shouldPlay;
      changed = true;
    }
  }
  return changed;
}

export function extractQueryMediaMeta(rawUrl: string): { clen: number; mime: string; itag: string } {
  try {
    const u = new URL(rawUrl);
    const clen = parseInt(u.searchParams.get('clen') || '0', 10) || 0;
    const rawMime = u.searchParams.get('mime') || u.searchParams.get('mime_type') || '';
    const mime = rawMime && !rawMime.includes('/') ? rawMime.replace('_', '/') : rawMime;
    const itag = u.searchParams.get('itag') || '';
    return { clen, mime, itag };
  } catch {
    return { clen: 0, mime: '', itag: '' };
  }
}

export function extractFilename(rawUrl: string, contentDisposition = '', fallbackExt = ''): string {
  if (contentDisposition) {
    const utf8Match = contentDisposition.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\n]+)/i);
    if (utf8Match) {
      try {
        return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ''));
      } catch {
        // fallback
      }
    }
    const plainMatch = contentDisposition.match(/filename\s*=\s*["']?([^"';\n]+)["']?/i);
    if (plainMatch) {
      return plainMatch[1].trim();
    }
  }

  try {
    const u = new URL(rawUrl);
    if (u.pathname === '/videoplayback' && u.searchParams.has('itag')) {
      const itag = u.searchParams.get('itag');
      const mime = u.searchParams.get('mime') || '';
      const prefix = mime.startsWith('audio/') ? 'audio' : 'video';
      return `${prefix}_itag${itag}.${fallbackExt || 'mp4'}`;
    }
    const seg = u.pathname.split('/').filter(Boolean).pop() || '';
    if (seg) {
      const decoded = decodeURIComponent(seg);
      if (decoded.includes('.')) return decoded;
      return fallbackExt ? `${decoded}.${fallbackExt}` : decoded;
    }
    return fallbackExt ? `${u.hostname}.${fallbackExt}` : u.hostname;
  } catch {
    return fallbackExt ? `media.${fallbackExt}` : 'media';
  }
}

export function classifyMedia(
  rawUrl: string,
  contentType = '',
  contentDisposition = '',
  settings: MediaSettings = DEFAULT_SETTINGS
): { isMedia: boolean; category?: MediaCategory; ext?: string; filename?: string } {
  if (!rawUrl || (!rawUrl.startsWith('http://') && !rawUrl.startsWith('https://') && !rawUrl.startsWith('blob:'))) {
    return { isMedia: false };
  }

  const queryMeta = extractQueryMediaMeta(rawUrl);
  let ct = (contentType || '').split(';')[0].trim().toLowerCase();
  if ((!ct || ct === 'application/octet-stream' || ct === 'application/vnd.yt-ump') && queryMeta.mime) {
    ct = queryMeta.mime.split(';')[0].trim().toLowerCase();
  }
  const filenameFromCD = contentDisposition ? extractFilename('', contentDisposition) : '';
  const cdExt = filenameFromCD.includes('.') ? filenameFromCD.split('.').pop()?.toLowerCase() || '' : '';
  const ext = cdExt || getUrlExtension(rawUrl);
  const customExts = new Set((settings.customExtensions || []).map((e) => e.toLowerCase().replace(/^\./, '')));

  // Skip animated GIFs (including platform-specific silent looping GIF MP4s)
  if (ext === 'gif' || ct === 'image/gif' || ct === 'video/gif' || shouldIgnoreByPlatform(rawUrl)) {
    return { isMedia: false };
  }

  if (ct === 'application/vnd.yt-ump' || (/\/videoplayback(?:\?|$)/i.test(rawUrl) && queryMeta.itag)) {
    const isAudio = ct.startsWith('audio/') || YT_AUDIO_ITAGS.has(queryMeta.itag);
    const resolvedExt = ext || (ct.includes('webm') ? 'webm' : isAudio ? 'm4a' : 'mp4');
    return {
      isMedia: true,
      category: isAudio ? 'audio' : 'video',
      ext: resolvedExt,
      filename: extractFilename(rawUrl, contentDisposition, resolvedExt)
    };
  }

  if (isInstagramAudioUrl(rawUrl)) {
    const resolvedExt = ext || 'm4a';
    return {
      isMedia: true,
      category: 'audio',
      ext: resolvedExt,
      filename: extractFilename(rawUrl, contentDisposition, resolvedExt)
    };
  }

  if (
    STREAM_EXTS.has(ext) ||
    ct === 'application/vnd.apple.mpegurl' ||
    ct === 'application/x-mpegurl' ||
    ct === 'audio/mpegurl' ||
    ct === 'application/dash+xml' ||
    ((ct === 'text/plain' || ct === 'application/octet-stream' || !ct) &&
      /(?:^|[/?&=])(m3u8|chunklist|master\.m3u8|playlist\.m3u8)(?:[&=?#]|$)/i.test(rawUrl))
  ) {
    const resolvedExt = ext || (ct.includes('dash') ? 'mpd' : 'm3u8');
    return {
      isMedia: true,
      category: 'stream',
      ext: resolvedExt,
      filename: extractFilename(rawUrl, contentDisposition, resolvedExt)
    };
  }

  const NON_MEDIA_TS_CT_RE =
    /^(?:text\/|application\/(?:javascript|x-javascript|typescript|x-typescript|ecmascript|json|xml|xhtml\+xml))/;
  if (
    ct === 'video/mp2t' ||
    (SEGMENT_EXTS.has(ext) && !(ext === 'ts' && NON_MEDIA_TS_CT_RE.test(ct)))
  ) {
    const resolvedExt = ext || 'ts';
    return {
      isMedia: true,
      category: 'segment',
      ext: resolvedExt,
      filename: extractFilename(rawUrl, contentDisposition, resolvedExt)
    };
  }

  if (AUDIO_EXTS.has(ext) || ct.startsWith('audio/')) {
    const resolvedExt = ext || ct.split('/')[1]?.replace('mpeg', 'mp3').replace('x-', '') || 'mp3';
    return {
      isMedia: true,
      category: 'audio',
      ext: resolvedExt,
      filename: extractFilename(rawUrl, contentDisposition, resolvedExt)
    };
  }

  if (SUBTITLE_EXTS.has(ext) || ct === 'text/vtt' || ct === 'application/x-subrip') {
    const resolvedExt = ext || (ct === 'text/vtt' ? 'vtt' : 'srt');
    return {
      isMedia: true,
      category: 'subtitle',
      ext: resolvedExt,
      filename: extractFilename(rawUrl, contentDisposition, resolvedExt)
    };
  }

  if (VIDEO_EXTS.has(ext) || ct.startsWith('video/') || customExts.has(ext)) {
    const resolvedExt = ext || ct.split('/')[1]?.replace('x-', '') || 'mp4';
    return {
      isMedia: true,
      category: 'video',
      ext: resolvedExt,
      filename: extractFilename(rawUrl, contentDisposition, resolvedExt)
    };
  }

  return { isMedia: false };
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '未知大小';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = Number(bytes);
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatDuration(sec: number): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return '';
  const total = Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Parses duration (seconds) from MP4/fMP4 header bytes by reading `moov/mvhd`,
 * `moov/mvex/mehd`, `moov/trak/mdia/mdhd`, and top-level DASH `sidx` boxes.
 */
export function parseMp4Duration(bytes: Uint8Array): number {
  if (!bytes || bytes.length < 16) return 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const readType = (offset: number): string =>
    String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);

  const readU64 = (offset: number): number => {
    const hi = view.getUint32(offset, false);
    const lo = view.getUint32(offset + 4, false);
    return hi * 4294967296 + lo;
  };

  let timescale = 0;
  let mvhdDuration = 0;
  let mehdDuration = 0;
  let mdhdBestSec = 0;
  let sidxSec = 0;

  const walk = (start: number, end: number, depth: number) => {
    if (depth > 5) return;
    let pos = start;
    while (pos + 8 <= end) {
      let boxSize = view.getUint32(pos, false);
      const type = readType(pos + 4);
      let headerSize = 8;
      if (boxSize === 1) {
        if (pos + 16 > end) break;
        boxSize = readU64(pos + 8);
        headerSize = 16;
      } else if (boxSize === 0) {
        boxSize = end - pos;
      }
      if (boxSize < headerSize) break;
      const boxEnd = Math.min(end, pos + boxSize);
      const payload = pos + headerSize;

      if (type === 'moov' || type === 'mvex' || type === 'trak' || type === 'mdia') {
        walk(payload, boxEnd, depth + 1);
      } else if (type === 'mvhd' && payload + 20 <= boxEnd) {
        const version = bytes[payload];
        if (version === 0 && payload + 20 <= boxEnd) {
          timescale = view.getUint32(payload + 12, false);
          mvhdDuration = view.getUint32(payload + 16, false);
        } else if (version === 1 && payload + 32 <= boxEnd) {
          timescale = view.getUint32(payload + 20, false);
          mvhdDuration = readU64(payload + 24);
        }
      } else if (type === 'mehd' && payload + 8 <= boxEnd) {
        const version = bytes[payload];
        if (version === 0 && payload + 8 <= boxEnd) {
          mehdDuration = view.getUint32(payload + 4, false);
        } else if (version === 1 && payload + 12 <= boxEnd) {
          mehdDuration = readU64(payload + 4);
        }
      } else if (type === 'mdhd' && payload + 20 <= boxEnd) {
        const version = bytes[payload];
        let ts = 0;
        let dur = 0;
        if (version === 0 && payload + 20 <= boxEnd) {
          ts = view.getUint32(payload + 12, false);
          dur = view.getUint32(payload + 16, false);
        } else if (version === 1 && payload + 32 <= boxEnd) {
          ts = view.getUint32(payload + 20, false);
          dur = readU64(payload + 24);
        }
        if (ts > 0 && dur > 0 && dur < 0xffffffffffff) {
          const s = dur / ts;
          if (Number.isFinite(s) && s > mdhdBestSec && s < 86400) mdhdBestSec = s;
        }
      } else if (type === 'sidx' && payload + 24 <= boxEnd) {
        const version = bytes[payload];
        const ts = view.getUint32(payload + 8, false);
        const refCountOffset = version === 0 ? payload + 22 : payload + 30;
        const entriesOffset = refCountOffset + 2;
        if (ts > 0 && entriesOffset <= boxEnd) {
          const refCount = view.getUint16(refCountOffset, false);
          let sumDur = 0;
          let parsedCount = 0;
          for (let i = 0; i < refCount; i++) {
            const ePos = entriesOffset + i * 12;
            if (ePos + 8 > boxEnd) break;
            sumDur += view.getUint32(ePos + 4, false);
            parsedCount++;
          }
          if (parsedCount > 0 && sumDur > 0) {
            const s = sumDur / ts;
            if (Number.isFinite(s) && s > sidxSec && s < 86400) sidxSec = s;
          }
        }
      }

      pos = boxEnd;
    }
  };

  walk(0, bytes.length, 0);
  if (timescale > 0) {
    const rawDur = mvhdDuration > 0 ? mvhdDuration : mehdDuration;
    if (rawDur > 0 && rawDur < 0xffffffffffff) {
      const sec = rawDur / timescale;
      if (Number.isFinite(sec) && sec > 0 && sec < 86400) return sec;
    }
  }
  if (mdhdBestSec > 0) return mdhdBestSec;
  if (sidxSec > 0) return sidxSec;
  return 0;
}

export function extractResolutionFromUrl(url: string): string {
  if (!url) return '';
  const m = url.match(/(?:\/|_|-)(\d{3,4}x\d{3,4}|\d{3,4}p)(?:\/|_|-|\.)/i);
  if (m) return m[1];
  return instagramAdapter.extractResolution?.(url) || '';
}

export function formatResolutionLabel(resStr: string): string {
  if (!resStr) return '';
  const m = resStr.match(/^(\d+)x(\d+)$/i);
  if (m) {
    const w = parseInt(m[1], 10);
    const h = parseInt(m[2], 10);
    const shortSide = Math.min(w, h);
    let tier = `${shortSide}P`;
    if (shortSide >= 2160) tier = '4K';
    else if (shortSide >= 1440) tier = '2K';
    else if (shortSide >= 1080) tier = '1080P';
    else if (shortSide >= 720) tier = '720P';
    else if (shortSide >= 480) tier = '480P';
    else if (shortSide >= 360) tier = '360P';
    return `${tier} · ${w}×${h}`;
  }
  return resStr.toUpperCase();
}

const QUALITY_SEG_RE =
  /^(pl|vid|aud|audio|video|hls|dash|avc1|hev1|hvc1|vp09|av01|mp4a|hd|sd|fhd|uhd|4k|2k|high|medium|med|low|\d+x\d+|\d{3,4}p|\d+k)$/i;

function hashString(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * Computes a deduplication key for `blob:` MSE videos so that two different
 * `blob:https://.../<uuid>` URLs pointing to the exact same video collapse into one card.
 * Requires a non-empty `poster` (URL or first-frame data URL) to avoid false merges.
 */
export function getBlobDuplicateKey(
  item: Pick<MediaItem, 'url' | 'isBlob' | 'poster' | 'resolution' | 'duration'>
): string {
  if (!item || !(item.isBlob || item.url?.startsWith('blob:'))) return '';
  if (!item.poster) return '';
  if (/^https?:\/\//i.test(item.poster)) {
    return `blob-asset:${hashString(item.poster)}`;
  }
  const durBucket = item.duration && item.duration > 0 ? Math.round(item.duration / 2) : 0;
  const res = (item.resolution || '').toLowerCase();
  return `blob-asset:${hashString(item.poster)}:${res}:${durBucket}`;
}

export function getMediaGroupKey(
  item: Pick<MediaItem, 'url' | 'isBlob' | 'category' | 'poster' | 'resolution' | 'duration'>
): string {
  if (!item || !item.url) return 'unknown';
  if (item.isBlob || item.url.startsWith('blob:')) {
    const dedup = getBlobDuplicateKey(item);
    return dedup || `blob:${item.url}`;
  }
  const cat = item.category || 'video';
  try {
    const u = new URL(item.url);
    if (u.pathname === '/videoplayback') {
      const idParam = u.searchParams.get('id') || u.searchParams.get('ei') || 'yt';
      return `yt:/videoplayback/${idParam}:${cat}`;
    }
    const igAssetId = extractInstagramAssetId(item.url);
    if (igAssetId) {
      return `ig:${igAssetId}:${cat}`;
    }
    const segs = u.pathname.split('/').filter(Boolean);
    if (segs.length >= 2 && (segs[0] === 'amplify_video' || segs[0] === 'ext_tw_video' || /^\d{8,}$/.test(segs[1]))) {
      return `${u.origin}/${segs[0]}/${segs[1]}`;
    }
    if (segs.length >= 2 && segs.slice(0, -1).some((s) => QUALITY_SEG_RE.test(s))) {
      const dirSegs = segs.slice(0, -1);
      while (dirSegs.length > 1 && QUALITY_SEG_RE.test(dirSegs[dirSegs.length - 1])) {
        dirSegs.pop();
      }
      return `${u.origin}/${dirSegs.join('/')}`;
    }
    const cleanPath = u.pathname
      .replace(/(?:\/|[_-])(\d{3,4}x\d{3,4}|\d{3,4}p|4k|2k|fhd|uhd|hd|sd|high|medium|low)(?=\.[^.]+$)/i, '')
      .replace(/\/(master|playlist|index)(?=\.m3u8$)/i, '');
    return `${u.origin}${cleanPath}`;
  } catch {
    return item.url;
  }
}
