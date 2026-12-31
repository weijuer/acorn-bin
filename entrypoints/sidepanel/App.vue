<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref } from 'vue';
import { translate } from '../../utils/i18n';
import { downloadAndMergeM3U8, parseM3U8 } from '../../utils/m3u8';
import {
  applyFilenameTemplate,
  DEFAULT_SETTINGS,
  extractCodecHint,
  extractResolutionFromUrl,
  formatBytes,
  getMediaGroupKey,
  isHostIgnored,
  parseMp4Duration,
  sanitizeFilename
} from '../../utils/media';
import { buildMp4FromTracks, isIsoBmff, muxVideoAndAudioBuffers, parseIsoBmffTracks } from '../../utils/muxer';
import { remuxToMp4 } from '../../utils/transmux';
import {
  playErrorSound,
  playSniffSound,
  playSuccessSound,
  playTapSound,
  setSoundEnabled
} from '../../utils/sound';
import { vttToSrt } from '../../utils/subtitle';
import type { AppTheme, MediaGroup, MediaItem, MediaSettings } from '../../utils/types';
import DownloadsModal from './components/DownloadsModal.vue';
import HistoryModal from './components/HistoryModal.vue';
import ImageExportModal from './components/ImageExportModal.vue';
import M3u8Modal from './components/M3u8Modal.vue';
import MediaCard from './components/MediaCard.vue';
import MuxModal from './components/MuxModal.vue';
import QrModal from './components/QrModal.vue';
import SettingsModal from './components/SettingsModal.vue';
import VariantModal from './components/VariantModal.vue';
import { useDownloadQueue } from './composables/useDownloadQueue';
import { type CategoryFilter, useMediaGrouping } from './composables/useMediaGrouping';

const activeTabId = ref<number | null>(null);
const activeTabUrl = ref('');
const activeTabHost = computed(() => {
  try {
    return activeTabUrl.value ? new URL(activeTabUrl.value).hostname.toLowerCase() : '';
  } catch {
    return '';
  }
});
const isCurrentSiteIgnored = computed(() =>
  Boolean(activeTabUrl.value && isHostIgnored(activeTabUrl.value, settings.value.ignoredHosts))
);
const categoryFilter = ref<CategoryFilter>('all');
const searchQuery = ref('');
const sortOrder = ref<'asc' | 'desc'>('asc');
const focusedUrl = ref('');
const pinnedKeys = ref<Set<string>>(new Set());
const settings = ref<MediaSettings>({ ...DEFAULT_SETTINGS });
const allItems = ref<MediaItem[]>([]);
const selectedIds = reactive(new Set<string>());
const selectedGroupItemByKey = reactive(new Map<string, string>());
const expandedPreviewId = ref<string | null>(null);
const previewBlobUrls = reactive(new Map<string, string>());
const previewAudioBlobUrls = reactive(new Map<string, string>());
const previewHints = reactive(new Map<string, string>());
const previewPartialIds = reactive(new Set<string>());
const subtitleTexts = reactive(new Map<string, string>());
const groupAudioUriCache = new Map<string, string>();
const sizeProbedUrls = new Set<string>();
const durationProbedUrls = new Set<string>();

async function probeInstagramMediaMeta(items: MediaItem[]) {
  if (activeTabId.value === null) return;
  const tabId = activeTabId.value;
  const candidates = items
    .filter(
      (i) =>
        !i.isBlob &&
        i.category === 'video' &&
        !i.duration &&
        i.url.startsWith('http') &&
        /(?:cdninstagram\.com|fbcdn\.net)/i.test(i.url) &&
        !durationProbedUrls.has(i.url)
    )
    .slice(0, 12);

  for (const item of candidates) {
    durationProbedUrls.add(item.url);
    try {
      await ensureRefererRule(item.url, item.referer);
      const res = await fetch(item.url, {
        headers: { Range: 'bytes=0-131071' },
        credentials: 'include'
      });
      if (!res.ok) continue;
      const contentRange = res.headers.get('content-range') || '';
      const totalMatch = contentRange.match(/\/(\d+)$/);
      const totalSize = totalMatch ? parseInt(totalMatch[1], 10) : 0;
      const buf = new Uint8Array(await res.arrayBuffer());
      const duration = parseMp4Duration(buf);
      if (duration > 0 || totalSize > 0) {
        const live = allItems.value.find((x) => x.url === item.url);
        if (live) {
          if (duration > 0 && !live.duration) live.duration = duration;
          if (totalSize > 0 && !live.size) live.size = totalSize;
        }
        chrome.runtime
          .sendMessage({
            type: 'UPDATE_MEDIA_META',
            tabId,
            url: item.url,
            duration: duration > 0 ? duration : undefined,
            size: totalSize > 0 ? totalSize : undefined
          })
          .catch(() => {});
      }
    } catch {
      // ignore range probe failures
    }
  }
}

async function probeMissingSizes(items: MediaItem[]) {
  const candidates = items
    .filter((i) => !i.isBlob && i.ext !== 'm3u8' && i.size === 0 && i.url.startsWith('http') && !sizeProbedUrls.has(i.url))
    .slice(0, 8);
  for (const item of candidates) {
    sizeProbedUrls.add(item.url);
    try {
      await ensureRefererRule(item.url, item.referer);
      const res = await fetch(item.url, { method: 'HEAD', credentials: 'include' });
      const len = parseInt(res.headers.get('content-length') || '0', 10);
      if (len > 0) {
        const live = allItems.value.find((x) => x.url === item.url);
        if (live && !live.size) live.size = len;
      }
    } catch {
      // ignore HEAD failures
    }
  }
}

const scanning = ref(false);
const toastMsg = ref('');
const toastVisible = ref(false);
const muxProgress = reactive({
  active: false,
  videoId: '',
  pct: 0,
  text: ''
});
let muxProgressResetTimer: ReturnType<typeof setTimeout> | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let mediaUpdateTimer: ReturnType<typeof setTimeout> | null = null;
let focusTimer: ReturnType<typeof setTimeout> | null = null;

// Modals state
const m3u8ModalOpen = ref(false);
const m3u8TargetItem = ref<MediaItem | null>(null);
const muxModalOpen = ref(false);
const muxPreVideoId = ref<string | null>(null);
const muxPreAudioId = ref<string | null>(null);
const settingsModalOpen = ref(false);
const qrModalOpen = ref(false);
const qrTargetUrl = ref('');
const qrTargetTitle = ref('');
const historyModalOpen = ref(false);
const historyItems = ref<MediaItem[]>([]);
const downloadsModalOpen = ref(false);
const imageExportModalOpen = ref(false);

const {
  activeTasks,
  completedTasks,
  activeCount,
  loadCompletedTasks,
  addActiveTask,
  updateActiveTask,
  removeActiveTask,
  cancelActiveTask,
  togglePauseTask,
  markTaskCompleted,
  recordCompletedDirect,
  renameCompletedTask,
  removeCompletedTask,
  clearCompletedTasks
} = useDownloadQueue();
const variantModalOpen = ref(false);
const variantTargetGroup = ref<MediaGroup | null>(null);
const posterZoomUrl = ref('');
const posterZoomTitle = ref('');
const filterTabsRef = ref<HTMLElement | null>(null);
const mediaListRef = ref<HTMLElement | null>(null);
const moreMenuRef = ref<HTMLElement | null>(null);

