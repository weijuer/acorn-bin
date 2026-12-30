import {
  buildUniqueMediaName,
  classifyMedia,
  countMediaGroups,
  DEFAULT_SETTINGS,
  enforceSinglePlaying,
  extractFilename,
  extractQueryMediaMeta,
  getBlobDuplicateKey,
  getMediaGroupKey,
  isHostIgnored,
  normalizeMediaUrl,
  sanitizeFilename
} from '../utils/media';
import { extractPosterMediaId } from '../utils/platforms';
import type { MediaItem, MediaSettings } from '../utils/types';
import type { ScannedMediaRaw } from './scanner';

const MAX_ITEMS_PER_TAB = 300;
const MAX_HISTORY_ITEMS = 50;
const REQUEST_REFERER_MAX = 1000;

export default defineBackground(() => {
  const pendingDownloads = new Map<number, { url: string; filename: string; ext: string; referer: string }>();
  let dnrRuleIdCounter = 1000;

  let settings: MediaSettings = { ...DEFAULT_SETTINGS };
  let mediaByTab: Record<number, MediaItem[]> = {};
  let mediaHistory: MediaItem[] = [];
  const focusUrlByTab: Record<number, string> = {};
  const requestReferers = new Map<string, string>();
  let currentActiveTabId: number | null = null;
  let stateLoaded = false;

  async function setRefererRule(targetUrl: string, referer: string) {
    if (!referer || !targetUrl || !targetUrl.startsWith('http')) return;
    try {
      const u = new URL(targetUrl);
      const refUrl = new URL(referer);
      const ruleId = dnrRuleIdCounter++;
      if (dnrRuleIdCounter > 9000) dnrRuleIdCounter = 1000;

      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [ruleId],
        addRules: [
          {
            id: ruleId,
            priority: 1,
            action: {
              type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
              requestHeaders: [
                {
                  header: 'Referer',
                  operation: chrome.declarativeNetRequest.HeaderOperation.SET,
                  value: referer
                },
                {
                  header: 'Origin',
                  operation: chrome.declarativeNetRequest.HeaderOperation.SET,
                  value: refUrl.origin
                }
              ]
            },
            condition: {
              urlFilter: `||${u.hostname}`,
              resourceTypes: [
                chrome.declarativeNetRequest.ResourceType.XMLHTTPREQUEST,
                chrome.declarativeNetRequest.ResourceType.OTHER,
                chrome.declarativeNetRequest.ResourceType.MEDIA,
                chrome.declarativeNetRequest.ResourceType.MAIN_FRAME,
                chrome.declarativeNetRequest.ResourceType.SUB_FRAME
              ]
            }
          }
        ]
      });
    } catch (err) {
      console.warn('setRefererRule failed:', err);
    }
  }

  function showSystemNotification(title: string, message: string) {
    if (settings.notifyEnabled === false) return;
    try {
      chrome.notifications?.create({
        type: 'basic',
        iconUrl: chrome.runtime.getURL('icon/128.png'),
        title,
        message
      });
    } catch {
      // ignore if notifications unavailable
    }
  }

  chrome.downloads.onChanged.addListener((delta) => {
    const info = pendingDownloads.get(delta.id);
    if (!info) return;
    if (delta.state?.current === 'complete') {
      pendingDownloads.delete(delta.id);
      showSystemNotification('AcornBin', `${safeI18n('downloadCompleteTitle', '下载完成')}: ${info.filename}`);
    } else if (delta.state?.current === 'interrupted') {
      pendingDownloads.delete(delta.id);
      chrome.runtime
        .sendMessage({
          type: 'DOWNLOAD_INTERRUPTED',
          ...info,
          error: delta.error?.current || 'INTERRUPTED'
        })
        .catch(() => {});
    }
  });

  async function refreshActiveTabId() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (tab?.id !== undefined && tab.id >= 0) {
        currentActiveTabId = tab.id;
      }
    } catch {
      // ignore
    }
  }

  async function ensureStateLoaded() {
    if (stateLoaded) return;
    try {
      const [localRes, sessionRes] = await Promise.all([
        chrome.storage.local.get(['settings', 'mediaHistory']),
        chrome.storage.session.get('mediaByTab')
      ]);
      if (localRes.settings) {
        settings = { ...DEFAULT_SETTINGS, ...(localRes.settings as Partial<MediaSettings>) };
      }
      if (Array.isArray(localRes.mediaHistory)) {
        mediaHistory = localRes.mediaHistory as MediaItem[];
      }
      if (sessionRes.mediaByTab && typeof sessionRes.mediaByTab === 'object') {
        mediaByTab = sessionRes.mediaByTab as Record<number, MediaItem[]>;
        for (const [tidStr, list] of Object.entries(mediaByTab)) {
          if (!Array.isArray(list)) continue;
          enforceSinglePlaying(list);
          // Deduplicate any previously persisted duplicate blob items with identical poster+res+duration
          const seenBlobKeys = new Set<string>();
          mediaByTab[Number(tidStr)] = list.filter((it) => {
            const bk = getBlobDuplicateKey(it);
            if (!bk) return true;
            if (seenBlobKeys.has(bk)) return false;
            seenBlobKeys.add(bk);
            return true;
          });
        }
      }
      await refreshActiveTabId();
    } catch (err) {
      console.warn('Failed to load state:', err);
    }
    stateLoaded = true;
  }

  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  function schedulePersist() {
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      chrome.storage.session.set({ mediaByTab }).catch(() => {});
    }, 250);
  }

  function getHeader(headers: chrome.webRequest.HttpHeader[] | undefined, name: string): string {
    if (!headers) return '';
    const target = name.toLowerCase();
    for (const h of headers) {
      if (h.name && h.name.toLowerCase() === target) {
        return h.value || '';
      }
    }
    return '';
  }

  function updateBadge(tabId: number) {
    if (tabId < 0) return;
    if (!settings.showBadge) {
      chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
      return;
    }
    const list = mediaByTab[tabId] || [];
    const visibleCount = countMediaGroups(list, Boolean(settings.hideSegments)).all;
    const text = visibleCount > 0 ? (visibleCount > 99 ? '99+' : String(visibleCount)) : '';
    chrome.action.setBadgeText({ tabId, text }).catch(() => {});
    if (text) {
      chrome.action.setBadgeBackgroundColor({ tabId, color: '#2563eb' }).catch(() => {});
    }
  }

  function notifySidePanel(tabId: number, extra: Record<string, unknown> = {}) {
    chrome.runtime.sendMessage({ type: 'MEDIA_UPDATED', tabId, ...extra }).catch(() => {});
  }

  function addMediaItem(tabId: number, item: MediaItem): boolean {
    if (tabId < 0) return false;
    if (!mediaByTab[tabId]) mediaByTab[tabId] = [];
    const list = mediaByTab[tabId];

    const newBlobKey = getBlobDuplicateKey(item);
    const existingIdx = list.findIndex(
      (x) => x.url === item.url || (Boolean(newBlobKey) && getBlobDuplicateKey(x) === newBlobKey)
    );
    if (existingIdx !== -1) {
      const existing = list[existingIdx];
      let changed = false;
      if (existing.category === 'segment' && item.category !== 'segment') {
        existing.category = item.category;
        existing.ext = item.ext;
        if (item.filename) existing.filename = item.filename;
        changed = true;
        updateBadge(tabId);
      }
      if (item.size && (!existing.size || item.size > existing.size)) {
        existing.size = item.size;
        changed = true;
      }
      if (item.duration && !existing.duration) {
        existing.duration = item.duration;
        changed = true;
      }
      if (item.resolution && !existing.resolution) {
        existing.resolution = item.resolution;
        changed = true;
      }
      if (item.poster && !existing.poster) {
        existing.poster = item.poster;
        changed = true;
      }
      if (
        typeof item.domOrder === 'number' &&
        (typeof existing.domOrder !== 'number' || item.domOrder < existing.domOrder)
      ) {
        existing.domOrder = item.domOrder;
        changed = true;
      }
      if (item.isPlaying) {
        if (enforceSinglePlaying(list, item.url)) {
          changed = true;
        }
      }
      if (item.source === 'contextMenu') {
        focusUrlByTab[tabId] = item.url;
        existing.source = 'contextMenu';
        existing.isContextTarget = true;
        changed = true;
      }
      if (item.source === 'scan' && existing.source !== 'scan') {
        existing.alsoScanned = true;
      }
      if (changed) {
        schedulePersist();
        notifySidePanel(tabId, item.source === 'contextMenu' ? { focusUrl: item.url } : {});
      }
      return false;
    }

    if (item.source === 'contextMenu') {
      focusUrlByTab[tabId] = item.url;
    }
    if (item.isPlaying) {
      enforceSinglePlaying(list, '');
    }
    list.unshift(item);
    if (list.length > MAX_ITEMS_PER_TAB) {
      list.length = MAX_ITEMS_PER_TAB;
    }
    if (!item.isBlob && item.category !== 'segment') {
      const hIdx = mediaHistory.findIndex((h) => h.url === item.url);
      if (hIdx !== -1) mediaHistory.splice(hIdx, 1);
      mediaHistory.unshift({ ...item });
      if (mediaHistory.length > MAX_HISTORY_ITEMS) {
        mediaHistory.length = MAX_HISTORY_ITEMS;
      }
      chrome.storage.local.set({ mediaHistory }).catch(() => {});
    }
    schedulePersist();
    updateBadge(tabId);
    notifySidePanel(tabId, item.source === 'contextMenu' ? { focusUrl: item.url } : {});
    return true;
  }

  chrome.tabs.onActivated.addListener((activeInfo) => {
    currentActiveTabId = activeInfo.tabId;
  });

  chrome.windows.onFocusChanged.addListener(() => {
    refreshActiveTabId();
  });

  function safeI18n(key: string, fallback: string): string {
    try {
      return chrome?.i18n?.getMessage?.(key) || fallback;
    } catch {
      return fallback;
    }
  }

  function setupContextMenus() {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: 'scan-page-media',
        title: safeI18n('ctxScanPlaying', '嗅探当前活跃播放音视频'),
        contexts: ['page', 'frame', 'selection', 'video', 'audio']
      });
      chrome.contextMenus.create({
        id: 'sniff-media-element',
        title: safeI18n('ctxAddMedia', '添加此音视频到嗅探列表'),
        contexts: ['video', 'audio']
      });
      chrome.contextMenus.create({
        id: 'sniff-link-media',
        title: safeI18n('ctxAddLink', '作为音视频链接嗅探'),
        contexts: ['link']
      });
    });
  }

  chrome.runtime.onInstalled.addListener(() => {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
    setupContextMenus();
  });

  chrome.runtime.onStartup.addListener(() => {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
    setupContextMenus();
    refreshActiveTabId();
  });

  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (!tab?.id) return;
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});

    (async () => {
      await ensureStateLoaded();
      currentActiveTabId = tab.id!;
      if (info.menuItemId === 'scan-page-media') {
        await scanTabMedia(tab.id!);
      } else if (info.menuItemId === 'sniff-media-element' && info.srcUrl) {
        const isBlob = info.srcUrl.startsWith('blob:');
        const isAudio = info.mediaType === 'audio';
        const classified = classifyMedia(info.srcUrl, '', '', settings);
        const ext = classified.ext || (isAudio ? 'mp3' : 'mp4');
        const uniqueName = buildUniqueMediaName(tab.title || '', ext);
        addMediaItem(tab.id!, {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          url: info.srcUrl,
          filename: isBlob ? uniqueName : classified.filename || uniqueName,
          ext,
          category: classified.category || (isAudio ? 'audio' : 'video'),
          mime: '',
          size: 0,
          isBlob,
          isPlaying: false,
          referer: info.pageUrl || tab.url || '',
          tabId: tab.id,
          tabTitle: tab.title || '',
          source: 'contextMenu',
          timestamp: Date.now()
        });
      } else if (info.menuItemId === 'sniff-link-media' && info.linkUrl) {
        const isBlob = info.linkUrl.startsWith('blob:');
        const classified = classifyMedia(info.linkUrl, '', '', settings);
        addMediaItem(tab.id!, {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          url: info.linkUrl,
          filename: classified.filename || extractFilename(info.linkUrl, '', 'mp4'),
          ext: classified.ext || 'mp4',
          category: classified.category || 'video',
          mime: '',
          size: 0,
          isBlob,
          referer: info.pageUrl || tab.url || '',
          tabId: tab.id,
          tabTitle: tab.title || '',
          source: 'contextMenu',
          timestamp: Date.now()
        });
      }
    })();
  });

  chrome.webRequest.onBeforeSendHeaders.addListener(
    (details) => {
      if (details.tabId < 0) return;
      const ref = getHeader(details.requestHeaders, 'referer');
      if (ref) {
        if (requestReferers.size > REQUEST_REFERER_MAX) {
          const firstKey = requestReferers.keys().next().value;
          if (firstKey !== undefined) requestReferers.delete(firstKey);
        }
        requestReferers.set(details.requestId, ref);
      }
      return undefined;
    },
    { urls: ['<all_urls>'] },
    ['requestHeaders']
  );

  chrome.webRequest.onHeadersReceived.addListener(
    (details) => {
      if (details.tabId < 0) return undefined;
      if (details.statusCode < 200 || details.statusCode >= 400) return undefined;

      ensureStateLoaded().then(async () => {
        if (!settings.enabled) return;

        if (settings.onlyActiveTab) {
          if (currentActiveTabId === null) await refreshActiveTabId();
          if (details.tabId !== currentActiveTabId) return;
        }

        const contentType = getHeader(details.responseHeaders, 'content-type');
        const contentDisposition = getHeader(details.responseHeaders, 'content-disposition');
        const contentLengthStr = getHeader(details.responseHeaders, 'content-length');
        const normalizedUrl = normalizeMediaUrl(details.url);
        if (details.method === 'POST' && normalizedUrl.includes('/videoplayback')) {
          return;
        }
        const qMeta = extractQueryMediaMeta(normalizedUrl);
        const headerSize = contentLengthStr ? parseInt(contentLengthStr, 10) || 0 : 0;
        const size = qMeta.clen > 0 ? qMeta.clen : headerSize;

        if (settings.minSize > 0 && size > 0 && size < settings.minSize) {
          return;
        }

        const classified = classifyMedia(normalizedUrl, contentType, contentDisposition, settings);
        if (!classified.isMedia || !classified.category || !classified.ext || !classified.filename) return;

        const isRangeRequest = normalizedUrl !== details.url;
        if (!isRangeRequest && (classified.ext === 'mp4' || classified.ext === 'm4s') && size > 0 && size < 4096) {
          classified.category = 'segment';
        } else if (classified.ext === 'm4s' && (size >= 2 * 1024 * 1024 || /bilivideo\.com/i.test(normalizedUrl))) {
          classified.category = /-(30216|30232|30280|30250|30251)\.m4s|audio/i.test(normalizedUrl)
            ? 'audio'
            : 'video';
        }

        const referer = requestReferers.get(details.requestId) || details.initiator || '';
        if (isHostIgnored(referer, settings.ignoredHosts) || isHostIgnored(normalizedUrl, settings.ignoredHosts)) {
          return;
        }
        requestReferers.delete(details.requestId);

        addMediaItem(details.tabId, {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          url: normalizedUrl,
          filename: classified.filename,
          ext: classified.ext,
          category: classified.category,
          mime: contentType.split(';')[0].trim() || qMeta.mime,
          size,
          referer,
          tabId: details.tabId,
          source: 'network',
          timestamp: Date.now()
        });
      });
      return undefined;
    },
    { urls: ['<all_urls>'] },
    ['responseHeaders']
  );

  chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
    if (changeInfo.status !== 'loading') return;
    await ensureStateLoaded();
    if (mediaByTab[tabId] || focusUrlByTab[tabId]) {
      delete mediaByTab[tabId];
      delete focusUrlByTab[tabId];
      updateBadge(tabId);
      schedulePersist();
    }
    notifySidePanel(tabId, { cleared: true });
  });

  chrome.tabs.onRemoved.addListener(async (tabId) => {
    await ensureStateLoaded();
    if (mediaByTab[tabId]) {
      delete mediaByTab[tabId];
      delete focusUrlByTab[tabId];
      schedulePersist();
    }
  });

  async function scanTabMedia(tabId: number) {
    await ensureStateLoaded();
    let tabInfo: chrome.tabs.Tab;
    try {
      tabInfo = await chrome.tabs.get(tabId);
    } catch {
      return { items: mediaByTab[tabId] || [], addedCount: 0, error: '无法访问当前标签页' };
    }

    if (
      !tabInfo.url ||
      tabInfo.url.startsWith('chrome://') ||
      tabInfo.url.startsWith('edge://') ||
      tabInfo.url.startsWith('about:')
    ) {
      return { items: mediaByTab[tabId] || [], addedCount: 0, error: '浏览器内置页面不支持主动扫描' };
    }

    try {
      await chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        files: ['scanner.js']
      });
      const results = await chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        func: () => (window as unknown as { __mediaSnifferScanResult?: ScannedMediaRaw[] }).__mediaSnifferScanResult || []
      });

      let addedCount = 0;
      const foundRaw: ScannedMediaRaw[] = [];
      for (const frameRes of results || []) {
        if (Array.isArray(frameRes.result)) {
          foundRaw.push(...frameRes.result);
        }
      }

      const hasPlaying = foundRaw.some((r) => r.isPlaying);
      const filteredRaw =
        settings.onlyActivePlayback && hasPlaying
          ? foundRaw.filter((r) => r.isPlaying || r.fromResourceTiming)
          : foundRaw;

      // Pick at most ONE active playing URL from the scan (prefer video with largest area over audio)
      let activePlayingUrl = '';
      let bestPlayScore = -1;
      for (const raw of filteredRaw) {
        if (!raw.isPlaying || !raw.url) continue;
        const norm = normalizeMediaUrl(raw.url);
        const resMatch = (raw.resolution || '').match(/^(\d+)x(\d+)$/i);
        const area = resMatch ? parseInt(resMatch[1], 10) * parseInt(resMatch[2], 10) : 0;
        const score = (raw.kind === 'video' ? 1_000_000_000 : 0) + area;
        if (score >= bestPlayScore) {
          bestPlayScore = score;
          activePlayingUrl = norm;
        }
      }

      for (const raw of filteredRaw) {
        if (!raw.url) continue;
        const normalizedUrl = normalizeMediaUrl(raw.url);
        const classified = classifyMedia(normalizedUrl, raw.mime || '', '', settings);
        const isBlob = normalizedUrl.startsWith('blob:');
        if (!classified.isMedia && !isBlob && !raw.forceInclude) continue;

        const ext = classified.ext || (raw.kind === 'audio' ? 'mp3' : raw.kind === 'subtitle' ? 'vtt' : 'mp4');
        const category = isBlob
          ? raw.kind === 'audio'
            ? 'audio'
            : 'video'
          : classified.category || (raw.kind === 'audio' ? 'audio' : raw.kind === 'subtitle' ? 'subtitle' : 'video');

        const added = addMediaItem(tabId, {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          url: normalizedUrl,
          filename:
            raw.filename && !/^(嵌入式视频|embedded video)/i.test(raw.filename)
              ? raw.filename
              : isBlob
                ? buildUniqueMediaName(tabInfo.title || '', ext)
                : classified.filename || extractFilename(normalizedUrl, '', ext),
          ext,
          category,
          mime: raw.mime || '',
          size: raw.size || 0,
          duration: raw.duration || 0,
          resolution: raw.resolution || '',
          poster: raw.poster || '',
          domOrder: typeof raw.domOrder === 'number' ? raw.domOrder : undefined,
          isBlob,
          isPlaying: Boolean(activePlayingUrl && normalizedUrl === activePlayingUrl),
          referer: tabInfo.url || '',
          tabId,
          tabTitle: tabInfo.title || '',
          source: 'scan',
          timestamp: Date.now()
        });
        if (added) addedCount++;
      }

      if (mediaByTab[tabId]) {
        // Backfill poster (and domOrder/duration) from scanned <video> blob elements onto matching real streams
        let backfilled = false;
        for (const raw of filteredRaw) {
          const posterStr = raw.poster || '';
          if (!posterStr) continue;
          const posterMediaId = extractPosterMediaId(posterStr);
          if (!posterMediaId) continue;
          for (const t of mediaByTab[tabId]) {
            if (!t.url.includes(posterMediaId)) continue;
            if (!t.poster) {
              t.poster = posterStr;
              backfilled = true;
            }
            if (typeof raw.duration === 'number' && raw.duration > 0 && !t.duration) {
              t.duration = raw.duration;
              backfilled = true;
            }
            if (typeof raw.domOrder === 'number' && typeof t.domOrder !== 'number') {
              t.domOrder = raw.domOrder;
              backfilled = true;
            }
          }
        }
        if (enforceSinglePlaying(mediaByTab[tabId], activePlayingUrl) || backfilled) {
          schedulePersist();
          notifySidePanel(tabId);
        }
      }

      return {
        items: mediaByTab[tabId] || [],
        addedCount,
        hasPlaying,
        totalScanned: filteredRaw.length
      };
    } catch (err) {
      return {
        items: mediaByTab[tabId] || [],
        addedCount: 0,
        error: err instanceof Error ? err.message : '扫描页面失败'
      };
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (
      (msg?.type === 'FOCUS_FROM_PAGE' ||
        msg?.type === 'PIN_FROM_PAGE' ||
        msg?.type === 'IDENTIFY_SINGLE_MEDIA') &&
      sender?.tab?.windowId !== undefined
    ) {
      chrome.sidePanel.open({ windowId: sender.tab.windowId }).catch(() => {});
    }
    (async () => {
      await ensureStateLoaded();

      switch (msg.type) {
        case 'GET_MEDIA': {
          const tid = Number(msg.tabId ?? currentActiveTabId);
          const focusUrl = focusUrlByTab[tid] || '';
          if (focusUrl) delete focusUrlByTab[tid];
          sendResponse({
            items: mediaByTab[tid] || [],
            focusUrl
          });
          break;
        }

        case 'SCAN_ACTIVE_TAB': {
          const tid = Number(msg.tabId ?? currentActiveTabId);
          currentActiveTabId = tid;
          const res = await scanTabMedia(tid);
          sendResponse(res);
          break;
        }

        case 'SCAN_TAB_IMAGES': {
          const tid = Number(msg.tabId ?? currentActiveTabId);
          let tabInfo: chrome.tabs.Tab;
          try {
            tabInfo = await chrome.tabs.get(tid);
          } catch {
            sendResponse({ ok: false, images: [], error: '无法访问当前标签页' });
            break;
          }
          if (
            !tabInfo.url ||
            tabInfo.url.startsWith('chrome://') ||
            tabInfo.url.startsWith('edge://') ||
            tabInfo.url.startsWith('about:')
          ) {
            sendResponse({ ok: false, images: [], error: '浏览器内置页面不支持扫描图片' });
            break;
          }
          try {
            const results = await chrome.scripting.executeScript({
              target: { tabId: tid, allFrames: false },
              func: () => {
                interface ScannedImage {
                  url: string;
                  width: number;
                  height: number;
                  alt: string;
                  ext: string;
                }
                const out: ScannedImage[] = [];
                const seen = new Set<string>();

                const resolveAbs = (raw: string): string => {
                  if (!raw) return '';
                  try {
                    return new URL(raw, location.href).href;
                  } catch {
                    return '';
                  }
                };

                const guessExt = (url: string): string => {
                  const m = url.split(/[?#]/)[0].match(/\.(jpg|jpeg|png|webp|avif|gif|bmp)$/i);
                  if (m) return m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
                  return 'jpg';
                };

                const pickBestSrcset = (srcset: string): string => {
                  if (!srcset) return '';
                  let bestUrl = '';
                  let bestScore = -1;
                  for (const part of srcset.split(',')) {
                    const seg = part.trim().split(/\s+/);
                    const u = seg[0];
                    if (!u) continue;
                    const desc = seg[1] || '';
                    let score = 0;
                    if (desc.endsWith('w')) score = parseInt(desc, 10) || 0;
                    else if (desc.endsWith('x')) score = (parseFloat(desc) || 1) * 1000;
                    if (score >= bestScore) {
                      bestScore = score;
                      bestUrl = u;
                    }
                  }
                  return bestUrl;
                };

                const add = (rawUrl: string, width: number, height: number, alt = '') => {
                  const abs = resolveAbs(rawUrl);
                  if (!abs || (!abs.startsWith('http://') && !abs.startsWith('https://'))) return;
                  if (seen.has(abs)) return;
                  seen.add(abs);
                  out.push({
                    url: abs,
                    width: Math.max(0, Math.round(width || 0)),
                    height: Math.max(0, Math.round(height || 0)),
                    alt: (alt || '').trim().slice(0, 60),
                    ext: guessExt(abs)
                  });
                };

                document.querySelectorAll('img').forEach((img) => {
                  const bestSrcset = pickBestSrcset(img.getAttribute('srcset') || '');
                  const src = bestSrcset || img.currentSrc || img.src || '';
                  const w = img.naturalWidth || img.width || 0;
                  const h = img.naturalHeight || img.height || 0;
                  add(src, w, h, img.alt || '');
                });

                document.querySelectorAll('picture source[srcset]').forEach((srcEl) => {
                  const best = pickBestSrcset(srcEl.getAttribute('srcset') || '');
                  if (best) add(best, 0, 0, '');
                });

                document
                  .querySelectorAll('meta[property="og:image"], meta[property="og:image:url"], meta[name="twitter:image"]')
                  .forEach((meta) => {
                    const content = meta.getAttribute('content') || '';
                    if (content) add(content, 0, 0, 'OG Image');
                  });

                const els = document.querySelectorAll('div, section, article, figure, a, span');
                let bgChecked = 0;
                for (const el of els) {
                  if (++bgChecked > 400) break;
                  const bg = getComputedStyle(el).backgroundImage;
                  if (!bg || bg === 'none' || !bg.includes('url(')) continue;
                  const m = bg.match(/url\((["']?)(.*?)\1\)/);
                  if (m && m[2] && !m[2].startsWith('data:')) {
                    const r = el.getBoundingClientRect();
                    add(m[2], r.width, r.height, '');
                  }
                }

                return out;
              }
            });
            const images = Array.isArray(results?.[0]?.result) ? results[0].result : [];
            sendResponse({ ok: true, images, referer: tabInfo.url || '' });
          } catch (err) {
            sendResponse({ ok: false, images: [], error: err instanceof Error ? err.message : '扫描图片失败' });
          }
          break;
        }

        case 'CLEAR_MEDIA': {
          const tid = Number(msg.tabId ?? currentActiveTabId);
          delete mediaByTab[tid];
          delete focusUrlByTab[tid];
          updateBadge(tid);
          schedulePersist();
          notifySidePanel(tid);
          sendResponse({ ok: true });
          break;
        }

        case 'DELETE_MEDIA': {
          const ids = new Set<string>(msg.ids || []);
          const tid = Number(msg.tabId ?? currentActiveTabId);
          if (mediaByTab[tid]) {
            mediaByTab[tid] = mediaByTab[tid].filter((i) => !ids.has(i.id));
            updateBadge(tid);
          }
          schedulePersist();
          notifySidePanel(tid);
          sendResponse({ ok: true });
          break;
        }

        case 'GET_HISTORY': {
          sendResponse({ history: mediaHistory });
          break;
        }

        case 'CLEAR_HISTORY': {
          mediaHistory = [];
          await chrome.storage.local.set({ mediaHistory });
          sendResponse({ ok: true });
          break;
        }

        case 'RENAME_MEDIA': {
          const tid = Number(msg.tabId ?? currentActiveTabId);
          const list = mediaByTab[tid] || [];
          const target = list.find((i) => i.id === msg.id);
          if (target && msg.filename) {
            target.filename = msg.filename;
            schedulePersist();
          }
          sendResponse({ ok: Boolean(target) });
          break;
        }

        case 'GET_SETTINGS': {
          sendResponse({ settings });
          break;
        }

        case 'UPDATE_SETTINGS': {
          settings = { ...settings, ...(msg.settings || {}) };
          await chrome.storage.local.set({ settings });
          for (const tid of Object.keys(mediaByTab)) {
            updateBadge(Number(tid));
          }
          sendResponse({ settings });
          break;
        }

        case 'DOWNLOAD_BLOB_OR_MSE': {
          const tid = Number(msg.tabId ?? currentActiveTabId);
          const safeName = sanitizeFilename(msg.filename, msg.ext || 'mp4');
          try {
            const probeResults = await chrome.scripting.executeScript({
              target: { tabId: tid, allFrames: true },
              world: 'MAIN',
              args: [msg.url, safeName],
              func: async (blobUrl: string, outName: string) => {
                try {
                  const res = await fetch(blobUrl);
                  if (res.ok) {
                    const b = await res.blob();
                    const u = URL.createObjectURL(b);
                    const a = document.createElement('a');
                    a.href = u;
                    a.download = outName;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    setTimeout(() => URL.revokeObjectURL(u), 30000);
                    return { mode: 'blob', bytes: b.size };
                  }
                } catch {
                  // Expected for MediaSource blob: URLs
                }
                const win = window as unknown as {
                  __mediaSnifferMSE?: { getStats: (u: string) => { totalBytes: number; exactMatch: boolean } };
                };
                const stats = win.__mediaSnifferMSE?.getStats(blobUrl);
                return {
                  mode: 'mse-probe',
                  totalBytes: stats?.totalBytes || 0,
                  exactMatch: Boolean(stats?.exactMatch)
                };
              }
            });

            const blobHit = (probeResults || []).find((r) => r.result?.mode === 'blob');
            if (blobHit) {
              sendResponse({ ok: true, mode: 'blob', bytes: blobHit.result?.bytes });
              break;
            }

            let bestFrame: (typeof probeResults)[number] | null = null;
            for (const r of probeResults || []) {
              if (r.result?.mode === 'mse-probe' && (r.result.totalBytes ?? 0) > 0) {
                if (!bestFrame) {
                  bestFrame = r;
                } else if (r.result.exactMatch && !bestFrame.result?.exactMatch) {
                  bestFrame = r;
                } else if (
                  r.result.exactMatch === bestFrame.result?.exactMatch &&
                  (r.result.totalBytes ?? 0) > (bestFrame.result?.totalBytes ?? 0)
                ) {
                  bestFrame = r;
                }
              }
            }

            if (!bestFrame) {
              sendResponse({
                ok: false,
                error: '未捕获到该视频的 MSE 缓冲数据。请刷新页面并播放该视频后再试，或直接下载嗅探到的 M3U8/M4S 流。'
              });
              break;
            }

            await chrome.scripting.executeScript({
              target: { tabId: tid, frameIds: [bestFrame.frameId] },
              world: 'MAIN',
              files: ['mse-export.js']
            });

            const exportRes = await chrome.scripting.executeScript({
              target: { tabId: tid, frameIds: [bestFrame.frameId] },
              world: 'MAIN',
              args: [safeName, msg.url],
              func: async (outName: string, targetBlobUrl: string) => {
                try {
                  const win = window as unknown as {
                    __mediaSnifferExportMerged: (o: string, t: string) => Promise<unknown>;
                  };
                  return await win.__mediaSnifferExportMerged(outName, targetBlobUrl);
                } catch (e) {
                  return { ok: false, error: e instanceof Error ? e.message : '合成失败' };
                }
              }
            });

            const finalRes = exportRes?.[0]?.result as { ok?: boolean; error?: string } | undefined;
            if (finalRes?.ok) {
              sendResponse(finalRes);
            } else {
              sendResponse({ ok: false, error: finalRes?.error || 'MSE 合成导出失败' });
            }
          } catch (err) {
            sendResponse({ ok: false, error: err instanceof Error ? err.message : '页面脚本执行失败' });
          }
          break;
        }

        case 'UPDATE_MEDIA_META': {
          const tid = sender?.tab?.id ?? (typeof msg.tabId === 'number' ? msg.tabId : undefined);
          if (!tid || !msg.url) {
            sendResponse({ ok: false });
            break;
          }
          const list = mediaByTab[tid];
          if (!list || list.length === 0) {
            sendResponse({ ok: false });
            break;
          }
          const normalized = normalizeMediaUrl(String(msg.url));
          const posterStr = String(msg.poster || '');
          const posterMediaId = extractPosterMediaId(posterStr);
          const targets = list.filter(
            (x) =>
              x.url === normalized ||
              x.url === msg.url ||
              (posterMediaId && x.url.includes(posterMediaId))
          );
          if (targets.length === 0) {
            sendResponse({ ok: false });
            break;
          }
          const target = targets[0];
          let changed = false;
          for (const t of targets) {
            if (posterStr && !t.poster) {
              t.poster = posterStr;
              changed = true;
            }
            if (msg.resolution && !t.resolution) {
              t.resolution = String(msg.resolution);
              changed = true;
            }
            if (typeof msg.duration === 'number' && msg.duration > 0 && !t.duration) {
              t.duration = msg.duration;
              changed = true;
            }
            if (typeof msg.size === 'number' && msg.size > 0 && (!t.size || msg.size > t.size)) {
              t.size = msg.size;
              changed = true;
            }
            if (
              typeof msg.title === 'string' &&
              msg.title.trim() &&
              !t.tabTitle &&
              /^(?:\(\d+\)_|media_|video_|audio_)/i.test(t.filename || '')
            ) {
              t.filename = sanitizeFilename(`${msg.title.trim()}.${t.ext || 'mp4'}`, t.ext || 'mp4');
              t.tabTitle = msg.title.trim();
              changed = true;
            }
            if (typeof msg.domOrder === 'number' && (typeof t.domOrder !== 'number' || msg.domOrder < t.domOrder)) {
              t.domOrder = msg.domOrder;
              changed = true;
            }
          }
          if (changed) {
            // If attaching metadata revealed this blob matches an existing card, merge & remove duplicate
            const targetBlobKey = getBlobDuplicateKey(target);
            if (targetBlobKey) {
              const dupIdx = list.findIndex(
                (x) => x.id !== target.id && getBlobDuplicateKey(x) === targetBlobKey
              );
              if (dupIdx !== -1) {
                const dup = list[dupIdx];
                if (typeof dup.domOrder === 'number' && (typeof target.domOrder !== 'number' || dup.domOrder < target.domOrder)) {
                  target.domOrder = dup.domOrder;
                }
                if (dup.isPlaying && !target.isPlaying) target.isPlaying = true;
                list.splice(dupIdx, 1);
                updateBadge(tid);
              }
            }
            schedulePersist();
            notifySidePanel(tid);
          }
          sendResponse({ ok: true, changed });
          break;
        }

        case 'IDENTIFY_SINGLE_MEDIA': {
          const tid = sender?.tab?.id;
          if (!tid || !msg.url) {
            sendResponse({ ok: false });
            break;
          }
          const normalizedUrl = normalizeMediaUrl(String(msg.url));
          const posterStr = String(msg.poster || '');
          const posterMediaId = extractPosterMediaId(posterStr);
          const isBlob = normalizedUrl.startsWith('blob:');
          const classified = classifyMedia(normalizedUrl, '', '', settings);
          const ext = classified.ext || 'mp4';
          addMediaItem(tid, {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            url: normalizedUrl,
            filename: isBlob
              ? buildUniqueMediaName(String(msg.title || sender?.tab?.title || ''), ext)
              : classified.filename || extractFilename(normalizedUrl, '', ext),
            ext,
            category: classified.category || 'video',
            mime: isBlob ? 'video/mp4' : '',
            size: 0,
            duration: typeof msg.duration === 'number' ? msg.duration : 0,
            resolution: String(msg.resolution || ''),
            poster: posterStr,
            domOrder: typeof msg.domOrder === 'number' ? msg.domOrder : undefined,
            isBlob,
            isPlaying: Boolean(msg.isPlaying),
            referer: String(msg.referer || sender?.tab?.url || ''),
            tabId: tid,
            tabTitle: String(msg.title || sender?.tab?.title || ''),
            source: 'scan',
            timestamp: Date.now()
          });
          // Backfill poster onto any matching real stream so it gets highlighted instead of a hidden blob duplicate
          const list = mediaByTab[tid] || [];
          const realMatch = list.find(
            (x) =>
              !x.isBlob &&
              ((posterMediaId && x.url.includes(posterMediaId)) ||
                (posterStr && x.poster === posterStr))
          );
          if (realMatch) {
            if (posterStr && !realMatch.poster) realMatch.poster = posterStr;
            schedulePersist();
          }
          const focusTarget = realMatch ? realMatch.url : normalizedUrl;
          focusUrlByTab[tid] = focusTarget;
          notifySidePanel(tid, { focusUrl: focusTarget, fromPage: true });
          sendResponse({ ok: true });
          break;
        }

        case 'PIN_FROM_PAGE':
        case 'FOCUS_FROM_PAGE': {
          const tid = sender?.tab?.id;
          if (!tid) {
            sendResponse({ ok: false });
            break;
          }
          const list = mediaByTab[tid] || [];
          const targetUrl = String(msg.url || '');
          const targetPoster = String(msg.poster || '');
          const targetDuration = typeof msg.duration === 'number' ? msg.duration : 0;
          const videoIndex = typeof msg.videoIndex === 'number' ? msg.videoIndex : -1;
          const posterMediaId = extractPosterMediaId(targetPoster);

          const realItems = list.filter((x) => !x.isBlob && (x.category === 'video' || x.category === 'stream'));

          // Match strictly by exact correlation signals (never guess by unrelated array index after SPA navigation)
          let matched =
            (posterMediaId ? realItems.find((x) => x.url.includes(posterMediaId)) : undefined) ||
            (targetPoster ? realItems.find((x) => x.poster === targetPoster) : undefined) ||
            (targetUrl ? realItems.find((x) => x.url === targetUrl) : undefined) ||
            (videoIndex >= 0 ? realItems.find((x) => typeof x.domOrder === 'number' && x.domOrder === videoIndex) : undefined) ||
            (targetDuration > 0
              ? realItems.find((x) => typeof x.duration === 'number' && x.duration > 0 && Math.abs(x.duration - targetDuration) <= 1.0)
              : undefined);

          // Fall back to exact match on all items (including visible blob items)
          if (!matched) {
            matched =
              (targetUrl ? list.find((x) => x.url === targetUrl) : undefined) ||
              (targetPoster ? list.find((x) => x.poster === targetPoster) : undefined) ||
              (posterMediaId ? list.find((x) => x.url.includes(posterMediaId)) : undefined) ||
              (videoIndex >= 0 ? list.find((x) => typeof x.domOrder === 'number' && x.domOrder === videoIndex) : undefined);
          }

          if (!matched) {
            sendResponse({ ok: false });
            break;
          }

          if (msg.type === 'PIN_FROM_PAGE') {
            const groupKey = getMediaGroupKey(matched);
            const stored = await chrome.storage.local.get('pinnedMediaKeys');
            const pinnedSet = new Set<string>(Array.isArray(stored.pinnedMediaKeys) ? stored.pinnedMediaKeys : []);
            let pinned = false;
            if (pinnedSet.has(groupKey)) {
              pinnedSet.delete(groupKey);
            } else {
              pinnedSet.add(groupKey);
              pinned = true;
            }
            const nextKeys = Array.from(pinnedSet);
            await chrome.storage.local.set({ pinnedMediaKeys: nextKeys });
            chrome.runtime
              .sendMessage({ type: 'PINNED_UPDATED', tabId: tid, pinnedKeys: nextKeys, pinned, fromPage: true })
              .catch(() => {});
            sendResponse({ ok: true, pinned, groupKey });
          } else {
            focusUrlByTab[tid] = matched.url;
            notifySidePanel(tid, { focusUrl: matched.url, fromPage: true });
            sendResponse({ ok: true, url: matched.url });
          }
          break;
        }

        case 'LOCATE_MEDIA': {
          const tid = Number(msg.tabId ?? currentActiveTabId);
          try {
            const results = await chrome.scripting.executeScript({
              target: { tabId: tid, allFrames: true },
              args: [
                String(msg.url || ''),
                String(msg.poster || ''),
                String(msg.label || '#1'),
                Number(msg.fallbackIndex ?? -1),
                Number(msg.duration ?? 0)
              ],
              func: (targetUrl: string, targetPoster: string, label: string, fallbackIndex: number, targetDuration: number) => {
                const els = Array.from(document.querySelectorAll<HTMLMediaElement>('video, audio'));
                if (els.length === 0) return { ok: false };

                // Extract numeric media ID (e.g. X/Twitter amplify_video/<id> or ext_tw_video/<id>)
                const idMatch = targetUrl.match(/\/(?:amplify_video|ext_tw_video)\/(\d{6,})/);
                const mediaId = idMatch ? idMatch[1] : '';

                let matched: HTMLMediaElement | undefined;
                if (targetUrl) {
                  matched = els.find((el) => el.currentSrc === targetUrl || el.src === targetUrl);
                }
                if (!matched && targetPoster) {
                  matched = els.find((el) => (el as HTMLVideoElement).poster === targetPoster);
                }
                if (!matched && mediaId) {
                  matched = els.find((el) => {
                    const poster = (el as HTMLVideoElement).poster || '';
                    if (poster.includes(mediaId)) return true;
                    const article = el.closest('article');
                    return Boolean(article && article.innerHTML.includes(mediaId));
                  });
                }
                if (!matched && targetDuration > 0) {
                  matched = els.find(
                    (el) => Number.isFinite(el.duration) && el.duration > 0 && Math.abs(el.duration - targetDuration) <= 1.0
                  );
                }
                if (!matched && fallbackIndex >= 0 && targetDuration <= 0) {
                  const videos = els.filter((el) => el.tagName === 'VIDEO');
                  matched = videos[fallbackIndex];
                }
                if (!matched) return { ok: false };

                matched.scrollIntoView({ behavior: 'smooth', block: 'center' });

                const overlayId = '__media-sniffer-locator-overlay';
                const prev = document.getElementById(overlayId);
                if (prev) prev.remove();

                const overlay = document.createElement('div');
                overlay.id = overlayId;
                overlay.style.cssText =
                  'position:fixed;pointer-events:none;z-index:2147483647;border:3px solid #0a84ff;' +
                  'border-radius:14px;background:rgba(10,132,255,0.12);' +
                  'box-shadow:0 0 0 4px rgba(10,132,255,0.22),0 10px 30px rgba(0,0,0,0.28);' +
                  'transition:opacity 0.35s ease;';

                const badge = document.createElement('div');
                badge.textContent = label;
                badge.style.cssText =
                  'position:absolute;top:8px;left:8px;padding:4px 10px;border-radius:999px;' +
                  'background:rgba(10,132,255,0.92);color:#fff;font:600 12px/1.2 -apple-system,sans-serif;' +
                  'box-shadow:0 4px 12px rgba(0,0,0,0.25);';
                overlay.appendChild(badge);
                document.body.appendChild(overlay);

                const updatePos = () => {
                  const rect = matched!.getBoundingClientRect();
                  overlay.style.top = `${rect.top}px`;
                  overlay.style.left = `${rect.left}px`;
                  overlay.style.width = `${rect.width}px`;
                  overlay.style.height = `${rect.height}px`;
                };
                updatePos();
                const onScroll = () => updatePos();
                window.addEventListener('scroll', onScroll, true);
                window.addEventListener('resize', onScroll);

                setTimeout(() => {
                  overlay.style.opacity = '0';
                }, 2600);
                setTimeout(() => {
                  window.removeEventListener('scroll', onScroll, true);
                  window.removeEventListener('resize', onScroll);
                  overlay.remove();
                }, 3000);

                return { ok: true };
              }
            });
            const hit = (results || []).some((r) => r.result?.ok);
            sendResponse({ ok: hit });
          } catch (err) {
            sendResponse({ ok: false, error: err instanceof Error ? err.message : '' });
          }
          break;
        }

        case 'TOGGLE_PIP': {
          const tid = Number(msg.tabId ?? currentActiveTabId);
          try {
            const results = await chrome.scripting.executeScript({
              target: { tabId: tid, allFrames: true },
              func: async () => {
                if (document.pictureInPictureElement) {
                  await document.exitPictureInPicture();
                  return { ok: true, active: false };
                }
                const videos = Array.from(document.querySelectorAll('video'));
                const target =
                  videos.find((v) => !v.paused && !v.ended && v.readyState >= 2) ||
                  videos.find((v) => v.readyState >= 1);
                if (!target) return { ok: false };
                await target.requestPictureInPicture();
                return { ok: true, active: true };
              }
            });
            const hit = (results || []).map((r) => r.result).find((r) => r && r.ok);
            sendResponse(hit || { ok: false, error: '当前页面未找到可画中画的视频' });
          } catch (err) {
            sendResponse({ ok: false, error: err instanceof Error ? err.message : '开启画中画失败' });
          }
          break;
        }

        case 'ADD_DISGUISED_STREAM': {
          if (!settings.enabled) {
            sendResponse({ ok: false });
            break;
          }
          const tid = sender?.tab?.id ?? currentActiveTabId;
          if (!tid || tid < 0 || !msg.url) {
            sendResponse({ ok: false });
            break;
          }
          if (settings.onlyActiveTab && tid !== currentActiveTabId) {
            sendResponse({ ok: false });
            break;
          }
          addMediaItem(tid, {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            url: msg.url,
            filename: extractFilename(msg.url, '', 'm3u8'),
            ext: 'm3u8',
            category: 'stream',
            mime: 'application/vnd.apple.mpegurl',
            size: 0,
            referer: msg.referer || sender?.tab?.url || '',
            tabId: tid,
            source: 'network',
            timestamp: Date.now()
          });
          sendResponse({ ok: true });
          break;
        }

        case 'ADD_MSE_BLOB': {
          const tid = sender?.tab?.id;
          if (!tid || !settings.enabled || !msg.url) {
            sendResponse({ ok: false });
            break;
          }
          if (isHostIgnored(String(msg.referer || sender?.tab?.url || ''), settings.ignoredHosts)) {
            sendResponse({ ok: false });
            break;
          }
          if (settings.onlyActiveTab) {
            if (currentActiveTabId === null) await refreshActiveTabId();
            if (tid !== currentActiveTabId) {
              sendResponse({ ok: false });
              break;
            }
          }
          addMediaItem(tid, {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            url: msg.url,
            filename: buildUniqueMediaName(msg.title || sender?.tab?.title || '', 'mp4'),
            ext: 'mp4',
            category: 'video',
            mime: 'video/mp4',
            size: 0,
            isBlob: true,
            isPlaying: Boolean(msg.isPlaying),
            referer: msg.referer || sender?.tab?.url || '',
            tabId: tid,
            tabTitle: msg.title || sender?.tab?.title || '',
            source: 'network',
            timestamp: Date.now()
          });
          sendResponse({ ok: true });
          break;
        }

        case 'PLAYBACK_STATE': {
          const tid = sender?.tab?.id;
          if (!tid || !msg.url) {
            sendResponse({ ok: false });
            break;
          }
          const list = mediaByTab[tid];
          if (!list || list.length === 0) {
            sendResponse({ ok: false });
            break;
          }
          const normalized = normalizeMediaUrl(String(msg.url));
          let changed = false;
          if (msg.isPlaying) {
            const exists = list.some((x) => x.url === normalized || x.url === msg.url);
            if (exists) {
              const target = list.find((x) => x.url === normalized)?.url || String(msg.url);
              changed = enforceSinglePlaying(list, target);
            }
          } else {
            const cur = list.find((x) => x.url === normalized || x.url === msg.url);
            if (cur && cur.isPlaying) {
              cur.isPlaying = false;
              changed = true;
            }
          }
          if (changed) {
            schedulePersist();
            notifySidePanel(tid);
          }
          sendResponse({ ok: true, changed });
          break;
        }

        case 'ADD_YT_FORMATS': {
          const tid = sender?.tab?.id;
          if (!tid || !settings.enabled || !Array.isArray(msg.formats)) {
            sendResponse({ ok: false });
            break;
          }
          if (settings.onlyActiveTab) {
            if (currentActiveTabId === null) await refreshActiveTabId();
            if (tid !== currentActiveTabId) {
              sendResponse({ ok: false });
              break;
            }
          }
          for (const f of msg.formats as Array<{
            url?: string;
            mime?: string;
            size?: number;
            resolution?: string;
            itag?: number;
          }>) {
            if (!f?.url) continue;
            const classified = classifyMedia(f.url, f.mime || '', '', settings);
            if (!classified.isMedia || !classified.category || !classified.ext) continue;
            addMediaItem(tid, {
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              url: f.url,
              filename: classified.filename || extractFilename(f.url, '', classified.ext),
              ext: classified.ext,
              category: classified.category,
              mime: f.mime || '',
              size: Number(f.size) || 0,
              resolution: f.resolution || '',
              referer: msg.referer || sender?.tab?.url || '',
              tabId: tid,
              tabTitle: msg.title || sender?.tab?.title || '',
              source: 'network',
              timestamp: Date.now()
            });
          }
          sendResponse({ ok: true });
          break;
        }

        case 'SET_REFERER_RULE': {
          await setRefererRule(msg.url, msg.referer);
          sendResponse({ ok: true });
          break;
        }

        case 'SHOW_NOTIFICATION': {
          showSystemNotification(String(msg.title || 'AcornBin'), String(msg.message || ''));
          sendResponse({ ok: true });
          break;
        }

        case 'DOWNLOAD_MEDIA': {
          try {
            if (msg.referer) {
              await setRefererRule(msg.url, msg.referer);
            }
            const safeName = sanitizeFilename(msg.filename, msg.ext || 'mp4');
            const downloadId = await chrome.downloads.download({
              url: msg.url,
              filename: safeName,
              conflictAction: 'uniquify',
              saveAs: Boolean(msg.saveAs)
            });
            pendingDownloads.set(downloadId, {
              url: msg.url,
              filename: safeName,
              ext: msg.ext || 'mp4',
              referer: msg.referer || ''
            });
            sendResponse({ ok: true, downloadId, filename: safeName });
          } catch (err) {
            sendResponse({ ok: false, error: err instanceof Error ? err.message : '下载失败' });
          }
          break;
        }

        default:
          sendResponse({ error: 'Unknown message type' });
      }
    })();
    return true;
  });
});
