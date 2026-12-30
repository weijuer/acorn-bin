<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  extractCodecHint,
  extractResolutionFromUrl,
  formatBytes,
  formatDuration,
  formatResolutionLabel
} from '../../../utils/media';
import type { MediaGroup, MediaItem } from '../../../utils/types';
import { isMasterM3u8Item } from '../composables/useMediaGrouping';

const props = defineProps<{
  group: MediaGroup;
  groupIndex: number;
  totalGroups: number;
  selectedId: string;
  isChecked: boolean;
  isFocused: boolean;
  isPinned?: boolean;
  isPreviewOpen: boolean;
  previewBlobUrl?: string;
  previewHint?: string;
  isPreviewPartial?: boolean;
  subtitlePreviewText?: string;
  t: (key: string) => string;
  onToggleCheck: (id: string, checked: boolean) => void;
  onTogglePin?: () => void;
  onSelectVariant?: (groupKey: string, itemId: string) => void;
  onTogglePreview: (item: MediaItem) => void;
  onLoadFullPreview?: (item: MediaItem) => Promise<void>;
  onLocate?: (item: MediaItem) => Promise<void>;
  onZoomPoster?: (posterUrl: string, title: string) => void;
  onOpenM3u8: (item: MediaItem) => void;
  onOpenVariants?: (group: MediaGroup) => void;
  onDownload: (item: MediaItem) => Promise<void>;
  onMuxPairDownload?: (videoItem: MediaItem, audioUrl: string) => Promise<void>;
  pairedAudioUrl?: string;
  muxProgress?: { active: boolean; videoId: string; pct: number; text: string };
  onExportMse: (item: MediaItem) => Promise<void>;
  onToSrt: (item: MediaItem) => Promise<void>;
  onOpenQr: (item: MediaItem) => void;
  onIgnoreHost?: (item: MediaItem) => void;
  onDeleteGroup: (ids: string[]) => void;
  onRename: (item: MediaItem, nextName: string) => Promise<void>;
  onScreenshot: (videoEl: HTMLVideoElement, filename: string) => void;
}>();

const item = computed(() => props.group.items.find((x) => x.id === props.selectedId) || props.group.items[0]);
const isEditingTitle = ref(false);
const editTitleValue = ref('');
const titleInputRef = ref<HTMLInputElement | null>(null);
const videoRef = ref<HTMLVideoElement | null>(null);
const pairedAudioRef = ref<HTMLAudioElement | null>(null);
const posterBroken = ref(false);
const capturedThumb = ref('');
const effectivePoster = computed(() => (!posterBroken.value && item.value.poster) || capturedThumb.value || '');
const busy = ref(false);
const speed = ref(1.0);
const speeds = [1, 1.5, 2, 0.5];

const isMasterM3u8 = computed(() => isMasterM3u8Item(item.value));
const groupMasterM3u8 = computed(() => props.group.items.find((x) => isMasterM3u8Item(x)) || null);
const isGroupPlaying = computed(() => props.group.items.some((x) => x.isPlaying));

const displayTitle = computed(() => {
  const it = item.value;
  const prefix = props.totalGroups > 1 ? `#${props.groupIndex + 1} · ` : '';
  if (it.filename && !/^(media|video|audio)_?\d*\./i.test(it.filename)) return `${prefix}${it.filename}`;
  const res = it.resolution || extractResolutionFromUrl(it.url);
  if (res) return `${prefix}${formatResolutionLabel(res)}`;
  if (isMasterM3u8.value) {
    const idMatch = it.url.match(/\/(?:amplify_video|ext_tw_video)\/(\d{6,})/);
    const shortId = idMatch ? ` · …${idMatch[1].slice(-6)}` : '';
    return `${prefix}${props.t('titleAdaptiveHls')}${shortId}`;
  }
  if (it.filename) return `${prefix}${it.filename}`;
  if (it.category === 'audio' || /mp4a|audio/i.test(it.url)) return `${prefix}${props.t('titleAudioStream')}`;
  if (it.ext === 'm3u8') return `${prefix}${props.t('titleHlsStream')}`;
  return `${prefix}${props.t('titleUntitledMedia')}`;
});