function t(key: string, vars?: Record<string, string | number>): string {
  return translate(settings.value.lang || 'zh-CN', key, vars);
}

function applyTheme(theme: AppTheme = 'auto') {
  const root = document.documentElement;
  if (theme === 'light' || theme === 'dark') {
    root.setAttribute('data-theme', theme);
  } else {
    root.removeAttribute('data-theme');
  }
}

function showToast(msg: string) {
  toastMsg.value = msg;
  toastVisible.value = true;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastVisible.value = false;
  }, 2600);
}

function notifySuccess(msg: string) {
  playSuccessSound();
  showToast(msg);
  chrome.runtime.sendMessage({ type: 'SHOW_NOTIFICATION', title: 'AcornBin', message: msg }).catch(() => {});
}

function closeMoreMenu() {
  try {
    moreMenuRef.value?.hidePopover?.();
  } catch {
    // ignore
  }
}

function saveBlobToDisk(blob: Blob, rawFilename: string, fallbackExt = 'mp4'): string {
  const safeName = sanitizeFilename(rawFilename, fallbackExt);
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = safeName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
  return safeName;
}

function resolveDownloadFilename(item: MediaItem, extOverride = ''): string {
  const ext = extOverride || item.ext || 'mp4';
  if (settings.value.useFilenameTemplate !== false) {
    const tpl = settings.value.filenameTemplate?.trim() || '{title}_{res}_{time}';
    return applyFilenameTemplate(tpl, {
      title: item.tabTitle || '',
      res: item.resolution || extractResolutionFromUrl(item.url) || '',
      original: item.filename || `media.${ext}`,
      ext
    });
  }
  const base = (item.filename || 'media').replace(/\.[^.]+$/, '');
  return sanitizeFilename(`${base}.${ext}`, ext);
}

async function copyText(text: string, label?: string) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(label || t('copiedToast'));
  } catch {
    showToast(t('copyFailedToast'));
  }
}

async function ensureRefererRule(url: string, referer: string) {
  if (!referer || !url || !url.startsWith('http')) return;
  await chrome.runtime.sendMessage({ type: 'SET_REFERER_RULE', url, referer }).catch(() => {});
}

const { counts, pinnedCount, filteredItems, groups, getPairedAudioUrl } = useMediaGrouping({
  allItems,
  settings,
  categoryFilter,
  searchQuery,
  sortOrder,
  pinnedKeys,
  selectedGroupItemByKey,
  previewAudioBlobUrls
});

async function loadPinnedKeys() {
  try {
    const res = await chrome.storage.local.get('pinnedMediaKeys');
    if (Array.isArray(res.pinnedMediaKeys)) {
      pinnedKeys.value = new Set(res.pinnedMediaKeys as string[]);
    }
  } catch {
    // ignore
  }
}

function handleTogglePin(groupKey: string) {
  playTapSound();
  const next = new Set(pinnedKeys.value);
  let pinned = false;
  if (next.has(groupKey)) {
    next.delete(groupKey);
    showToast(t('unpinnedToast'));
  } else {
    next.add(groupKey);
    pinned = true;
    showToast(t('pinnedToast'));
  }
  pinnedKeys.value = next;
  chrome.storage.local.set({ pinnedMediaKeys: Array.from(next) }).catch(() => {});
  void pinned;
}

const selectedList = computed(() => filteredItems.value.filter((i) => selectedIds.has(i.id)));
const canBatchMux = computed(
  () =>
    selectedList.value.some((i) => i.category === 'video' && !i.isBlob) &&
    selectedList.value.some((i) => i.category === 'audio' && !i.isBlob)
);
const allSelected = computed(
  () => filteredItems.value.length > 0 && selectedList.value.length === filteredItems.value.length
);

async function refreshActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTabId.value = tab?.id ?? null;
  activeTabUrl.value = tab?.url || '';
}

async function handleIgnoreMediaHost(item: MediaItem) {
  playTapSound();
  let host = '';
  try {
    host = new URL(item.url).hostname.toLowerCase();
  } catch {
    return;
  }
  if (!host) return;
  const cur = Array.isArray(settings.value.ignoredHosts) ? [...settings.value.ignoredHosts] : [];
  if (!cur.some((h) => h.toLowerCase() === host)) {
    const next = [...cur, host];
    const res = await chrome.runtime.sendMessage({
      type: 'UPDATE_SETTINGS',
      settings: { ignoredHosts: next }
    });
    settings.value = { ...settings.value, ...(res?.settings || { ignoredHosts: next }) };
  }
  showToast(t('siteIgnoredToast', { host }));
}

async function handleToggleIgnoreSite() {
  closeMoreMenu();
  playTapSound();
  if (!activeTabHost.value) return;
  const host = activeTabHost.value;
  const cur = Array.isArray(settings.value.ignoredHosts) ? [...settings.value.ignoredHosts] : [];
  const next = isCurrentSiteIgnored.value
    ? cur.filter((h) => h.toLowerCase() !== host && !host.endsWith(`.${h.toLowerCase()}`))
    : Array.from(new Set([...cur, host]));
  const res = await chrome.runtime.sendMessage({
    type: 'UPDATE_SETTINGS',
    settings: { ignoredHosts: next }
  });
  settings.value = { ...settings.value, ...(res?.settings || { ignoredHosts: next }) };
  showToast(
    isCurrentSiteIgnored.value
      ? t('siteIgnoredToast', { host })
      : t('siteUnignoredToast', { host })
  );
}

async function loadSettings() {
  const res = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
  if (res?.settings) {
    settings.value = { ...DEFAULT_SETTINGS, ...res.settings };
    setSoundEnabled(settings.value.soundEnabled !== false);
    applyTheme(settings.value.theme || 'auto');
  }
}

function activateFocusHighlight(url: string) {
  if (focusTimer) clearTimeout(focusTimer);
  focusedUrl.value = url;
  focusTimer = setTimeout(() => {
    if (focusedUrl.value === url) focusedUrl.value = '';
    focusTimer = null;
  }, 3200);
}

function waitAnimationFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

async function scrollToFocusedItem(targetUrl: string) {
  if (!targetUrl) return;
  await nextTick();
  await waitAnimationFrame();
  let container = mediaListRef.value;
  let target = container?.querySelector<HTMLElement>('[data-focused="true"]');
  if (
    !target &&
    allItems.value.some((x) => x.url === targetUrl) &&
    (categoryFilter.value !== 'all' || searchQuery.value.trim())
  ) {
    categoryFilter.value = 'all';
    searchQuery.value = '';
    await nextTick();
    await waitAnimationFrame();
    container = mediaListRef.value;
    target = container?.querySelector<HTMLElement>('[data-focused="true"]');
  }
  if (container && target) {
    const cRect = container.getBoundingClientRect();
    const eRect = target.getBoundingClientRect();
    const nextTop = container.scrollTop + (eRect.top - cRect.top) - (cRect.height - eRect.height) / 2;
    container.scrollTo({ top: Math.max(0, nextTop), behavior: 'smooth' });
  }
}

