<script setup lang="ts">
import { computed, ref, toRef, watch } from 'vue';
import {
  extractCodecHint,
  extractResolutionFromUrl,
  formatBytes,
  formatResolutionLabel
} from '../../../utils/media';
import type { MediaGroup, MediaItem } from '../../../utils/types';
import { useModalDialog } from '../composables/useDialog';

const props = defineProps<{
  open: boolean;
  group: MediaGroup | null;
  pairedAudioUrl?: string;
  defaultTranscodeH264?: boolean;
  muxProgress?: { active: boolean; videoId: string; pct: number; text: string };
  t: (key: string, vars?: Record<string, string | number>) => string;
  onDownload: (item: MediaItem, options?: { customFilename?: string }) => Promise<void>;
  onMuxPairDownload: (
    videoItem: MediaItem,
    audioUrl: string,
    options?: { transcodeToH264?: boolean; customFilename?: string }
  ) => Promise<void>;
  onOpenM3u8?: (item: MediaItem) => void;
}>();

const emit = defineEmits<{ close: [] }>();
const dialogRef = ref<HTMLDialogElement | null>(null);
const busyId = ref('');
const customFilename = ref('');
const showUnparsedChunks = ref(false);
const transcodeH264 = ref(Boolean(props.defaultTranscodeH264));

watch(
  () => [props.open, props.defaultTranscodeH264] as const,
  ([isOpen, def]) => {
    if (isOpen) {
      customFilename.value = '';
      transcodeH264.value = Boolean(def);
      showUnparsedChunks.value = false;
    }
  }
);

useModalDialog(dialogRef, toRef(props, 'open'), () => emit('close'));

const dedupedVariants = computed<MediaItem[]>(() => {
  const raw = props.group?.items || [];
  if (!raw.length) return [];
  // If the group contains HLS playlists (.m3u8), hide raw .m4s fragment chunks
  // which are partial byte segments of those same streams.
  const hasM3u8 = raw.some((x) => x.ext === 'm3u8');
  const filtered = hasM3u8 ? raw.filter((x) => x.ext !== 'm4s') : raw;
  // Deduplicate identical (resolution + codec + ext) entries, keeping the best size/newest item.
  const bestByKey = new Map<string, MediaItem>();
  for (const item of filtered) {
    const res = item.resolution || extractResolutionFromUrl(item.url) || '';
    const codec = extractCodecHint(item) || '';
    const key = res ? `${item.ext}|${res}|${codec}` : item.url;
    const prev = bestByKey.get(key);
    if (!prev || (item.size || 0) > (prev.size || 0)) {
      bestByKey.set(key, item);
    }
  }
  return Array.from(bestByKey.values());
});

const splitVariants = computed(() => {
  const all = dedupedVariants.value;
  const primary: MediaItem[] = [];
  const unparsedChunks: MediaItem[] = [];
  const hasResolved = all.some(
    (x) => Boolean(x.resolution || extractResolutionFromUrl(x.url) || extractCodecHint(x) || (x.size || 0) >= 2 * 1024 * 1024)
  );
  for (const item of all) {
    const isUnknownSmallM4s =
      hasResolved &&
      item.ext === 'm4s' &&
      !item.resolution &&
      !extractResolutionFromUrl(item.url) &&
      !extractCodecHint(item) &&
      (item.size || 0) < 2 * 1024 * 1024;
    if (isUnknownSmallM4s) unparsedChunks.push(item);
    else primary.push(item);
  }
  return { primary, unparsedChunks };
});

const visibleVariants = computed<MediaItem[]>(() =>
  showUnparsedChunks.value
    ? [...splitVariants.value.primary, ...splitVariants.value.unparsedChunks]
    : splitVariants.value.primary
);

function isRowMuxing(v: MediaItem): boolean {
  return Boolean(props.muxProgress?.active && props.muxProgress.videoId === v.id);
}

function isAnyBusy(): boolean {
  return Boolean(busyId.value || props.muxProgress?.active);
}

function muxBtnLabel(v: MediaItem): string {
  if (isRowMuxing(v)) {
    const pct = Math.round(props.muxProgress?.pct || 0);
    return pct > 0 && pct < 100 ? `${pct}%` : pct >= 100 ? '100%' : '...';
  }
  if (busyId.value === v.id) return '...';
  return props.t('muxDownloadBtn');
}

function variantTitle(v: MediaItem): string {
  const res = v.resolution || extractResolutionFromUrl(v.url);
  if (res) return formatResolutionLabel(res);
  return v.filename || (v.ext || v.category).toUpperCase();
}