const metaInfo = computed(() => {
  const it = item.value;
  const parts: string[] = [];
  const res = it.resolution || extractResolutionFromUrl(it.url);
  if (res) {
    // Compact resolution tier (e.g. "1080P") so duration never gets truncated
    const compactRes = formatResolutionLabel(res).split(' · ')[0];
    parts.push(compactRes);
  }
  if (it.duration && it.duration > 0) parts.push(formatDuration(it.duration));
  try {
    const host = new URL(it.url).hostname;
    if (host && parts.length < 2) parts.push(host);
  } catch {
    // ignore
  }
  return parts.join(' · ') || '—';
});

const metaTitle = computed(() => {
  const it = item.value;
  const parts: string[] = [];
  const res = it.resolution || extractResolutionFromUrl(it.url);
  if (res) parts.push(formatResolutionLabel(res));
  if (it.duration && it.duration > 0) parts.push(formatDuration(it.duration));
  try {
    const host = new URL(it.url).hostname;
    if (host) parts.push(host);
  } catch {
    // ignore
  }
  return parts.join(' · ') || '';
});

const sizeBadgeText = computed(() => {
  const it = item.value;
  if (it.ext === 'm3u8' || (it.ext === 'm4s' && props.group.items.length > 1)) {
    return props.t('sizeOnParse');
  }
  if (it.size >= 4096) return formatBytes(it.size);
  return props.t('sizeUnknown');
});

function startRename() {
  editTitleValue.value = item.value.filename || displayTitle.value;
  isEditingTitle.value = true;
  setTimeout(() => {
    titleInputRef.value?.focus();
    titleInputRef.value?.select();
  }, 0);
}

async function commitRename() {
  if (!isEditingTitle.value) return;
  const next = editTitleValue.value.trim();
  isEditingTitle.value = false;
  if (next && next !== item.value.filename) {
    await props.onRename(item.value, next);
  }
}

async function handlePrimaryDownload() {
  busy.value = true;
  try {
    if (item.value.isBlob) await props.onExportMse(item.value);
    else await props.onDownload(item.value);
  } finally {
    busy.value = false;
  }
}

const isCardMuxing = computed(() =>
  Boolean(props.muxProgress?.active && props.muxProgress.videoId === item.value.id)
);

const muxCardBtnText = computed(() => {
  if (isCardMuxing.value) {
    const pct = Math.round(props.muxProgress?.pct || 0);
    return pct > 0 && pct < 100 ? `${pct}%` : pct >= 100 ? '100%' : '...';
  }
  return busy.value ? '...' : props.t('muxDownloadBtn');
});

async function handleMuxPair() {
  if (!props.pairedAudioUrl || !props.onMuxPairDownload) return;
  busy.value = true;
  try {
    await props.onMuxPairDownload(item.value, props.pairedAudioUrl);
  } finally {
    busy.value = false;
  }
}

function syncAudioAction(action: 'play' | 'pause' | 'seek' | 'rate' | 'volume') {
  const v = videoRef.value;
  const a = pairedAudioRef.value;
  if (!v || !a) return;
  try {
    if (action === 'play') {
      if (Math.abs(a.currentTime - v.currentTime) > 0.2) a.currentTime = v.currentTime;
      a.playbackRate = v.playbackRate;
      a.muted = v.muted;
      a.volume = v.volume;
      a.play().catch(() => {});
    } else if (action === 'pause') {
      a.pause();
    } else if (action === 'seek') {
      a.currentTime = v.currentTime;
    } else if (action === 'rate') {
      a.playbackRate = v.playbackRate;
    } else if (action === 'volume') {
      a.muted = v.muted;
      a.volume = v.volume;
    }
  } catch {
    // ignore
  }
}