async function fetchMedia(playSoundOnNew = false, explicitFocusUrl = '') {
  if (activeTabId.value === null) {
    allItems.value = [];
    return;
  }
  const prevLen = allItems.value.length;
  const res = await chrome.runtime.sendMessage({ type: 'GET_MEDIA', tabId: activeTabId.value });
  allItems.value = (res?.items || []).slice();
  const focusTarget = (res?.focusUrl || explicitFocusUrl || '').trim();
  if (focusTarget) {
    activateFocusHighlight(focusTarget);
  }
  if (playSoundOnNew && allItems.value.length > prevLen) {
    playSniffSound();
  }
  void probeMissingSizes(allItems.value);
  void probeInstagramMediaMeta(allItems.value);
  if (focusTarget) {
    await scrollToFocusedItem(focusTarget);
  }
}

function resetTabUiState() {
  if (focusTimer) {
    clearTimeout(focusTimer);
    focusTimer = null;
  }
  focusedUrl.value = '';
  selectedIds.clear();
  expandedPreviewId.value = null;
  m3u8ModalOpen.value = false;
  m3u8TargetItem.value = null;
  variantModalOpen.value = false;
  variantTargetGroup.value = null;
  muxModalOpen.value = false;
  qrModalOpen.value = false;
  posterZoomUrl.value = '';
  posterZoomTitle.value = '';
  selectedGroupItemByKey.clear();
  previewBlobUrls.forEach((u) => URL.revokeObjectURL(u));
  previewBlobUrls.clear();
  previewAudioBlobUrls.forEach((u) => URL.revokeObjectURL(u));
  previewAudioBlobUrls.clear();
  previewPartialIds.clear();
  previewHints.clear();
  subtitleTexts.clear();
  groupAudioUriCache.clear();
  sizeProbedUrls.clear();
  durationProbedUrls.clear();
}

async function toggleSniff() {
  playTapSound();
  const nextEnabled = settings.value.enabled === false;
  const res = await chrome.runtime.sendMessage({
    type: 'UPDATE_SETTINGS',
    settings: { enabled: nextEnabled }
  });
  settings.value = res?.settings || { ...settings.value, enabled: nextEnabled };
  showToast(nextEnabled ? t('sniffRunning') : t('sniffPaused'));
}

async function handleScan() {
  if (!activeTabId.value) return;
  playTapSound();
  scanning.value = true;
  try {
    const res = await chrome.runtime.sendMessage({ type: 'SCAN_ACTIVE_TAB', tabId: activeTabId.value });
    if (res?.error) showToast(res.error);
    else if (res?.addedCount > 0) showToast(`+${res.addedCount}`);
    else showToast(res?.hasPlaying ? t('scanFoundToast') : t('scanNoneToast'));
    await fetchMedia(false);
  } finally {
    scanning.value = false;
  }
}

async function handleTogglePip() {
  closeMoreMenu();
  if (!activeTabId.value) return;
  const res = await chrome.runtime.sendMessage({ type: 'TOGGLE_PIP', tabId: activeTabId.value });
  if (res?.ok) showToast(res.active ? t('pipOnToast') : t('pipOffToast'));
  else showToast(res?.error || t('pipFailToast'));
}

async function handleOpenHistory() {
  closeMoreMenu();
  playTapSound();
  const res = await chrome.runtime.sendMessage({ type: 'GET_HISTORY' });
  historyItems.value = res?.history || [];
  historyModalOpen.value = true;
}

async function handleExportUrls() {
  closeMoreMenu();
  playTapSound();
  const urls = filteredItems.value.map((i) => i.url).filter((u) => u && !u.startsWith('blob:'));
  if (urls.length === 0) {
    showToast(t('exportUrlsEmpty'));
    return;
  }
  const uniqueUrls = Array.from(new Set(urls));
  const content = uniqueUrls.join('\n') + '\n';
  const saved = saveBlobToDisk(
    new Blob([content], { type: 'text/plain;charset=utf-8' }),
    `media_urls_${Date.now()}.txt`,
    'txt'
  );
  playSuccessSound();
  showToast(t('exportUrlsDone', { count: uniqueUrls.length, name: saved }));
}

function resetFilters() {
  searchQuery.value = '';
  categoryFilter.value = 'all';
}

async function handleClearAll() {
  closeMoreMenu();
  await chrome.runtime.sendMessage({ type: 'CLEAR_MEDIA', tabId: activeTabId.value });
  resetTabUiState();
  await fetchMedia(false);
}

async function handleDeleteGroup(ids: string[]) {
  await chrome.runtime.sendMessage({ type: 'DELETE_MEDIA', tabId: activeTabId.value, ids });
  ids.forEach((id) => {
    selectedIds.delete(id);
    if (expandedPreviewId.value === id) expandedPreviewId.value = null;
    const u = previewBlobUrls.get(id);
    if (u) {
      URL.revokeObjectURL(u);
      previewBlobUrls.delete(id);
    }
    const au = previewAudioBlobUrls.get(id);
    if (au) {
      URL.revokeObjectURL(au);
      previewAudioBlobUrls.delete(id);
    }
  });
  await fetchMedia(false);
}

async function resolveGroupAudioUri(item: MediaItem): Promise<string> {
  const grpKey = getMediaGroupKey(item);
  if (groupAudioUriCache.has(grpKey)) return groupAudioUriCache.get(grpKey)!;
  const siblings = allItems.value.filter(
    (x) => x.id !== item.id && !x.isBlob && getMediaGroupKey(x) === grpKey
  );
  const direct =
    siblings.find((x) => x.ext === 'm3u8' && (x.category === 'audio' || /mp4a|audio/i.test(x.url))) ||
    siblings.find((x) => x.ext !== 'm4s' && x.ext !== 'ts' && (x.category === 'audio' || /mp4a|audio/i.test(x.url)));
  if (direct) {
    groupAudioUriCache.set(grpKey, direct.url);
    return direct.url;
  }
  const candidates = siblings.filter((x) => x.ext === 'm3u8' && !extractResolutionFromUrl(x.url));
  for (const cand of candidates) {
    try {
      await ensureRefererRule(cand.url, item.referer);
      const p = await parseM3U8(cand.url);
      if (p.type === 'master' && p.audioMedia?.length > 0) {
        groupAudioUriCache.set(grpKey, p.audioMedia[0].uri);
        return p.audioMedia[0].uri;
      }
      if (p.type === 'media' && p.segments.length > 0) {
        const probeBlob = await downloadAndMergeM3U8({ ...p, segments: p.segments.slice(0, 1) });
        const u8 = new Uint8Array(await probeBlob.arrayBuffer());
        if (isIsoBmff(u8)) {
          const tracks = parseIsoBmffTracks(u8);
          if (tracks.some((tr) => tr.kind === 'audio') && !tracks.some((tr) => tr.kind === 'video')) {
            groupAudioUriCache.set(grpKey, cand.url);
            return cand.url;
          }
        }
      }
    } catch {
      // try next
    }
  }
  return '';
}

