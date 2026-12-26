import { getPlatformPosterSelectors, shouldIgnoreVideoByPlatform } from '../utils/platforms';

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_start',
  allFrames: true,
  main() {
    window.addEventListener('message', (event) => {
      if (event.source !== window) return;
      const data = event.data as {
        __mediaSnifferStream?: boolean;
        __mediaSnifferMseBlob?: boolean;
        __mediaSnifferYtFormats?: boolean;
        formats?: unknown[];
        url?: string;
        referer?: string;
        title?: string;
      } | null;
      if (!data) return;
      try {
        if (data.__mediaSnifferStream && data.url) {
          chrome.runtime.sendMessage({
            type: 'ADD_DISGUISED_STREAM',
            url: data.url,
            referer: data.referer || location.href
          });
        } else if (data.__mediaSnifferMseBlob && data.url) {
          chrome.runtime.sendMessage({
            type: 'ADD_MSE_BLOB',
            url: data.url,
            title: data.title || document.title || '',
            referer: location.href
          });
        } else if (data.__mediaSnifferYtFormats && Array.isArray(data.formats)) {
          chrome.runtime.sendMessage({
            type: 'ADD_YT_FORMATS',
            formats: data.formats,
            title: data.title || document.title || '',
            referer: location.href
          });
        }
      } catch {
        // ignore if extension context invalidated
      }
    });

    // Real-time single-active-playback tracker (play / playing / pause / ended)
    let lastPlayingUrl = '';

    function sendPlaybackState(url: string, isPlaying: boolean) {
      try {
        chrome.runtime.sendMessage({
          type: 'PLAYBACK_STATE',
          url,
          isPlaying
        });
      } catch {
        // ignore if extension context invalidated
      }
    }

    function getMediaUrl(el: EventTarget | null): string {
      if (!(el instanceof HTMLMediaElement)) return '';
      return (el.currentSrc || el.src || '').trim();
    }

    function onMediaPlay(event: Event) {
      const el = event.target;
      if (!(el instanceof HTMLMediaElement) || el.paused || el.ended) return;
      const url = getMediaUrl(el);
      if (!url || url.startsWith('data:')) return;
      if (lastPlayingUrl === url) return;
      lastPlayingUrl = url;
      sendPlaybackState(url, true);
    }

    function onMediaPauseOrEnd(event: Event) {
      const el = event.target;
      if (!(el instanceof HTMLMediaElement)) return;
      const url = getMediaUrl(el);
      if (!url || url !== lastPlayingUrl) return;
      lastPlayingUrl = '';
      sendPlaybackState(url, false);
    }

    document.addEventListener('play', onMediaPlay, true);
    document.addEventListener('playing', onMediaPlay, true);
    document.addEventListener('pause', onMediaPauseOrEnd, true);
    document.addEventListener('ended', onMediaPauseOrEnd, true);

    function captureVideoPoster(video: HTMLVideoElement): string {
      if (video.poster) {
        try {
          return new URL(video.poster, location.href).href;
        } catch {
          return video.poster;
        }
      }
      // X / Instagram often render the video cover as a sibling <img> rather than video.poster
      const container =
        video.closest('[data-testid="videoPlayer"], [data-testid="videoComponent"], [role="presentation"], article, figure') ||
        video.parentElement;
      if (container) {
        const selectors = getPlatformPosterSelectors(location.href);
        if (selectors.length > 0) {
          const imgs = container.querySelectorAll<HTMLImageElement>(selectors.join(', '));
          for (const img of imgs) {
            if (!img.src) continue;
            const r = img.getBoundingClientRect();
            if (r.width >= 80 && r.height >= 80) return img.src;
          }
        }
      }
      if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return '';
      try {
        const maxW = 180;
        const scale = Math.min(1, maxW / video.videoWidth);
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(video.videoWidth * scale));
        c.height = Math.max(1, Math.round(video.videoHeight * scale));
        const ctx = c.getContext('2d');
        if (!ctx) return '';
        ctx.drawImage(video, 0, 0, c.width, c.height);
        return c.toDataURL('image/jpeg', 0.6);
      } catch {
        return '';
      }
    }

    function cleanPageTitle(raw: string): string {
      return (raw || '')
        .replace(/^\(\d+\+?\)\s*/, '')
        .replace(/\s*[|/·–-]\s*(X|Twitter|Instagram|YouTube|TikTok|小红书|哔哩哔哩|bilibili).*$/i, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 32);
    }

    function extractVideoTitle(video: HTMLVideoElement): string {
      const attr = (video.getAttribute('aria-label') || video.getAttribute('title') || '').trim();
      if (attr && !/^(embedded video|嵌入式视频|video|audio|media|play|pause)$/i.test(attr)) {
        return attr.replace(/\s+/g, ' ').slice(0, 32);
      }
      const article = video.closest('article, [role="article"], figure');
      if (article) {
        const tweetText = article.querySelector('[data-testid="tweetText"]');
        const candidate = tweetText || article.querySelector('figcaption, h1, h2, h3');
        const txt = (candidate?.textContent || '').replace(/\s+/g, ' ').trim();
        if (txt && txt.length >= 2) return txt.slice(0, 32);
      }
      return cleanPageTitle(document.title || '');
    }

    function extractVideoMeta(video: HTMLVideoElement) {
      const videos = Array.from(document.querySelectorAll('video'));
      const domOrder = videos.indexOf(video);
      const resolution =
        video.videoWidth && video.videoHeight ? `${video.videoWidth}x${video.videoHeight}` : '';
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      const poster = captureVideoPoster(video);
      const url = (video.currentSrc || video.src || '').trim();
      const title = extractVideoTitle(video);
      return { url, poster, resolution, duration, title, domOrder: domOrder >= 0 ? domOrder : undefined };
    }

    // Automatically report video first-frame thumbnail & metadata when loaded/playing
    const reportedMetaUrls = new Set<string>();
    const metaRetryCounts = new Map<string, number>();

    function sendVideoMeta(video: HTMLVideoElement, retry = 0) {
      if (!document.contains(video)) return;
      const meta = extractVideoMeta(video);
      if (!meta.url || meta.url.startsWith('data:')) return;
      const key = `${meta.url}|${Boolean(meta.poster)}|${meta.resolution}`;
      if (reportedMetaUrls.has(key)) return;
      try {
        chrome.runtime.sendMessage(
          {
            type: 'UPDATE_MEDIA_META',
            ...meta,
            title: meta.title || document.title || '',
            referer: location.href
          },
          (res) => {
            if (chrome.runtime.lastError) return;
            if (res?.ok) {
              if (reportedMetaUrls.size > 300) reportedMetaUrls.clear();
              reportedMetaUrls.add(key);
              metaRetryCounts.delete(key);
            } else if (retry < 3) {
              const prev = metaRetryCounts.get(key) || 0;
              if (prev < 3) {
                metaRetryCounts.set(key, prev + 1);
                setTimeout(() => sendVideoMeta(video, retry + 1), 350);
              }
            }
          }
        );
      } catch {
        // ignore
      }
    }

    function reportVideoMeta(event: Event) {
      const el = event.target;
      if (!(el instanceof HTMLVideoElement)) return;
      sendVideoMeta(el, 0);
    }

    document.addEventListener('loadedmetadata', reportVideoMeta, true);
    document.addEventListener('canplay', reportVideoMeta, true);
    document.addEventListener('loadeddata', reportVideoMeta, true);
    document.addEventListener('playing', reportVideoMeta, true);
    document.addEventListener('seeked', reportVideoMeta, true);

    // Fast initial sweep for videos already ready before listeners fired
    setTimeout(() => {
      document.querySelectorAll<HTMLVideoElement>('video').forEach((v) => {
        if (v.readyState >= 1 || v.poster) sendVideoMeta(v, 0);
      });
    }, 250);

    // Reverse Locate + Identify + PiP floating toolbar on hovered page <video> elements
    const REVERSE_BAR_ID = '__media-sniffer-video-toolbar';
    let hoveredVideo: HTMLVideoElement | null = null;
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    let hoverBar: HTMLDivElement | null = null;

    function safeI18n(key: string, fallback: string): string {
      try {
        return chrome?.i18n?.getMessage?.(key) || fallback;
      } catch {
        return fallback;
      }
    }

    function createPillBtn(label: string, onClick: (e: MouseEvent) => void): HTMLButtonElement {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.style.cssText =
        'border:none;background:transparent;color:#fff;padding:4px 9px;border-radius:999px;' +
        'font:600 11px/1.2 -apple-system,BlinkMacSystemFont,sans-serif;cursor:pointer;' +
        'white-space:nowrap;transition:background 0.14s ease,transform 0.12s ease;';
      btn.addEventListener('mouseenter', () => {
        btn.style.background = 'rgba(255,255,255,0.18)';
      });
      btn.addEventListener('mouseleave', () => {
        btn.style.background = 'transparent';
      });
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        btn.style.transform = 'scale(0.92)';
        setTimeout(() => {
          btn.style.transform = 'scale(1)';
        }, 120);
        onClick(e);
      });
      return btn;
    }

    function getOrCreateHoverBar(): HTMLDivElement {
      if (hoverBar && document.body.contains(hoverBar)) return hoverBar;
      const bar = document.createElement('div');
      bar.id = REVERSE_BAR_ID;
      bar.style.cssText =
        'position:fixed;z-index:2147483647;display:none;align-items:center;gap:2px;' +
        'padding:2px;border-radius:999px;border:1px solid rgba(255,255,255,0.24);' +
        'background:rgba(15,23,42,0.80);color:#fff;' +
        'backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);' +
        'box-shadow:0 6px 20px rgba(0,0,0,0.36);transition:opacity 0.16s ease;' +
        'pointer-events:auto;';

      const locateBtn = createPillBtn(
        safeI18n('reverseLocateBtn', '↗ 定位'),
        () => {
          const targetVideo = hoveredVideo || findVideoAtBar();
          if (!targetVideo) return;
          const meta = extractVideoMeta(targetVideo);
          try {
            chrome.runtime.sendMessage(
              {
                type: 'FOCUS_FROM_PAGE',
                url: meta.url,
                poster: meta.poster,
                duration: meta.duration || 0,
                videoIndex: meta.domOrder ?? -1
              },
              (res) => {
                void chrome.runtime.lastError;
                const orig = locateBtn.textContent;
                locateBtn.textContent = res?.ok ? '✓ 已定位' : '未匹配';
                setTimeout(() => {
                  locateBtn.textContent = orig;
                }, 900);
              }
            );
          } catch {
            // ignore
          }
        }
      );

      const pinBtn = createPillBtn(
        safeI18n('pagePinBtn', '📌 钉住'),
        () => {
          const targetVideo = hoveredVideo || findVideoAtBar();
          if (!targetVideo) return;
          const meta = extractVideoMeta(targetVideo);
          try {
            chrome.runtime.sendMessage(
              {
                type: 'PIN_FROM_PAGE',
                url: meta.url,
                poster: meta.poster,
                duration: meta.duration || 0,
                videoIndex: meta.domOrder ?? -1
              },
              (res) => {
                void chrome.runtime.lastError;
                const orig = pinBtn.textContent;
                if (res?.ok) {
                  pinBtn.textContent = res.pinned ? '✓ 已钉住' : '已取消';
                } else {
                  pinBtn.textContent = '未匹配';
                }
                setTimeout(() => {
                  pinBtn.textContent = orig;
                }, 900);
              }
            );
          } catch {
            // ignore
          }
        }
      );

      const identifyBtn = createPillBtn(
        safeI18n('pageIdentifyBtn', '◎ 识别'),
        () => {
          const targetVideo = hoveredVideo || findVideoAtBar();
          if (!targetVideo) return;
          const meta = extractVideoMeta(targetVideo);
          if (!meta.url && !meta.poster) return;
          try {
            chrome.runtime.sendMessage(
              {
                type: 'IDENTIFY_SINGLE_MEDIA',
                ...meta,
                url: meta.url || meta.poster,
                isPlaying: !targetVideo.paused && !targetVideo.ended,
                title: meta.title || document.title || '',
                referer: location.href
              },
              () => {
                void chrome.runtime.lastError;
                const orig = identifyBtn.textContent;
                identifyBtn.textContent = '✓ 已识别';
                setTimeout(() => {
                  identifyBtn.textContent = orig;
                }, 900);
              }
            );
          } catch {
            // ignore
          }
        }
      );

      const pipBtn = createPillBtn(
        safeI18n('pagePipBtn', '画中画'),
        async () => {
          if (!hoveredVideo) return;
          try {
            if (document.pictureInPictureElement === hoveredVideo) {
              await document.exitPictureInPicture();
            } else {
              await hoveredVideo.requestPictureInPicture();
            }
          } catch {
            // ignore
          }
        }
      );

      bar.append(locateBtn, pinBtn, identifyBtn, pipBtn);
      bar.addEventListener('mouseenter', () => {
        if (hideTimer) clearTimeout(hideTimer);
      });
      bar.addEventListener('mouseleave', () => scheduleHide());
      document.body.appendChild(bar);
      hoverBar = bar;
      return bar;
    }

    function positionHoverBar(video: HTMLVideoElement) {
      const rect = video.getBoundingClientRect();
      if (rect.width < 120 || rect.height < 80) {
        if (hoverBar) hoverBar.style.display = 'none';
        return;
      }
      const bar = getOrCreateHoverBar();
      bar.style.display = 'inline-flex';
      const barW = bar.offsetWidth || 235;
      bar.style.top = `${Math.max(8, rect.top + 8)}px`;
      bar.style.left = `${Math.max(8, Math.min(window.innerWidth - barW - 8, rect.right - barW - 8))}px`;
    }

    function findVideoAtBar(): HTMLVideoElement | null {
      if (!hoverBar) return null;
      const r = hoverBar.getBoundingClientRect();
      return findVideoAtPoint(r.left + r.width / 2, r.top + r.height / 2);
    }

    function scheduleHide() {
      if (hideTimer) clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        if (hoverBar && hoverBar.matches(':hover')) return;
        if (hoverBar) hoverBar.style.display = 'none';
        hoveredVideo = null;
      }, 280);
    }

    function findVideoAtPoint(x: number, y: number): HTMLVideoElement | null {
      const videos = document.querySelectorAll('video');
      let best: HTMLVideoElement | null = null;
      let bestArea = Number.POSITIVE_INFINITY;
      for (const v of videos) {
        if (shouldIgnoreVideoByPlatform(location.href, v)) continue;
        const rect = v.getBoundingClientRect();
        if (rect.width < 120 || rect.height < 80) continue;
        if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue;
        const area = rect.width * rect.height;
        if (area < bestArea) {
          bestArea = area;
          best = v;
        }
      }
      return best;
    }

    let lastHitCheck = 0;
    document.addEventListener(
      'mousemove',
      (e) => {
        const target = e.target;
        if (hoverBar && target instanceof Node && hoverBar.contains(target)) {
          if (hideTimer) clearTimeout(hideTimer);
          return;
        }
        const now = Date.now();
        if (now - lastHitCheck < 90) return;
        lastHitCheck = now;
        const hit = findVideoAtPoint(e.clientX, e.clientY);
        if (hit) {
          if (hideTimer) clearTimeout(hideTimer);
          hoveredVideo = hit;
          positionHoverBar(hit);
        } else if (hoveredVideo) {
          scheduleHide();
        }
      },
      { passive: true, capture: true }
    );

    window.addEventListener(
      'scroll',
      () => {
        if (hoveredVideo && hoverBar && hoverBar.style.display !== 'none') {
          positionHoverBar(hoveredVideo);
        }
      },
      { passive: true, capture: true }
    );
  }
});
