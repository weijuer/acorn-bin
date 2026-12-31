import type { M3u8AudioMedia, M3u8Segment, M3u8SegmentKey, M3u8Variant, ParsedM3u8 } from './types';

function resolveUrl(base: string, relative: string): string {
  try {
    return new URL(relative, base).href;
  } catch {
    return relative;
  }
}

function parseAttributes(str: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(str)) !== null) {
    attrs[m[1].toUpperCase()] = m[3] !== undefined ? m[3] : m[2];
  }
  return attrs;
}

export async function parseM3U8(url: string, signal?: AbortSignal): Promise<ParsedM3u8> {
  const res = await fetch(url, { credentials: 'include', signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  if (!lines.some((l) => l.startsWith('#EXTM3U'))) {
    throw new Error('不是有效的 M3U8 播放列表');
  }

  const audioMedia: M3u8AudioMedia[] = [];
  for (const line of lines) {
    if (line.startsWith('#EXT-X-MEDIA:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-MEDIA:'.length));
      if ((attrs.TYPE || '').toUpperCase() === 'AUDIO' && attrs.URI) {
        audioMedia.push({
          groupId: attrs['GROUP-ID'] || '',
          name: attrs.NAME || attrs.LANGUAGE || '默认音轨',
          language: attrs.LANGUAGE || '',
          isDefault: (attrs.DEFAULT || '').toUpperCase() === 'YES',
          uri: resolveUrl(url, attrs.URI)
        });
      }
    }
  }

  const variants: M3u8Variant[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF:')) {
      const attrs = parseAttributes(lines[i].slice('#EXT-X-STREAM-INF:'.length));
      const nextLine = lines[i + 1];
      if (nextLine && !nextLine.startsWith('#')) {
        const audioGroup = attrs.AUDIO || '';
        const matchedAudio =
          audioMedia.find((a) => a.groupId === audioGroup && a.isDefault) ||
          audioMedia.find((a) => a.groupId === audioGroup) ||
          audioMedia[0] ||
          null;
        variants.push({
          url: resolveUrl(url, nextLine),
          bandwidth: Number(attrs.BANDWIDTH || 0),
          resolution: attrs.RESOLUTION || '',
          codecs: attrs.CODECS || '',
          audioUri: matchedAudio ? matchedAudio.uri : '',
          audioName: matchedAudio ? matchedAudio.name : ''
        });
      }
    }
  }

  if (variants.length > 0) {
    variants.sort((a, b) => b.bandwidth - a.bandwidth);
    return { type: 'master', url, variants, audioMedia };
  }

  const segments: M3u8Segment[] = [];
  let totalDuration = 0;
  let currentKey: M3u8SegmentKey | null = null;
  let initMapUrl: string | null = null;
  let initMapRange: string | null = null;
  let pendingDuration = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-KEY:'.length));
      currentKey = {
        method: (attrs.METHOD || 'NONE').toUpperCase(),
        uri: attrs.URI ? resolveUrl(url, attrs.URI) : '',
        iv: attrs.IV || ''
      };
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-MAP:'.length));
      if (attrs.URI) {
        initMapUrl = resolveUrl(url, attrs.URI);
        initMapRange = attrs.BYTERANGE || null;
      }
    } else if (line.startsWith('#EXTINF:')) {
      const dur = parseFloat(line.slice('#EXTINF:'.length).split(',')[0]);
      pendingDuration = Number.isFinite(dur) ? dur : 0;
    } else if (!line.startsWith('#')) {
      totalDuration += pendingDuration;
      segments.push({
        index: segments.length,
        url: resolveUrl(url, line),
        duration: pendingDuration,
        key: currentKey ? { ...currentKey } : null
      });
      pendingDuration = 0;
    }
  }

  return {
    type: 'media',
    url,
    segments,
    initMapUrl,
    initMapRange,
    totalDuration,
    encrypted: segments.some((s) => s.key && s.key.method !== 'NONE')
  };
}

