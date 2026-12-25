interface MseBufferEntry {
  id: number;
  mediaSource: MediaSource;
  mime: string;
  kind: 'video' | 'audio';
  chunks: Uint8Array[];
  bytes: number;
  lastUpdated: number;
}

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_start',
  world: 'MAIN',
  allFrames: true,
  main() {
    const win = window as unknown as Record<string, unknown>;
    if (win.__mediaSnifferMseHooked) return;
    win.__mediaSnifferMseHooked = true;

    const MAX_BYTES = 500 * 1024 * 1024;
    let totalBytes = 0;
    let sbIdCounter = 1;
    const buffers = new Map<number, MseBufferEntry>();
    const urlToMediaSource = new Map<string, MediaSource>();
    const mediaSourceToUrl = new Map<MediaSource, string>();
    const reportedMseUrls = new Set<string>();

    function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
      const out = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        out.set(c, offset);
        offset += c.byteLength;
      }
      return out;
    }

    function getMatchingEntries(targetBlobUrl = ''): MseBufferEntry[] {
      const all = Array.from(buffers.values()).filter((e) => e.bytes > 0);
      if (targetBlobUrl) {
        if (!urlToMediaSource.has(targetBlobUrl)) {
          return [];
        }
        const targetMs = urlToMediaSource.get(targetBlobUrl);
        return all.filter((e) => e.mediaSource === targetMs);
      }
      return all;
    }

    win.__mediaSnifferMSE = {
      getStats(targetBlobUrl = '') {
        const entries = getMatchingEntries(targetBlobUrl);
        let matchedBytes = 0;
        const tracks = entries.map((entry) => {
          matchedBytes += entry.bytes;
          return {
            id: entry.id,
            mime: entry.mime,
            kind: entry.kind,
            chunks: entry.chunks.length,
            bytes: entry.bytes,
            lastUpdated: entry.lastUpdated
          };
        });
        return {
          totalBytes: matchedBytes,
          exactMatch: Boolean(targetBlobUrl && urlToMediaSource.has(targetBlobUrl)),
          tracks
        };
      },
      clear() {
        buffers.clear();
        totalBytes = 0;
      },
      getPrimaryBuffers(targetBlobUrl = '') {
        const entries = getMatchingEntries(targetBlobUrl);
        let bestVideo: MseBufferEntry | null = null;
        let bestAudio: MseBufferEntry | null = null;
        const hasExact = Boolean(targetBlobUrl && urlToMediaSource.has(targetBlobUrl));

        for (const entry of entries) {
          if (entry.kind === 'audio') {
            if (!bestAudio || (hasExact ? entry.bytes > bestAudio.bytes : entry.lastUpdated > bestAudio.lastUpdated)) {
              bestAudio = entry;
            }
          } else {
            if (!bestVideo || (hasExact ? entry.bytes > bestVideo.bytes : entry.lastUpdated > bestVideo.lastUpdated)) {
              bestVideo = entry;
            }
          }
        }
        // IMPORTANT: When targetBlobUrl matched a specific MediaSource instance (`hasExact`),
        // NEVER borrow audio/video from a different MediaSource — silent videos must stay silent
        // instead of getting another video's audio with mismatched duration.
        return {
          video: bestVideo ? { mime: bestVideo.mime, data: concatChunks(bestVideo.chunks, bestVideo.bytes) } : null,
          audio: bestAudio ? { mime: bestAudio.mime, data: concatChunks(bestAudio.chunks, bestAudio.bytes) } : null
        };
      }
    };

    function reportDisguisedStream(url: string | undefined) {
      try {
        if (!url || typeof url !== 'string' || !url.startsWith('http')) return;
        window.postMessage({ __mediaSnifferStream: true, url, referer: location.href }, '*');
      } catch {
        // ignore
      }
    }

    function reportYtStreamingData(data: unknown) {
      try {
        if (!data || typeof data !== 'object') return;
        const sd = (data as { streamingData?: { formats?: unknown[]; adaptiveFormats?: unknown[] }; videoDetails?: { title?: string } }).streamingData;
        if (!sd) return;
        const rawList = [...(sd.formats || []), ...(sd.adaptiveFormats || [])];
        const title =
          (data as { videoDetails?: { title?: string } }).videoDetails?.title || document.title || '';
        const formats: Array<{
          url: string;
          mime: string;
          size: number;
          resolution: string;
          itag: number;
        }> = [];
        for (const f of rawList) {
          if (!f || typeof f !== 'object') continue;
          const item = f as {
            url?: string;
            mimeType?: string;
            contentLength?: string | number;
            qualityLabel?: string;
            width?: number;
            height?: number;
            itag?: number;
          };
          if (!item.url || typeof item.url !== 'string' || !item.url.startsWith('http')) continue;
          const res =
            item.width && item.height
              ? `${item.width}x${item.height}`
              : item.qualityLabel || '';
          formats.push({
            url: item.url,
            mime: (item.mimeType || '').split(';')[0].trim(),
            size: Number(item.contentLength) || 0,
            resolution: res,
            itag: Number(item.itag) || 0
          });
        }
        if (formats.length > 0) {
          window.postMessage({ __mediaSnifferYtFormats: true, formats, title }, '*');
        }
      } catch {
        // ignore
      }
    }

    if (location.hostname.includes('youtube.com')) {
      const checkInitialYt = () => {
        reportYtStreamingData((window as unknown as { ytInitialPlayerResponse?: unknown }).ytInitialPlayerResponse);
      };
      setTimeout(checkInitialYt, 800);
      window.addEventListener('yt-navigate-finish', () => setTimeout(checkInitialYt, 800));
    }

    if (typeof window.fetch === 'function') {
      const origFetch = window.fetch;
      window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
        const promise = origFetch.call(this, input, init);
        promise
          .then((res) => {
            try {
              if (!res || !res.ok) return;
              const reqUrl = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
              const ct = (res.headers.get('content-type') || '').toLowerCase();
              if (location.hostname.includes('youtube.com') && (res.url || reqUrl).includes('/youtubei/v1/player') && ct.includes('json')) {
                res
                  .clone()
                  .json()
                  .then((json) => reportYtStreamingData(json))
                  .catch(() => {});
              } else if (ct.includes('mpegurl') || ct.includes('text') || ct.includes('octet-stream') || !ct) {
                const len = parseInt(res.headers.get('content-length') || '0', 10);
                if (len > 512 * 1024) return;
                res
                  .clone()
                  .text()
                  .then((txt) => {
                    if (txt && txt.trimStart().startsWith('#EXTM3U')) {
                      reportDisguisedStream(res.url || reqUrl);
                    }
                  })
                  .catch(() => {});
              }
            } catch {
              // ignore
            }
          })
          .catch(() => {});
        return promise;
      };
    }

    if (typeof XMLHttpRequest !== 'undefined') {
      const origOpen = XMLHttpRequest.prototype.open;
      const origSend = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.open = function (method: string, url: string | URL, ...rest: unknown[]) {
        (this as XMLHttpRequest & { __msUrl?: string }).__msUrl = typeof url === 'string' ? url : String(url);
        return (origOpen as (...a: unknown[]) => void).call(this, method, url, ...rest);
      };
      XMLHttpRequest.prototype.send = function (body?: Document | XMLHttpRequestBodyInit | null) {
        this.addEventListener('load', () => {
          try {
            if (this.responseType && this.responseType !== 'text') return;
            const txt = this.responseText;
            if (typeof txt === 'string' && txt.length < 512 * 1024 && txt.trimStart().startsWith('#EXTM3U')) {
              reportDisguisedStream(this.responseURL || (this as XMLHttpRequest & { __msUrl?: string }).__msUrl);
            }
          } catch {
            // ignore
          }
        });
        return origSend.call(this, body);
      };
    }

    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const origCreateObjectURL = URL.createObjectURL;
      URL.createObjectURL = function (obj: Blob | MediaSource) {
        const url = origCreateObjectURL.call(this, obj);
        try {
          if (typeof MediaSource !== 'undefined' && obj instanceof MediaSource) {
            urlToMediaSource.set(url, obj);
            mediaSourceToUrl.set(obj, url);
          }
        } catch {
          // ignore
        }
        return url;
      };
    }

    if (typeof MediaSource === 'undefined' || typeof SourceBuffer === 'undefined') return;

    const origAddSourceBuffer = MediaSource.prototype.addSourceBuffer;
    MediaSource.prototype.addSourceBuffer = function (mimeType: string) {
      const sb = origAddSourceBuffer.call(this, mimeType);
      const msInstance = this;
      try {
        const mime = String(mimeType || 'video/mp4');
        const kind: 'video' | 'audio' = mime.toLowerCase().includes('audio') ? 'audio' : 'video';
        const id = sbIdCounter++;
        const entry: MseBufferEntry = {
          id,
          mediaSource: msInstance,
          mime,
          kind,
          chunks: [],
          bytes: 0,
          lastUpdated: Date.now()
        };
        buffers.set(id, entry);

        const origAppend = sb.appendBuffer;
        sb.appendBuffer = function (data: BufferSource) {
          try {
            let u8: Uint8Array | null = null;
            if (data instanceof ArrayBuffer) {
              u8 = new Uint8Array(data.slice(0));
            } else if (ArrayBuffer.isView(data)) {
              u8 = new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
            }
            if (u8) {
              if (totalBytes + u8.byteLength > MAX_BYTES) {
                const sorted = Array.from(buffers.values())
                  .filter((b) => b.mediaSource !== msInstance && b.bytes > 0)
                  .sort((a, b) => a.lastUpdated - b.lastUpdated);
                for (const old of sorted) {
                  buffers.delete(old.id);
                  totalBytes -= old.bytes;
                  if (totalBytes + u8.byteLength <= MAX_BYTES) break;
                }
              }
              if (totalBytes + u8.byteLength <= MAX_BYTES) {
                entry.chunks.push(u8);
                entry.bytes += u8.byteLength;
                entry.lastUpdated = Date.now();
                totalBytes += u8.byteLength;
                const msUrl = mediaSourceToUrl.get(msInstance);
                if (msUrl && !reportedMseUrls.has(msUrl)) {
                  reportedMseUrls.add(msUrl);
                  try {
                    window.postMessage(
                      { __mediaSnifferMseBlob: true, url: msUrl, title: document.title || '' },
                      '*'
                    );
                  } catch {
                    // ignore
                  }
                }
              }
            }
          } catch {
            // never break page playback
          }
          return origAppend.call(this, data);
        };
      } catch {
        // ignore
      }
      return sb;
    };
  }
});