async function handleLocateMedia(item: MediaItem, groupIndex: number) {
  if (!activeTabId.value) return;
  playTapSound();
  const label = `#${groupIndex + 1} · AcornBin`;
  const res = await chrome.runtime.sendMessage({
    type: 'LOCATE_MEDIA',
    tabId: activeTabId.value,
    url: item.url,
    poster: item.poster || '',
    duration: item.duration || 0,
    label,
    fallbackIndex: groupIndex
  });
  showToast(res?.ok ? t('locatedToast') : t('locateNotFoundToast'));
}

async function loadHlsPreview(item: MediaItem, fullLength = false) {
  previewHints.set(item.id, t('previewLoading'));
  try {
    await ensureRefererRule(item.url, item.referer);
    let parsed = await parseM3U8(item.url);
    const grpKey = getMediaGroupKey(item);
    let audioUri = groupAudioUriCache.get(grpKey) || '';
    if (parsed.type === 'master' && parsed.variants.length > 0) {
      const targetVar = parsed.variants[0];
      audioUri = targetVar.audioUri || parsed.audioMedia?.[0]?.uri || audioUri;
      if (audioUri) groupAudioUriCache.set(grpKey, audioUri);
      await ensureRefererRule(targetVar.url, item.referer);
      parsed = await parseM3U8(targetVar.url);
    }
    if (parsed.type !== 'media' || parsed.segments.length === 0) {
      previewHints.set(item.id, t('previewUnsupported'));
      return;
    }
    if (!audioUri) audioUri = await resolveGroupAudioUri(item);

    const PREVIEW_SEG_LIMIT = 5;
    const isPartial = !fullLength && parsed.segments.length > PREVIEW_SEG_LIMIT;
    const videoSegs = isPartial ? parsed.segments.slice(0, PREVIEW_SEG_LIMIT) : parsed.segments;
    let finalBlob = await downloadAndMergeM3U8({ ...parsed, segments: videoSegs });
    let hasAudio = false;

    if (audioUri) {
      try {
        await ensureRefererRule(audioUri, item.referer);
        let audioBlob: Blob | null = null;
        if (/\.m3u8(\?|$)/i.test(audioUri)) {
          let aParsed = await parseM3U8(audioUri);
          if (aParsed.type === 'master' && aParsed.audioMedia?.length > 0) {
            const resolvedUri = aParsed.audioMedia[0].uri;
            await ensureRefererRule(resolvedUri, item.referer);
            aParsed = await parseM3U8(resolvedUri);
          }
          if (aParsed.type === 'media' && aParsed.segments.length > 0) {
            const audioSegs = isPartial ? aParsed.segments.slice(0, PREVIEW_SEG_LIMIT) : aParsed.segments;
            audioBlob = await downloadAndMergeM3U8({ ...aParsed, segments: audioSegs });
          }
        } else {
          const aResp = await fetch(audioUri, { credentials: 'include' });
          if (aResp.ok) audioBlob = await aResp.blob();
        }
        if (audioBlob) {
          try {
            const [vBuf, aBuf] = await Promise.all([finalBlob.arrayBuffer(), audioBlob.arrayBuffer()]);
            finalBlob = await muxVideoAndAudioBuffers(vBuf, aBuf);
            hasAudio = true;
          } catch {
            const prevAu = previewAudioBlobUrls.get(item.id);
            if (prevAu) URL.revokeObjectURL(prevAu);
            previewAudioBlobUrls.set(item.id, URL.createObjectURL(audioBlob));
            hasAudio = true;
          }
        }
      } catch (err) {
        console.warn('Preview audio mux failed:', err);
      }
    }

    // Remux partial video-only fMP4 previews so mvhd/mehd duration matches loaded segments (e.g. 15s, not full 48s)
    if (isPartial && !hasAudio) {
      try {
        const u8 = new Uint8Array(await finalBlob.arrayBuffer());
        if (isIsoBmff(u8)) {
          const tracks = parseIsoBmffTracks(u8);
          if (tracks.length > 0) {
            finalBlob = buildMp4FromTracks(tracks);
          }
        }
      } catch {
        // keep original preview blob if remux fails
      }
    }

    const prevUrl = previewBlobUrls.get(item.id);
    if (prevUrl) URL.revokeObjectURL(prevUrl);
    previewBlobUrls.set(item.id, URL.createObjectURL(finalBlob));
    if (isPartial) {
      previewPartialIds.add(item.id);
      const sec = Math.round(videoSegs.reduce((s, x) => s + (x.duration || 0), 0));
      const baseHint = hasAudio ? t('previewHlsAv') : t('previewHlsVideoOnly');
      previewHints.set(item.id, sec > 0 ? `${baseHint} · ${t('previewHlsClip', { sec })}` : baseHint);
    } else {
      previewPartialIds.delete(item.id);
      previewHints.set(item.id, hasAudio ? t('previewHlsAv') : t('previewHlsVideoOnly'));
    }
  } catch (err) {
    previewHints.set(item.id, t('previewFailed'));
    showToast(err instanceof Error ? err.message : t('previewFailed'));
  }
}

async function handleTogglePreview(item: MediaItem) {
  playTapSound();
  if (expandedPreviewId.value === item.id) {
    expandedPreviewId.value = null;
    return;
  }
  mediaListRef.value?.querySelectorAll('video, audio').forEach((el) => {
    try {
      (el as HTMLMediaElement).pause();
    } catch {
      // ignore
    }
  });
  expandedPreviewId.value = item.id;

  if (item.category === 'subtitle' && !subtitleTexts.has(item.id)) {
    subtitleTexts.set(item.id, '...');
    try {
      await ensureRefererRule(item.url, item.referer);
      const txt = await (await fetch(item.url, { credentials: 'include' })).text();
      subtitleTexts.set(item.id, txt.slice(0, 6000) || '—');
    } catch {
      subtitleTexts.set(item.id, t('subtitleLoadFail'));
    }
    return;
  }

  if (item.ext !== 'm3u8') {
    await ensureRefererRule(item.url, item.referer);
    const grp = groups.value.find((g) => g.items.some((x) => x.id === item.id));
    if (grp) {
      const aUrl = getPairedAudioUrl(grp);
      if (aUrl) await ensureRefererRule(aUrl, item.referer);
    }
    return;
  }

  if (item.ext === 'm3u8' && !previewBlobUrls.has(item.id)) {
    await loadHlsPreview(item, false);
  }
}

async function readBlobWithProgress(
  resp: Response,
  fallbackType = 'video/mp4'
): Promise<Blob> {
  const total = parseInt(resp.headers.get('content-length') || '0', 10) || 0;
  if (!resp.body) return resp.blob();
  const reader = resp.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let loaded = 0;
  let lastNotify = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(new Uint8Array(value));
      loaded += value.byteLength;
      const now = Date.now();
      if (now - lastNotify >= 350) {
        lastNotify = now;
        if (total > 0) {
          const pct = Math.min(100, Math.round((loaded / total) * 100));
          showToast(t('fetchingProgressPct', { pct, done: formatBytes(loaded), total: formatBytes(total) }));
        } else {
          showToast(t('fetchingProgressBytes', { done: formatBytes(loaded) }));
        }
      }
    }
  }
  return new Blob(chunks, { type: resp.headers.get('content-type') || fallbackType });
}