export async function estimateM3u8Size(
  playlist: Extract<ParsedM3u8, { type: 'media' }>,
  signal?: AbortSignal
): Promise<number> {
  if (!playlist || !playlist.segments || playlist.segments.length === 0) return 0;
  const segs = playlist.segments;
  const sampleIndices = segs.length > 2 ? [0, Math.floor(segs.length / 2)] : [0];
  let totalSampleBytes = 0;
  let validSamples = 0;

  await Promise.all(
    sampleIndices.map(async (idx) => {
      try {
        const res = await fetch(segs[idx].url, { method: 'HEAD', signal });
        const len = parseInt(res.headers.get('content-length') || '0', 10);
        if (len > 0) {
          totalSampleBytes += len;
          validSamples++;
        }
      } catch {
        // ignore HEAD failures
      }
    })
  );

  if (validSamples > 0) {
    const avgSegBytes = totalSampleBytes / validSamples;
    return Math.round(avgSegBytes * segs.length);
  }
  return 0;
}

export function parseTimeToSeconds(str: string): number | null {
  if (!str || typeof str !== 'string') return null;
  const clean = str.trim();
  if (!clean) return null;
  if (/^\d+(\.\d+)?$/.test(clean)) return parseFloat(clean);
  const parts = clean.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

export function sliceSegmentsByTime(
  segments: M3u8Segment[],
  startSec: number | null = null,
  endSec: number | null = null
): { segments: M3u8Segment[]; duration: number } {
  if (!Array.isArray(segments) || segments.length === 0) {
    return { segments: [], duration: 0 };
  }
  const hasStart = startSec !== null && Number.isFinite(startSec) && startSec > 0;
  const hasEnd = endSec !== null && Number.isFinite(endSec) && endSec > 0;
  if (!hasStart && !hasEnd) {
    const total = segments.reduce((acc, s) => acc + (s.duration || 0), 0);
    return { segments, duration: total };
  }

  const out: M3u8Segment[] = [];
  let cursor = 0;
  let outDur = 0;
  for (const seg of segments) {
    const dur = seg.duration || 0;
    const segStart = cursor;
    const segEnd = cursor + dur;
    cursor = segEnd;
    if (hasStart && segEnd <= (startSec as number)) continue;
    if (hasEnd && segStart >= (endSec as number)) break;
    out.push(seg);
    outDur += dur;
  }
  return { segments: out, duration: outDur };
}

function parseHexIv(ivHex: string, seqIndex: number): Uint8Array<ArrayBuffer> {
  if (ivHex) {
    const clean = ivHex.replace(/^0x/i, '').padStart(32, '0');
    const bytes = new Uint8Array(new ArrayBuffer(16));
    for (let i = 0; i < 16; i++) {
      bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    }
    return bytes;
  }
  const bytes = new Uint8Array(new ArrayBuffer(16));
  const view = new DataView(bytes.buffer);
  view.setUint32(12, seqIndex, false);
  return bytes;
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  retries = 3
): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    try {
      const res = await fetch(url, init);
      if (res.ok) return res;
      if ([408, 429, 500, 502, 503, 504].includes(res.status) && attempt < retries) {
        await new Promise((r) => setTimeout(r, 500 * Math.pow(2, attempt)));
        continue;
      }
      return res;
    } catch (err) {
      if ((err as Error).name === 'AbortError' || attempt >= retries) {
        throw err;
      }
      lastErr = err;
      await new Promise((r) => setTimeout(r, 500 * Math.pow(2, attempt)));
    }
  }
  throw lastErr || new Error('Fetch failed');
}

