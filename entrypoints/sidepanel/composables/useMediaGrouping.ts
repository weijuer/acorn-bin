import { computed, type Ref } from 'vue';
import {
  countMediaGroups,
  deduplicateBlobAgainstRealStreams,
  extractCodecHint,
  extractResolutionFromUrl,
  findPairedAudioUrl,
  getMediaGroupKey
} from '../../../utils/media';
import type { MediaGroup, MediaItem, MediaSettings } from '../../../utils/types';

export type CategoryFilter = 'all' | 'pinned' | 'video' | 'audio' | 'stream' | 'subtitle';

export function getResolutionScore(item: MediaItem): number {
  const res = item.resolution || extractResolutionFromUrl(item.url);
  if (!res) return 0;
  const wh = res.match(/^(\d+)x(\d+)$/i);
  if (wh) return Math.min(parseInt(wh[1], 10), parseInt(wh[2], 10));
  const p = res.match(/^(\d+)p$/i);
  if (p) return parseInt(p[1], 10);
  return 0;
}

export function isMasterM3u8Item(item: MediaItem): boolean {
  return (
    item.ext === 'm3u8' &&
    !item.resolution &&
    !extractResolutionFromUrl(item.url) &&
    item.category !== 'audio' &&
    !/mp4a|\/aud\//i.test(item.url)
  );
}

function getCodecPreferenceScore(item: MediaItem): number {
  const codec = extractCodecHint(item);
  if (codec === 'H264') return 4;
  if (codec === 'HEVC') return 3;
  if (codec === 'VP9') return 2;
  if (codec === 'AV1') return 1;
  return 0;
}

export function useMediaGrouping(options: {
  allItems: Ref<MediaItem[]>;
  settings: Ref<MediaSettings>;
  categoryFilter: Ref<CategoryFilter>;
  searchQuery: Ref<string>;
  sortOrder: Ref<'asc' | 'desc'>;
  pinnedKeys: Ref<Set<string>>;
  selectedGroupItemByKey: Map<string, string>;
  previewAudioBlobUrls: Map<string, string>;
}) {
  const {
    allItems,
    settings,
    categoryFilter,
    searchQuery,
    sortOrder,
    pinnedKeys,
    selectedGroupItemByKey,
    previewAudioBlobUrls
  } = options;

  const baseVisibleItems = computed(() => {
    const hideSeg = Boolean(settings.value.hideSegments);
    const list = deduplicateBlobAgainstRealStreams(allItems.value, hideSeg);
    // Defense-in-depth: never let more than one item display the "Playing" badge simultaneously
    let winnerId = '';
    let winnerTs = -1;
    for (const item of list) {
      if (item.isPlaying && (item.timestamp || 0) >= winnerTs) {
        winnerId = item.id;
        winnerTs = item.timestamp || 0;
      }
    }
    if (winnerId && list.filter((x) => x.isPlaying).length > 1) {
      return list.map((item) => (item.isPlaying && item.id !== winnerId ? { ...item, isPlaying: false } : item));
    }
    return list;
  });

  const counts = computed(() => countMediaGroups(baseVisibleItems.value, Boolean(settings.value.hideSegments)));

  const pinnedCount = computed(() => {
    const pinned = pinnedKeys.value;
    if (!pinned.size) return 0;
    const matched = new Set<string>();
    for (const item of baseVisibleItems.value) {
      const key = getMediaGroupKey(item);
      if (pinned.has(key)) matched.add(key);
    }
    return matched.size;
  });

  const pairedAudioUrlSet = computed(() => {
    const set = new Set<string>();
    for (const item of baseVisibleItems.value) {
      if (item.category !== 'video' || item.isBlob || item.ext === 'm3u8') continue;
      const aUrl = findPairedAudioUrl(item, baseVisibleItems.value);
      if (aUrl) set.add(aUrl);
    }
    return set;
  });

  const filteredItems = computed(() => {
    const q = searchQuery.value.trim().toLowerCase();
    const pairedSet = pairedAudioUrlSet.value;
    return baseVisibleItems.value.filter((item) => {
      if (categoryFilter.value === 'all' && item.category === 'audio' && pairedSet.has(item.url)) {
        return false;
      }
      if (categoryFilter.value === 'pinned') {
        if (!pinnedKeys.value.has(getMediaGroupKey(item))) return false;
      } else if (categoryFilter.value !== 'all') {
        if (item.category !== categoryFilter.value) return false;
      }
      if (q) {
        const hay = `${item.filename} ${item.url} ${item.ext} ${item.mime}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  });

  const groups = computed<MediaGroup[]>(() => {
    const list: MediaGroup[] = [];
    const map = new Map<string, MediaGroup>();
    for (const item of filteredItems.value) {
      const key = getMediaGroupKey(item);
      let grp = map.get(key);
      if (!grp) {
        grp = { key, items: [], firstSeen: item.timestamp || 0, lastSeen: item.timestamp || 0 };
        map.set(key, grp);
        list.push(grp);
      }
      grp.items.push(item);
      if ((item.timestamp || 0) < grp.firstSeen) grp.firstSeen = item.timestamp || 0;
      if ((item.timestamp || 0) > grp.lastSeen) grp.lastSeen = item.timestamp || 0;
    }

    for (const grp of list) {
      grp.items.sort((a, b) => {
        const aMaster = isMasterM3u8Item(a) ? 1 : 0;
        const bMaster = isMasterM3u8Item(b) ? 1 : 0;
        if (aMaster !== bMaster) return bMaster - aMaster;
        const aM3u8 = a.ext === 'm3u8' ? 1 : 0;
        const bM3u8 = b.ext === 'm3u8' ? 1 : 0;
        if (aM3u8 !== bM3u8) return bM3u8 - aM3u8;
        if (Boolean(a.isPlaying) !== Boolean(b.isPlaying)) return a.isPlaying ? -1 : 1;
        const scoreDiff = getResolutionScore(b) - getResolutionScore(a);
        if (scoreDiff !== 0) return scoreDiff;
        const codecDiff = getCodecPreferenceScore(b) - getCodecPreferenceScore(a);
        if (codecDiff !== 0) return codecDiff;
        return (b.size || 0) - (a.size || 0);
      });
    }

    const getGroupDomOrder = (g: MediaGroup): number => {
      let minOrder = Number.POSITIVE_INFINITY;
      for (const x of g.items) {
        if (typeof x.domOrder === 'number' && x.domOrder < minOrder) {
          minOrder = x.domOrder;
        }
      }
      return minOrder;
    };

    list.sort((a, b) => {
      if (sortOrder.value === 'asc') {
        const aDom = getGroupDomOrder(a);
        const bDom = getGroupDomOrder(b);
        if (aDom !== bDom) {
          if (Number.isFinite(aDom) && Number.isFinite(bDom)) return aDom - bDom;
          if (Number.isFinite(aDom)) return -1;
          if (Number.isFinite(bDom)) return 1;
        }
        return a.firstSeen - b.firstSeen;
      }
      return b.lastSeen - a.lastSeen;
    });

    return list;
  });

  function getPairedAudioUrl(group: MediaGroup): string {
    const selId = selectedGroupItemByKey.get(group.key) || group.items[0]?.id;
    const item = group.items.find((x) => x.id === selId) || group.items[0];
    if (!item || item.category !== 'video' || item.isBlob) return '';
    if (item.ext === 'm3u8') return previewAudioBlobUrls.get(item.id) || '';
    return findPairedAudioUrl(item, allItems.value);
  }

  return {
    counts,
    pinnedCount,
    filteredItems,
    groups,
    getPairedAudioUrl
  };
}
