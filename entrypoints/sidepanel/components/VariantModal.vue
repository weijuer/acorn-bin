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
  t: (key: string, vars?: Record<string, string | number>) => string;
  onDownload: (item: MediaItem) => Promise<void>;
  onMuxPairDownload: (videoItem: MediaItem, audioUrl: string, options?: { transcodeToH264?: boolean }) => Promise<void>;
  onOpenM3u8?: (item: MediaItem) => void;
}>();

const emit = defineEmits<{ close: [] }>();
const dialogRef = ref<HTMLDialogElement | null>(null);
const busyId = ref('');
const transcodeH264 = ref(Boolean(props.defaultTranscodeH264));

watch(
  () => [props.open, props.defaultTranscodeH264] as const,
  ([isOpen, def]) => {
    if (isOpen) transcodeH264.value = Boolean(def);
  }
);

useModalDialog(dialogRef, toRef(props, 'open'), () => emit('close'));

const visibleVariants = computed<MediaItem[]>(() => {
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
    if (mux && props.pairedAudioUrl) {
      await props.onMuxPairDownload(v, props.pairedAudioUrl, { transcodeToH264: transcodeH264.value });
    } else {
      await props.onDownload(v);
    }
    emit('close');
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
      <p class="muted">{{ t('variantModalDesc', { count: visibleVariants.length }) }}</p>
      <label v-if="pairedAudioUrl" class="setting-row" style="padding: 6px 0 10px; font-size: 12px">
        <span>{{ t('transcodeH264Label') }}</span>
        <span class="switch">
          <input v-model="transcodeH264" type="checkbox" role="switch" switch />
          <span class="slider"></span>
        </span>
      </label>
      <div v-for="v in visibleVariants" :key="v.id" class="variant-item">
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
            @click="handleAction(v, false)"
          >
            {{ t('parseDownload') }}
          </button>
          <template v-else>
            <button
              v-if="pairedAudioUrl && !v.isBlob"
              type="button"
              class="btn btn-xs btn-primary"
              :disabled="busyId === v.id"
              @click="handleAction(v, true)"
            >
              {{ busyId === v.id ? '...' : t('muxDownloadBtn') }}
            </button>
            <button
              type="button"
              class="btn btn-xs"
              :class="{ 'btn-primary': !pairedAudioUrl }"
              :disabled="busyId === v.id"
              @click="handleAction(v, false)"
            >
              {{ busyId === v.id ? '...' : t('download') }}
            </button>
          </template>
        </div>
      </div>
    </div>
  </dialog>
</template>