export async function downloadAndMergeM3U8(
  playlist: Extract<ParsedM3u8, { type: 'media' }>,
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal,
  options?: {
    concurrency?: number;
    isPaused?: () => boolean;
    waitIfPaused?: () => Promise<void>;
    getPauseSignal?: () => AbortSignal | undefined;
  }
): Promise<Blob> {
  const { segments, initMapUrl, initMapRange } = playlist;
  if (!segments || segments.length === 0) {
    throw new Error('没有可下载的分片');
  }

  function makeCombinedSignal(): { sig?: AbortSignal; cleanup: () => void } {
    const pauseSig = options?.getPauseSignal?.();
    if (!signal && !pauseSig) return { sig: undefined, cleanup: () => {} };
    if (signal && !pauseSig) return { sig: signal, cleanup: () => {} };
    if (!signal && pauseSig) return { sig: pauseSig, cleanup: () => {} };
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    if (signal!.aborted || pauseSig!.aborted) {
      ctrl.abort();
      return { sig: ctrl.signal, cleanup: () => {} };
    }
    signal!.addEventListener('abort', onAbort, { once: true });
    pauseSig!.addEventListener('abort', onAbort, { once: true });
    return {
      sig: ctrl.signal,
      cleanup: () => {
        signal!.removeEventListener('abort', onAbort);
        pauseSig!.removeEventListener('abort', onAbort);
      }
    };
  }

  const keyCache = new Map<string, CryptoKey>();
  async function getCryptoKey(keyUri: string, sig?: AbortSignal): Promise<CryptoKey> {
    if (keyCache.has(keyUri)) return keyCache.get(keyUri)!;
    const res = await fetchWithRetry(keyUri, { credentials: 'include', signal: sig });
    if (!res.ok) throw new Error(`获取密钥失败: HTTP ${res.status}`);
    const rawKey = await res.arrayBuffer();
    const cryptoKey = await crypto.subtle.importKey('raw', rawKey, { name: 'AES-CBC' }, false, ['decrypt']);
    keyCache.set(keyUri, cryptoKey);
    return cryptoKey;
  }

  const chunks: Uint8Array<ArrayBuffer>[] = new Array(segments.length);
  let completed = 0;
  const rawConc = Number(options?.concurrency);
  const concurrency = Number.isFinite(rawConc) ? Math.max(1, Math.min(8, Math.round(rawConc))) : 4;

  let initChunk: Uint8Array<ArrayBuffer> | null = null;
  if (initMapUrl) {
    const headers: Record<string, string> = {};
    if (initMapRange) {
      const m = initMapRange.match(/^(\d+)@(\d+)$/);
      if (m) {
        const len = parseInt(m[1], 10);
        const start = parseInt(m[2], 10);
        headers.Range = `bytes=${start}-${start + len - 1}`;
      }
    }
    let mapRes = await fetchWithRetry(initMapUrl, { credentials: 'include', headers, signal });
    if (!mapRes.ok && headers.Range) {
      mapRes = await fetchWithRetry(initMapUrl, { credentials: 'include', signal });
    }
    if (mapRes.ok) {
      initChunk = new Uint8Array(await mapRes.arrayBuffer());
    }
  }

  async function downloadSegment(idx: number) {
    const seg = segments[idx];
    const { sig, cleanup } = makeCombinedSignal();
    try {
      const res = await fetchWithRetry(seg.url, { credentials: 'include', signal: sig });
      if (!res.ok) throw new Error(`分片 ${idx + 1} 下载失败: HTTP ${res.status}`);
      let buf = await res.arrayBuffer();

      if (seg.key && seg.key.method === 'AES-128' && seg.key.uri) {
        const key = await getCryptoKey(seg.key.uri, sig);
        const iv = parseHexIv(seg.key.iv, idx);
        buf = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, buf);
      }

      chunks[idx] = new Uint8Array(buf);
      completed++;
      onProgress?.(completed, segments.length);
    } finally {
      cleanup();
    }
  }

  const queue: number[] = Array.from({ length: segments.length }, (_, i) => i);
  const failedIndices: number[] = [];

  async function worker() {
    while (queue.length > 0) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (options?.isPaused?.() && options?.waitIfPaused) {
        await options.waitIfPaused();
        continue;
      }
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const idx = queue.shift();
      if (idx === undefined) break;
      try {
        await downloadSegment(idx);
      } catch (err) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        if (options?.isPaused?.()) {
          // Immediately aborted due to pause: put segment back at head so Resume fetches it cleanly
          queue.unshift(idx);
          if (options.waitIfPaused) await options.waitIfPaused();
          continue;
        }
        if ((err as Error).name === 'AbortError') throw err;
        failedIndices.push(idx);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, segments.length) }, worker));

  // Sequential fallback retry for transient failures caused by concurrent bursts
  if (failedIndices.length > 0) {
    failedIndices.sort((a, b) => a - b);
    for (let i = 0; i < failedIndices.length; ) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (options?.isPaused?.() && options?.waitIfPaused) {
        await options.waitIfPaused();
        continue;
      }
      const idx = failedIndices[i];
      await new Promise((r) => setTimeout(r, 400));
      try {
        await downloadSegment(idx);
        i++;
      } catch (err) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        if (options?.isPaused?.()) {
          if (options.waitIfPaused) await options.waitIfPaused();
          continue;
        }
        throw err;
      }
    }
  }

  const allParts = initChunk ? [initChunk, ...chunks] : chunks;
  return new Blob(allParts, { type: initChunk ? 'video/mp4' : 'video/mp2t' });
}