function cycleSpeed() {
  const idx = (speeds.indexOf(speed.value) + 1) % speeds.length;
  speed.value = speeds[idx];
  if (videoRef.value) videoRef.value.playbackRate = speed.value;
  if (pairedAudioRef.value) pairedAudioRef.value.playbackRate = speed.value;
}

const canVideoThumbFallback = computed(
  () =>
    !effectivePoster.value &&
    !item.value.isBlob &&
    !item.value.url.startsWith('blob:') &&
    item.value.category === 'video' &&
    /^(mp4|webm|mov|m4v)$/i.test(item.value.ext || '') &&
    item.value.url.startsWith('http')
);

const videoThumbFailed = ref(false);

const canInlinePreview = computed(() => !item.value.isBlob && item.value.ext !== 'mpd');

function tryCapturePreviewFrame() {
  if (effectivePoster.value) return;
  const v = videoRef.value;
  if (!v || v.readyState < 2 || !v.videoWidth || !v.videoHeight) return;
  try {
    const maxW = 200;
    const scale = Math.min(1, maxW / v.videoWidth);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(v.videoWidth * scale));
    c.height = Math.max(1, Math.round(v.videoHeight * scale));
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(v, 0, 0, c.width, c.height);
    // Reject solid black / un-decoded initial frames so we retry on next event
    try {
      const sample = ctx.getImageData(0, 0, c.width, c.height).data;
      let lumSum = 0;
      let count = 0;
      const step = Math.max(4, Math.floor(sample.length / 64) * 4);
      for (let i = 0; i < sample.length; i += step) {
        lumSum += sample[i] + sample[i + 1] + sample[i + 2];
        count += 3;
      }
      if (count > 0 && lumSum / count < 8) return;
    } catch {
      // ignore getImageData security errors
    }
    const dataUrl = c.toDataURL('image/jpeg', 0.65);
    if (dataUrl && dataUrl.length > 64) capturedThumb.value = dataUrl;
  } catch {
    // ignore cross-origin tainted canvas
  }
}

function handleThumbClick() {
  if (canInlinePreview.value) {
    props.onTogglePreview(item.value);
  } else if (effectivePoster.value && props.onZoomPoster) {
    props.onZoomPoster(effectivePoster.value, displayTitle.value);
  }
}

watch(
  () => item.value?.id,
  () => {
    posterBroken.value = false;
    capturedThumb.value = '';
    videoThumbFailed.value = false;
  }
);

watch(
  () => item.value?.poster,
  () => {
    posterBroken.value = false;
  }
);

watch(
  () => props.isPreviewOpen,
  (open) => {
    if (!open) {
      try {
        videoRef.value?.pause();
        pairedAudioRef.value?.pause();
      } catch {
        // ignore
      }
    }
  }
);
</script>