async function fetchAndSave(item: MediaItem) {
  showToast(t('fetchingByExt'));
  try {
    await ensureRefererRule(item.url, item.referer);
    const resp = await fetch(item.url, { credentials: 'include' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/html') || ct.includes('application/json')) {
      throw new Error(t('invalidMediaResponse', { ct: ct.split(';')[0] }));
    }
    let blob = await readBlobWithProgress(resp, ct || 'video/mp4');
    let outExt = item.ext || 'mp4';
    const wantRemux =
      settings.value.targetContainer !== 'original' &&
      settings.value.autoRemuxToMp4 !== false &&
      /^(ts|flv)$/i.test(outExt);
    if (wantRemux) {
      try {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const remuxed = remuxToMp4(bytes, (st) => showToast(st));
        if (remuxed) {
          blob = remuxed;
          outExt = 'mp4';
        }
      } catch (remuxErr) {
        console.warn('Auto remux failed, keeping original format:', remuxErr);
      }
    }
    const baseName = (item.filename || 'media').replace(/\.[^.]+$/, '');
    const saved = saveBlobToDisk(blob, `${baseName}.${outExt}`, outExt);
    playSuccessSound();
    showToast(t('savedFileToast', { name: saved }));
  } catch (err) {
    playErrorSound();
    showToast(t('downloadFailedToast', { msg: err instanceof Error ? err.message : t('unknownError') }));
  }
}

async function readArrayBufferWithProgress(
  resp: Response,
  onProgress: (loaded: number, total: number) => void
): Promise<ArrayBuffer> {
  const total = parseInt(resp.headers.get('content-length') || '0', 10) || 0;
  if (!resp.body) {
    const buf = await resp.arrayBuffer();
    onProgress(buf.byteLength, buf.byteLength);
    return buf;
  }
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  let lastNotify = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      const now = Date.now();
      if (now - lastNotify >= 80) {
        lastNotify = now;
        onProgress(loaded, total);
      }
    }
  }
  onProgress(loaded, total || loaded);
  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged.buffer;
}

async function handleMuxPairDownload(
  videoItem: MediaItem,
  audioUrl: string,
  options?: { transcodeToH264?: boolean; customFilename?: string }
) {
  if (muxProgressResetTimer) {
    clearTimeout(muxProgressResetTimer);
    muxProgressResetTimer = null;
  }
  muxProgress.active = true;
  muxProgress.videoId = videoItem.id;
  muxProgress.pct = 2;
  muxProgress.text = t('mseMuxingToast');
  showToast(t('mseMuxingToast'));

  try {
    await Promise.all([
      ensureRefererRule(videoItem.url, videoItem.referer),
      ensureRefererRule(audioUrl, videoItem.referer)
    ]);
    const [vResp, aResp] = await Promise.all([
      fetch(videoItem.url, { credentials: 'include' }),
      fetch(audioUrl, { credentials: 'include' })
    ]);
    if (!vResp.ok) throw new Error(`HTTP ${vResp.status}`);
    if (!aResp.ok) throw new Error(`HTTP ${aResp.status}`);
    const vCt = (vResp.headers.get('content-type') || '').toLowerCase();
    const aCt = (aResp.headers.get('content-type') || '').toLowerCase();
    if (vCt.includes('text/html') || vCt.includes('application/json')) {
      throw new Error(t('invalidMediaResponse', { ct: vCt.split(';')[0] }));
    }
    if (aCt.includes('text/html') || aCt.includes('application/json')) {
      throw new Error(t('invalidMediaResponse', { ct: aCt.split(';')[0] }));
    }

    let vLoaded = 0;
    let vTotal = parseInt(vResp.headers.get('content-length') || '0', 10) || 0;
    let aLoaded = 0;
    let aTotal = parseInt(aResp.headers.get('content-length') || '0', 10) || 0;
    const updateDownloadProgress = () => {
      const doneBytes = vLoaded + aLoaded;
      const totalBytes = vTotal + aTotal;
      if (totalBytes > 0) {
        const ratio = Math.min(1, doneBytes / totalBytes);
        muxProgress.pct = Math.max(3, Math.round(ratio * 70));
        muxProgress.text = t('fetchingProgressPct', {
          pct: Math.round(ratio * 100),
          done: formatBytes(doneBytes),
          total: formatBytes(totalBytes)
        });
      } else {
        muxProgress.pct = Math.min(68, Math.max(5, muxProgress.pct + 1));
        muxProgress.text = t('fetchingProgressBytes', { done: formatBytes(doneBytes) });
      }
    };

    const [vBuf, aBuf] = await Promise.all([
      readArrayBufferWithProgress(vResp, (l, tot) => {
        vLoaded = l;
        if (tot > 0) vTotal = tot;
        updateDownloadProgress();
      }),
      readArrayBufferWithProgress(aResp, (l, tot) => {
        aLoaded = l;
        if (tot > 0) aTotal = tot;
        updateDownloadProgress();
      })
    ]);

    muxProgress.pct = 74;
    muxProgress.text = t('mseMuxingToast');

    const wantH264 = options?.transcodeToH264 ?? Boolean(settings.value.transcodeToH264);
    const muxed = await muxVideoAndAudioBuffers(
      vBuf,
      aBuf,
      (st) => {
        const pctMatch = st.match(/(\d{1,3})\s*%/);
        if (pctMatch) {
          const inner = Math.min(100, Math.max(0, parseInt(pctMatch[1], 10)));
          muxProgress.pct = Math.max(muxProgress.pct, 74 + Math.round((inner / 100) * 24));
        }
        muxProgress.text = st;
        showToast(st);
      },
      { transcodeToH264: wantH264 }
    );

    const customBase = (options?.customFilename || '').trim().replace(/\.[^.]+$/, '');
    const outName = customBase
      ? sanitizeFilename(`${customBase}.mp4`, 'mp4')
      : resolveDownloadFilename(videoItem, 'mp4');
    const saved = saveBlobToDisk(muxed, outName, 'mp4');
  recordCompletedDirect({ filename: saved, ext: 'mp4', kind: 'mux', size: muxed.size, url: videoItem.url });
    muxProgress.pct = 100;
    const codec = extractCodecHint(videoItem);
    const doneMsg =
      codec === 'VP9' || codec === 'AV1'
        ? t('codecHintToast', { name: saved, codec })
        : t('savedFileToast', { name: saved });
    muxProgress.text = doneMsg;
    playSuccessSound();
    showToast(doneMsg);
    chrome.runtime.sendMessage({ type: 'SHOW_NOTIFICATION', title: 'AcornBin', message: doneMsg }).catch(() => {});
    muxProgressResetTimer = setTimeout(() => {
      muxProgress.active = false;
      muxProgress.videoId = '';
      muxProgress.pct = 0;
      muxProgress.text = '';
      muxProgressResetTimer = null;
    }, 1500);
  } catch (err) {
    muxProgress.active = false;
    muxProgress.videoId = '';
    muxProgress.pct = 0;
    muxProgress.text = '';
    playErrorSound();
    showToast(t('downloadFailedToast', { msg: err instanceof Error ? err.message : t('unknownError') }));
  }
}