async function handleAction(v: MediaItem, mux: boolean) {
  if (v.ext === 'm3u8' && props.onOpenM3u8) {
    emit('close');
    props.onOpenM3u8(v);
    return;
  }
  busyId.value = v.id;
  try {
    const customName = customFilename.value.trim() || undefined;
    if (mux && props.pairedAudioUrl) {
      await props.onMuxPairDownload(v, props.pairedAudioUrl, {
        transcodeToH264: transcodeH264.value,
        customFilename: customName
      });
    } else {
      await props.onDownload(v, customName ? { customFilename: customName } : undefined);
      emit('close');
    }
  } finally {
    busyId.value = '';
  }
}
</script>

<template>
  <dialog ref="dialogRef" class="modal-dialog" closedby="any" aria-labelledby="variant-dialog-title">
    <div class="modal-header">
      <h1 id="variant-dialog-title">{{ t('variantModalTitle') }}</h1>
      <button type="button" class="btn btn-icon" aria-label="Close" @click="emit('close')">&times;</button>
    </div>
    <div class="modal-body">
      <p class="muted" style="flex-shrink: 0">{{ t('variantModalDesc', { count: visibleVariants.length }) }}</p>

      <label v-if="pairedAudioUrl" class="setting-row" style="padding: 6px 0 8px; font-size: 12px; flex-shrink: 0">
        <span>{{ t('transcodeH264Label') }}</span>
        <span class="switch">
          <input v-model="transcodeH264" type="checkbox" role="switch" switch />
          <span class="slider"></span>
        </span>
      </label>

      <div class="setting-field" style="flex-shrink: 0">
        <label for="variantCustomName">{{ t('customFilenameLabel') }}</label>
        <input
          id="variantCustomName"
          v-model="customFilename"
          type="text"
          class="input"
          :disabled="isAnyBusy()"
          :placeholder="t('customFilenamePh')"
        />
      </div>

      <div v-if="muxProgress?.active" class="mux-progress-panel">
        <div class="mux-progress-meta">
          <span>{{ muxProgress.text }}</span>
          <span class="mux-progress-pct">{{ Math.round(muxProgress.pct) }}%</span>
        </div>
        <div class="progress-bar">
          <div class="progress-fill" :style="{ width: `${Math.min(100, Math.max(2, muxProgress.pct))}%` }" />
        </div>
      </div>

      <div v-for="v in visibleVariants" :key="v.id" class="variant-item">
        <div class="variant-item-row">
          <div style="min-width: 0; flex: 1; overflow: hidden">
            <div style="display: flex; align-items: center; gap: 6px; min-width: 0">
              <strong class="variant-title" :title="variantTitle(v)">{{ variantTitle(v) }}</strong>
              <span
                v-if="extractCodecHint(v)"
                class="badge"
                style="flex-shrink: 0"
                :class="extractCodecHint(v) === 'H264' ? 'badge-codec-h264' : 'badge-codec-other'"
              >
                {{ extractCodecHint(v) }}
              </span>
            </div>
            <div class="muted" style="font-size: 11px">
              {{ (v.ext || v.category).toUpperCase() }}
              · {{ v.ext === 'm3u8' ? t('sizeOnParse') : (v.size >= 4096 ? formatBytes(v.size) : t('sizeUnknown')) }}
            </div>
          </div>
          <div style="display: flex; gap: 5px; flex-shrink: 0">
            <button
              v-if="v.ext === 'm3u8' && onOpenM3u8"
              type="button"
              class="btn btn-xs btn-primary"
              :disabled="isAnyBusy()"
              @click="handleAction(v, false)"
            >
              {{ t('parseDownload') }}
            </button>
            <template v-else>
              <button
                v-if="pairedAudioUrl && !v.isBlob"
                type="button"
                class="btn btn-xs btn-primary"
                :disabled="isAnyBusy()"
                @click="handleAction(v, true)"
              >
                {{ muxBtnLabel(v) }}
              </button>
              <button
                type="button"
                class="btn btn-xs"
                :class="{ 'btn-primary': !pairedAudioUrl }"
                :disabled="isAnyBusy()"
                @click="handleAction(v, false)"
              >
                {{ busyId === v.id && !isRowMuxing(v) ? '...' : t('download') }}
              </button>
            </template>
          </div>
        </div>
      </div>

      <button
        v-if="splitVariants.unparsedChunks.length > 0"
        type="button"
        class="btn btn-xs variant-extra-toggle"
        @click="showUnparsedChunks = !showUnparsedChunks"
      >
        {{
          showUnparsedChunks
            ? `收起未识别分片 (${splitVariants.unparsedChunks.length})`
            : `显示其余未识别 M4S 分片 (${splitVariants.unparsedChunks.length})`
        }}
      </button>
    </div>
  </dialog>
</template>