<template>
  <div
    class="card"
    :class="{ 'is-focused': isFocused, 'is-pinned': isPinned }"
    :data-focused="isFocused ? 'true' : undefined"
  >
    <div class="card-top">
      <input
        type="checkbox"
        class="card-checkbox"
        :checked="isChecked"
        @change="onToggleCheck(item.id, ($event.target as HTMLInputElement).checked)"
      />
      <div
        class="card-thumb"
        :class="{
          'has-poster': Boolean(effectivePoster),
          'is-playable': canInlinePreview,
          'is-playing-preview': isPreviewOpen
        }"
        :title="canInlinePreview ? (isPreviewOpen ? t('collapse') : t('preview')) : displayTitle"
        @click="handleThumbClick"
      >
        <img
          v-if="effectivePoster"
          :src="effectivePoster"
          alt=""
          class="card-thumb-img"
          referrerpolicy="no-referrer"
          @error="() => { if (!capturedThumb) posterBroken = true; else capturedThumb = ''; }"
        />
        <video
          v-else-if="canVideoThumbFallback && !videoThumbFailed"
          :src="`${item.url}#t=0.1`"
          class="card-thumb-img"
          preload="metadata"
          muted
          playsinline
          @error="videoThumbFailed = true"
        />
        <svg v-else class="card-thumb-placeholder" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <polygon points="10 9 15 12 10 15 10 9" fill="currentColor" stroke="none" />
        </svg>
        <span v-if="canInlinePreview" class="card-thumb-play" aria-hidden="true">
          <svg v-if="!isPreviewOpen" viewBox="0 0 24 24" fill="currentColor">
            <polygon points="8 5 19 12 8 19 8 5" />
          </svg>
          <svg v-else viewBox="0 0 24 24" fill="currentColor">
            <rect x="6" y="5" width="4" height="14" rx="1" />
            <rect x="14" y="5" width="4" height="14" rx="1" />
          </svg>
        </span>
      </div>
      <div class="card-main">
        <div class="card-tags-row">
          <span v-if="isGroupPlaying" class="badge badge-playing">{{ t('playing') }}</span>
          <span class="badge" :class="`badge-${item.category}`">
            {{ (item.ext || item.category).toUpperCase() }}
          </span>
          <span
            v-if="extractCodecHint(item)"
            class="badge"
            :class="extractCodecHint(item) === 'H264' ? 'badge-codec-h264' : 'badge-codec-other'"
          >
            {{ extractCodecHint(item) }}
          </span>
          <span v-if="group.items.length > 1" class="badge badge-scan">{{ group.items.length }}</span>
          <span v-if="item.source === 'contextMenu'" class="badge badge-scan">{{ t('rightClick') }}</span>
          <span
            v-if="item.isBlob || item.url.startsWith('blob:')"
            class="badge badge-blob"
            title="BLOB / MSE"
          >
            {{ t('blobBadge') }}
          </span>
          <button
            v-if="onTogglePin"
            type="button"
            class="pin-btn"
            :class="{ 'is-pinned': isPinned }"
            :title="isPinned ? t('unpinTooltip') : t('pinTooltip')"
            :aria-pressed="Boolean(isPinned)"
            @click.stop="onTogglePin()"
          >
            <svg viewBox="0 0 24 24" :fill="isPinned ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 17v5" />
              <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
            </svg>
          </button>
        </div>

        <input
          v-if="isEditingTitle"
          ref="titleInputRef"
          v-model="editTitleValue"
          type="text"
          class="input"
          style="padding: 2px 8px; font-size: 12px"
          @keydown.enter="commitRename"
          @keydown.esc="isEditingTitle = false"
          @blur="commitRename"
        />
        <div
          v-else
          class="filename card-title-ellipsis editable-title"
          :title="`${displayTitle}\n${item.url}`"
          @click="startRename"
        >
          {{ displayTitle }}
        </div>

        <div class="meta-row">
          <span class="meta-info" :title="metaTitle">{{ metaInfo }}</span>
          <span
            class="meta-size"
            :class="{ 'is-known': item.size > 0 && item.ext !== 'm3u8' && !(item.ext === 'm4s' && group.items.length > 1) }"
          >
            {{ sizeBadgeText }}
          </span>
        </div>
      </div>
    </div>

    <div class="card-actions">
      <button
        v-if="onLocate && item.category !== 'subtitle'"
        type="button"
        class="btn btn-xs"
        @click="onLocate(item)"
      >
        {{ t('locateBtn') }}
      </button>

      <button
        v-if="pairedAudioUrl && onMuxPairDownload && !item.isBlob && item.ext !== 'm3u8'"
        type="button"
        class="btn btn-xs btn-primary"
        :disabled="busy || isCardMuxing"
        @click="handleMuxPair"
      >
        {{ muxCardBtnText }}
      </button>

      <button
        v-if="item.ext === 'm3u8' || groupMasterM3u8"
        type="button"
        class="btn btn-xs btn-primary"
        :title="t('parseDownloadTooltip')"
        @click="onOpenM3u8(item.ext === 'm3u8' ? item : groupMasterM3u8!)"
      >
        {{ t('parseDownload') }}
      </button>
      <button
        v-else-if="group.items.length > 1 && onOpenVariants"
        type="button"
        class="btn btn-xs btn-primary"
        :title="t('parseDownloadTooltip')"
        @click="onOpenVariants(group)"
      >
        {{ t('parseDownload') }}
      </button>
      <button
        v-else
        type="button"
        class="btn btn-xs"
        :class="{ 'btn-primary': !pairedAudioUrl }"
        :title="t('downloadTooltip')"
        :disabled="busy"
        @click="handlePrimaryDownload"
      >
        {{ busy ? '...' : item.isBlob ? t('exportMse') : t('download') }}
      </button>

      <button
        v-if="item.category === 'subtitle' && item.ext === 'vtt'"
        type="button"
        class="btn btn-xs"
        @click="onToSrt(item)"
      >
        {{ t('toSrt') }}
      </button>

      <button v-if="!item.isBlob" type="button" class="btn btn-xs" @click="onOpenQr(item)">
        {{ t('qrBtn') }}
      </button>

      <button
        v-if="onIgnoreHost && !item.isBlob && item.url.startsWith('http')"
        type="button"
        class="btn btn-xs"
        :title="t('ignoreHostTooltip')"
        @click="onIgnoreHost(item)"
      >
        {{ t('ignoreHostBtn') }}
      </button>

      <button
        type="button"
        class="btn btn-xs btn-danger-text"
        @click="onDeleteGroup(group.items.map((x) => x.id))"
      >
        {{ group.items.length > 1 ? t('deleteGroup') : t('deleteItem') }}
      </button>
    </div>

    <div v-if="isCardMuxing && muxProgress" class="mux-progress-panel">
      <div class="mux-progress-meta">
        <span>{{ muxProgress.text }}</span>
        <span class="mux-progress-pct">{{ Math.round(muxProgress.pct) }}%</span>
      </div>
      <div class="progress-bar">
        <div class="progress-fill" :style="{ width: `${Math.min(100, Math.max(2, muxProgress.pct))}%` }" />
      </div>
    </div>

    <div v-if="isPreviewOpen" class="preview-box">
      <pre v-if="item.category === 'subtitle'" class="subtitle-preview">{{ subtitlePreviewText || '...' }}</pre>
      <template v-else>
        <audio v-if="item.category === 'audio'" controls :src="item.url" />
        <template v-else>
          <video
            ref="videoRef"
            controls
            crossorigin="anonymous"
            :src="item.ext === 'm3u8' ? previewBlobUrl || '' : item.url"
            @loadeddata="tryCapturePreviewFrame"
            @canplay="tryCapturePreviewFrame"
            @play="() => { syncAudioAction('play'); tryCapturePreviewFrame(); }"
            @pause="syncAudioAction('pause')"
            @seeked="() => { syncAudioAction('seek'); tryCapturePreviewFrame(); }"
            @ratechange="syncAudioAction('rate')"
            @volumechange="syncAudioAction('volume')"
          />
          <audio v-if="pairedAudioUrl" ref="pairedAudioRef" :src="pairedAudioUrl" preload="auto" style="display: none" />
          <div class="preview-toolbar">
            <span>{{ previewHint || (pairedAudioUrl ? t('previewDashAv') : 'HLS') }}</span>
            <div style="display: flex; gap: 6px">
              <button
                v-if="isPreviewPartial && onLoadFullPreview"
                type="button"
                class="btn btn-xs"
                @click="onLoadFullPreview(item)"
              >
                {{ t('previewFullBtn') }}
              </button>
              <button type="button" class="btn btn-xs" @click="cycleSpeed">{{ speed.toFixed(1) }}x</button>
              <a
                v-if="!item.isBlob && item.url.startsWith('http')"
                :href="item.url"
                target="_blank"
                rel="noopener noreferrer"
                class="btn btn-xs"
                style="text-decoration: none"
              >
                {{ t('openInTabBtn') }}
              </a>
              <button
                type="button"
                class="btn btn-xs"
                @click="videoRef && onScreenshot(videoRef, item.filename)"
              >
                {{ t('screenshotBtn') }}
              </button>
            </div>
          </div>
        </template>
      </template>
    </div>
  </div>
</template>