async function handleDownloadSingle(item: MediaItem, options?: { customFilename?: string }) {
  const customBase = (options?.customFilename || '').trim().replace(/\.[^.]+$/, '');
  const ext = item.ext || 'mp4';
  const targetFilename = customBase
    ? sanitizeFilename(`${customBase}.${ext}`, ext)
    : resolveDownloadFilename(item, ext);
  const res = await chrome.runtime.sendMessage({
    type: 'DOWNLOAD_MEDIA',
    url: item.url,
    filename: targetFilename,
    ext: item.ext,
    referer: item.referer || ''
  });
  if (res?.ok) {
    recordCompletedDirect({ filename: res.filename || targetFilename, ext, kind: 'direct', size: item.size || 0, url: item.url });
    showToast(t('downloadStartToast', { name: res.filename || targetFilename }));
    return;
  }
  await fetchAndSave({ ...item, filename: targetFilename });
}

async function handleExportMse(item: MediaItem) {
  showToast(t('mseMuxingToast'));
  const res = await chrome.runtime.sendMessage({
    type: 'DOWNLOAD_BLOB_OR_MSE',
    tabId: activeTabId.value,
    url: item.url,
    filename: item.filename,
    ext: item.ext
  });
  if (res?.ok) {
    playSuccessSound();
    if (res.mode === 'blob') showToast(t('mseBlobSuccessToast', { size: formatBytes(res.bytes) }));
    else if (res.mode === 'mse-merged') {
      const vDur = res.videoDuration || 0;
      const aDur = res.audioDuration || 0;
      showToast(
        aDur - vDur > 2
          ? t('msePartialToast', { size: formatBytes(res.bytes), v: vDur, a: aDur })
          : t('mseFullToast', { size: formatBytes(res.bytes), v: vDur })
      );
    } else showToast(t('mseExportedToast', { size: formatBytes(res.bytes) }));
  } else {
    playErrorSound();
    showToast(res?.error || t('mseFailToast'));
  }
}

async function handleToSrt(item: MediaItem) {
  try {
    await ensureRefererRule(item.url, item.referer);
    const resp = await fetch(item.url, { credentials: 'include' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const srt = vttToSrt(await resp.text());
    if (!srt) throw new Error(t('subtitleEmptyError'));
    const saved = saveBlobToDisk(
      new Blob([srt], { type: 'text/plain;charset=utf-8' }),
      resolveDownloadFilename(item, 'srt'),
      'srt'
    );
    playSuccessSound();
    showToast(t('savedFileToast', { name: saved }));
  } catch (err) {
    playErrorSound();
    showToast(err instanceof Error ? err.message : t('convertFailedToast'));
  }
}

function handleScreenshot(videoEl: HTMLVideoElement, filename: string) {
  if (!videoEl.videoWidth || !videoEl.videoHeight) {
    showToast(t('videoFrameNotReady'));
    return;
  }
  try {
    const canvas = document.createElement('canvas');
    canvas.width = videoEl.videoWidth;
    canvas.height = videoEl.videoHeight;
    canvas.getContext('2d')?.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob) {
        showToast(t('screenshotFailToast'));
        return;
      }
      const base = (filename || 'screenshot').replace(/\.[^.]+$/, '');
      const saved = saveBlobToDisk(blob, `${base}_frame.png`, 'png');
      showToast(t('screenshotSavedToast', { name: saved }));
    }, 'image/png');
  } catch {
    showToast(t('screenshotCorsToast'));
  }
}

async function handleRename(item: MediaItem, nextName: string) {
  item.filename = nextName;
  await chrome.runtime.sendMessage({
    type: 'RENAME_MEDIA',
    tabId: activeTabId.value,
    id: item.id,
    filename: nextName
  });
  showToast(t('renamedToast', { name: nextName }));
}

async function handleSaveSettings(next: Partial<MediaSettings>) {
  const res = await chrome.runtime.sendMessage({ type: 'UPDATE_SETTINGS', settings: next });
  settings.value = { ...settings.value, ...(res?.settings || next) };
  setSoundEnabled(settings.value.soundEnabled !== false);
  applyTheme(settings.value.theme || 'auto');
  settingsModalOpen.value = false;
  showToast(t('savedToast'));
}

function handleSelectAll(checked: boolean) {
  if (checked) filteredItems.value.forEach((i) => selectedIds.add(i.id));
  else selectedIds.clear();
}

function handleWheelTabs(e: WheelEvent) {
  const el = filterTabsRef.value;
  if (!el) return;
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
    el.scrollLeft += e.deltaY;
    e.preventDefault();
  }
}

const onRuntimeMessage = (msg: {
  type?: string;
  tabId?: number;
  cleared?: boolean;
  focusUrl?: string;
  fromPage?: boolean;
  url?: string;
  error?: string;
  filename?: string;
  ext?: string;
  referer?: string;
  pinnedKeys?: string[];
  pinned?: boolean;
}) => {
  if (msg.type === 'PINNED_UPDATED' && Array.isArray(msg.pinnedKeys)) {
    pinnedKeys.value = new Set(msg.pinnedKeys);
    if (msg.fromPage) {
      showToast(msg.pinned ? t('pinnedToast') : t('unpinnedToast'));
    }
    return;
  }
  if (msg.type === 'MEDIA_UPDATED' && msg.tabId === activeTabId.value) {
    if (msg.cleared) {
      allItems.value = [];
      resetTabUiState();
      fetchMedia(false);
      return;
    }
    if (msg.focusUrl) {
      if (msg.fromPage) showToast(t('focusedFromPageToast'));
      fetchMedia(false, msg.focusUrl);
      return;
    }
    if (mediaUpdateTimer) clearTimeout(mediaUpdateTimer);
    mediaUpdateTimer = setTimeout(() => fetchMedia(true), 150);
  } else if (msg.type === 'DOWNLOAD_INTERRUPTED' && msg.url) {
    showToast(t('downloadRestrictedFallback', { err: msg.error || 'restricted' }));
    fetchAndSave({
      id: 'retry',
      url: msg.url,
      filename: msg.filename || 'media.mp4',
      ext: msg.ext || 'mp4',
      category: 'video',
      mime: '',
      size: 0,
      referer: msg.referer || '',
      source: 'network',
      timestamp: Date.now()
    });
  }
};

const onTabActivated = async (activeInfo: { tabId: number }) => {
  activeTabId.value = activeInfo.tabId;
  try {
    const tab = await chrome.tabs.get(activeInfo.tabId);
    activeTabUrl.value = tab?.url || '';
  } catch {
    activeTabUrl.value = '';
  }
  resetTabUiState();
  await fetchMedia(false);
};

async function handleClearHistory() {
  await chrome.runtime.sendMessage({ type: 'CLEAR_HISTORY' });
  historyItems.value = [];
  showToast(t('clearedToast'));
}

const onGlobalKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Escape' && posterZoomUrl.value) {
    posterZoomUrl.value = '';
  }
};

onMounted(async () => {
  await Promise.all([loadSettings(), loadPinnedKeys(), loadCompletedTasks()]);
  await refreshActiveTab();
  await fetchMedia(false);
  chrome.runtime.onMessage.addListener(onRuntimeMessage);
  chrome.tabs.onActivated.addListener(onTabActivated);
  window.addEventListener('keydown', onGlobalKeydown);
});

onUnmounted(() => {
  chrome.runtime.onMessage.removeListener(onRuntimeMessage);
  chrome.tabs.onActivated.removeListener(onTabActivated);
  window.removeEventListener('keydown', onGlobalKeydown);
  previewBlobUrls.forEach((u) => URL.revokeObjectURL(u));
  previewAudioBlobUrls.forEach((u) => URL.revokeObjectURL(u));
});
</script>

<template>
  <div class="app">
    <header class="header">
      <div class="header-left">
        <span
          class="status-dot"
          :class="{ paused: settings.enabled === false }"
          :title="settings.enabled !== false ? t('sniffRunning') : t('sniffPaused')"
        />
        <h1 class="title">{{ t('appTitle') }}</h1>
      </div>
      <div class="header-actions">
        <button
          type="button"
          class="btn btn-primary btn-sm"
          :disabled="scanning"
          :title="t('scanTooltip')"
          @click="handleScan"
        >
          <svg class="icon" :class="{ spinning: scanning }" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="9" />
            <circle cx="12" cy="12" r="4" />
            <line x1="12" y1="3" x2="12" y2="7" />
          </svg>
          <span>{{ t('scanBtn') }}</span>
        </button>

        <button
          type="button"
          class="btn btn-sm"
          :title="t('muxTooltip')"
          @click="() => { muxPreVideoId = null; muxPreAudioId = null; muxModalOpen = true; }"
        >
          <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polygon points="12 2 2 7 12 12 22 7 12 2" />
            <polyline points="2 12 12 17 22 12" />
            <polyline points="2 17 12 22 22 17" />
          </svg>
          <span>{{ t('muxBtn') }}</span>
        </button>

        <button
          type="button"
          class="btn btn-icon"
          style="position: relative"
          :title="t('downloadsTooltip')"
          @click="() => { playTapSound(); downloadsModalOpen = true; }"
        >
          <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" y1="15" x2="12" y2="3" />
          </svg>
          <span
            v-if="activeCount > 0"
            class="dl-badge"
            style="position: absolute; top: -4px; right: -4px"
          >
            {{ activeCount }}
          </span>
        </button>

        <button
          type="button"
          class="btn btn-icon"
          :title="t('settingsTooltip')"
          @click="settingsModalOpen = true"
        >
          <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>

        <div class="more-wrap">
          <button
            type="button"
            class="btn btn-icon more-btn"
            popovertarget="more-menu"
            :title="t('moreTooltip')"
            @click="playTapSound"
          >
            <svg class="icon" viewBox="0 0 24 24" fill="currentColor">
              <circle cx="12" cy="5" r="1.8" />
              <circle cx="12" cy="12" r="1.8" />
              <circle cx="12" cy="19" r="1.8" />
            </svg>
          </button>
          <div id="more-menu" ref="moreMenuRef" popover="auto" class="dropdown-menu">
            <button type="button" class="dropdown-item" @click="handleTogglePip">{{ t('menuPip') }}</button>
            <button type="button" class="dropdown-item" @click="handleOpenHistory">{{ t('menuHistory') }}</button>
            <button type="button" class="dropdown-item" @click="() => { closeMoreMenu(); playTapSound(); imageExportModalOpen = true; }">{{ t('menuExportImages') }}</button>
            <button type="button" class="dropdown-item" @click="handleExportUrls">{{ t('menuExportUrls') }}</button>
            <button v-if="activeTabHost" type="button" class="dropdown-item" @click="handleToggleIgnoreSite">
              {{ isCurrentSiteIgnored ? t('menuUnignoreSite') : t('menuIgnoreSite') }}
            </button>
            <div class="dropdown-divider" />
            <button type="button" class="dropdown-item danger" @click="handleClearAll">{{ t('menuClear') }}</button>
          </div>
        </div>
      </div>
    </header>

    <section class="controls">
      <div class="scope-row">
        <button
          type="button"
          class="sniff-toggle"
          :class="{ paused: settings.enabled === false }"
          @click="toggleSniff"
        >
          <span class="toggle-dot" />
          <span>{{ settings.enabled !== false ? t('sniffRunning') : t('sniffPaused') }}</span>
        </button>
        <button
          type="button"
          class="btn btn-xs"
          @click="sortOrder = sortOrder === 'asc' ? 'desc' : 'asc'"
        >
          {{ sortOrder === 'asc' ? t('sortAsc') : t('sortDesc') }}
        </button>
      </div>

      <div class="search-row">
        <input v-model="searchQuery" type="search" class="search-input" :placeholder="t('searchPlaceholder')" />
      </div>

      <div class="filter-bar">
        <div ref="filterTabsRef" class="filter-tabs" @wheel="handleWheelTabs">
          <button
            v-for="tab in ([
              ['all', t('tabAll'), counts.all],
              ['pinned', t('tabPinned'), pinnedCount],
              ['video', t('tabVideo'), counts.video],
              ['audio', t('tabAudio'), counts.audio],
              ['stream', t('tabStream'), counts.stream],
              ['subtitle', t('tabSub'), counts.subtitle]
            ] as const)"
            :key="tab[0]"
            type="button"
            class="tab-pill"
            :class="{ active: categoryFilter === tab[0] }"
            @click="categoryFilter = tab[0]"
          >
            <span>{{ tab[1] }}</span>
            <span class="count">{{ tab[2] }}</span>
          </button>
        </div>
      </div>
    </section>

    <section class="batch-bar" :class="{ 'has-selection': selectedList.length > 0 }">
      <label class="checkbox-inline">
        <input
          type="checkbox"
          :checked="allSelected"
          @change="handleSelectAll(($event.target as HTMLInputElement).checked)"
        />
        <span>{{ t('selectAll') }} ({{ selectedList.length }})</span>
      </label>
      <div class="batch-actions" :class="{ 'is-empty': selectedList.length === 0 }">
        <button
          type="button"
          class="btn btn-xs"
          :disabled="!canBatchMux"
          @click="() => {
            muxPreVideoId = selectedList.find((i) => i.category === 'video' && !i.isBlob)?.id || null;
            muxPreAudioId = selectedList.find((i) => i.category === 'audio' && !i.isBlob)?.id || null;
            muxModalOpen = true;
          }"
        >
          {{ t('batchMux') }}
        </button>
        <button
          type="button"
          class="btn btn-xs"
          :disabled="selectedList.length === 0"
          @click="selectedList.filter((i) => !i.isBlob && i.ext !== 'm3u8').forEach((item) => handleDownloadSingle(item))"
        >
          {{ t('batchDownload') }}
        </button>
        <button
          type="button"
          class="btn btn-xs"
          :disabled="selectedList.length === 0"
          @click="copyText(selectedList.map((i) => i.url).join('\n'))"
        >
          {{ t('batchCopy') }}
        </button>
        <button
          type="button"
          class="btn btn-xs btn-danger-text"
          :disabled="selectedList.length === 0"
          @click="handleDeleteGroup(Array.from(selectedIds))"
        >
          {{ t('batchDelete') }}
        </button>
      </div>
    </section>

    <main ref="mediaListRef" class="media-list">
      <div v-if="groups.length === 0" class="empty-state">
        <svg class="empty-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
          <rect x="2" y="4" width="20" height="16" rx="2" />
          <polygon points="10 9 16 12 10 15 10 9" />
        </svg>
        <template v-if="counts.all > 0">
          <p class="empty-title">{{ t('filterEmptyTitle') }}</p>
          <p class="empty-sub">{{ t('filterEmptySub') }}</p>
          <button type="button" class="btn btn-xs btn-primary empty-reset-btn" @click="resetFilters">
            {{ t('resetFilterBtn') }}
          </button>
        </template>
        <template v-else>
          <p class="empty-title">{{ t('emptyTitle') }}</p>
          <p class="empty-sub">{{ t('emptySub') }}</p>
        </template>
      </div>

      <MediaCard
        v-for="(grp, idx) in groups"
        :key="grp.key"
        :group="grp"
        :group-index="idx"
        :total-groups="groups.length"
        :selected-id="selectedGroupItemByKey.get(grp.key) || grp.items[0].id"
        :is-checked="selectedIds.has(selectedGroupItemByKey.get(grp.key) || grp.items[0].id)"
        :is-focused="Boolean(focusedUrl && grp.items.some((x) => x.url === focusedUrl))"
        :is-pinned="pinnedKeys.has(grp.key)"
        :is-preview-open="expandedPreviewId === (selectedGroupItemByKey.get(grp.key) || grp.items[0].id)"
        :preview-blob-url="previewBlobUrls.get(selectedGroupItemByKey.get(grp.key) || grp.items[0].id)"
        :preview-hint="previewHints.get(selectedGroupItemByKey.get(grp.key) || grp.items[0].id)"
        :is-preview-partial="previewPartialIds.has(selectedGroupItemByKey.get(grp.key) || grp.items[0].id)"
        :subtitle-preview-text="subtitleTexts.get(selectedGroupItemByKey.get(grp.key) || grp.items[0].id)"
        :t="t"
        :on-toggle-check="(id, checked) => (checked ? selectedIds.add(id) : selectedIds.delete(id))"
        :on-toggle-pin="() => handleTogglePin(grp.key)"
        :on-select-variant="(key, id) => selectedGroupItemByKey.set(key, id)"
        :on-toggle-preview="handleTogglePreview"
        :on-load-full-preview="(item) => loadHlsPreview(item, true)"
        :on-locate="(item) => handleLocateMedia(item, idx)"
        :on-zoom-poster="(url, title) => { posterZoomUrl = url; posterZoomTitle = title; }"
        :on-open-m3u8="(item) => { m3u8TargetItem = item; m3u8ModalOpen = true; }"
        :on-open-variants="(group) => { variantTargetGroup = group; variantModalOpen = true; }"
        :on-download="handleDownloadSingle"
        :paired-audio-url="getPairedAudioUrl(grp)"
        :mux-progress="muxProgress"
        :on-mux-pair-download="handleMuxPairDownload"
        :on-export-mse="handleExportMse"
        :on-to-srt="handleToSrt"
        :on-open-qr="(item) => { qrTargetUrl = item.url; qrTargetTitle = item.filename || item.url; qrModalOpen = true; }"
        :on-ignore-host="handleIgnoreMediaHost"
        :on-delete-group="handleDeleteGroup"
        :on-rename="handleRename"
        :on-screenshot="handleScreenshot"
      />
    </main>

    <div class="toast" :class="{ show: toastVisible }">{{ toastMsg }}</div>

    <M3u8Modal
      :open="m3u8ModalOpen"
      :item="m3u8TargetItem"
      :all-items="allItems"
      :auto-remux-to-mp4="settings.targetContainer !== 'original' && settings.autoRemuxToMp4 !== false"
      :t="t"
      :ensure-referer-rule="ensureRefererRule"
      :resolve-group-audio-uri="resolveGroupAudioUri"
      :resolve-download-filename="resolveDownloadFilename"
      :save-blob-to-disk="saveBlobToDisk"
      :copy-text="copyText"
      :on-queue-add="addActiveTask"
      :on-queue-update="updateActiveTask"
      :on-queue-complete="markTaskCompleted"
      :on-queue-remove="removeActiveTask"
      @close="m3u8ModalOpen = false"
      @success="notifySuccess"
      @error="(m) => { playErrorSound(); showToast(m); }"
    />

    <VariantModal
      :open="variantModalOpen"
      :group="variantTargetGroup"
      :paired-audio-url="variantTargetGroup ? getPairedAudioUrl(variantTargetGroup) : ''"
      :default-transcode-h264="Boolean(settings.transcodeToH264)"
      :mux-progress="muxProgress"
      :t="t"
      :on-download="handleDownloadSingle"
      :on-mux-pair-download="handleMuxPairDownload"
      :on-open-m3u8="(item) => { m3u8TargetItem = item; m3u8ModalOpen = true; }"
      @close="variantModalOpen = false"
    />

    <MuxModal
      :open="muxModalOpen"
      :items="allItems"
      :preselect-video-id="muxPreVideoId"
      :preselect-audio-id="muxPreAudioId"
      :default-transcode-h264="Boolean(settings.transcodeToH264)"
      :t="t"
      :ensure-referer-rule="ensureRefererRule"
      :save-blob-to-disk="saveBlobToDisk"
      @close="muxModalOpen = false"
      @success="notifySuccess"
      @error="(m) => { playErrorSound(); showToast(m); }"
    />

    <SettingsModal
      :open="settingsModalOpen"
      :settings="settings"
      :t="t"
      @close="settingsModalOpen = false"
      @save="handleSaveSettings"
    />

    <QrModal
      :open="qrModalOpen"
      :url="qrTargetUrl"
      :title="qrTargetTitle"
      :t="t"
      @close="qrModalOpen = false"
    />

    <HistoryModal
      :open="historyModalOpen"
      :history="historyItems"
      :t="t"
      @close="historyModalOpen = false"
      @clear="handleClearHistory"
      @download="handleDownloadSingle"
      @open-m3u8="(item) => { m3u8TargetItem = item; m3u8ModalOpen = true; }"
      @open-qr="(item) => { qrTargetUrl = item.url; qrTargetTitle = item.filename || item.url; qrModalOpen = true; }"
    />

    <ImageExportModal
      :open="imageExportModalOpen"
      :tab-id="activeTabId"
      :t="t"
      :ensure-referer-rule="ensureRefererRule"
      @close="imageExportModalOpen = false"
      @success="notifySuccess"
      @error="(m) => { playErrorSound(); showToast(m); }"
    />

    <DownloadsModal
      :open="downloadsModalOpen"
      :active-tasks="activeTasks"
      :completed-tasks="completedTasks"
      :t="t"
      :on-toggle-pause="togglePauseTask"
      :on-cancel-active="cancelActiveTask"
      :on-rename-completed="renameCompletedTask"
      :on-remove-completed="removeCompletedTask"
      :on-clear-completed="clearCompletedTasks"
      @close="downloadsModalOpen = false"
    />

    <div
      v-if="posterZoomUrl"
      class="poster-zoom-backdrop"
      @click="posterZoomUrl = ''"
    >
      <div class="poster-zoom-card" @click.stop>
        <img :src="posterZoomUrl" alt="" class="poster-zoom-img" referrerpolicy="no-referrer" />
        <div class="poster-zoom-caption">{{ posterZoomTitle }}</div>
      </div>
    </div>
  </div>
</template>
