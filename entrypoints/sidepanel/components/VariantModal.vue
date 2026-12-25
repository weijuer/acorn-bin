<script setup lang="ts">
import { ref, toRef } from 'vue';
import {
  buildCurlCommand,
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
  t: (key: string, vars?: Record<string, string | number>) => string;
  onDownload: (item: MediaItem) => Promise<void>;
  onMuxPairDownload: (videoItem: MediaItem, audioUrl: string) => Promise<void>;
  onCopyCurl?: (cmd: string) => Promise<void>;
}>();

const emit = defineEmits<{ close: [] }>();
const dialogRef = ref<HTMLDialogElement | null>(null);
const busyId = ref('');

useModalDialog(dialogRef, toRef(props, 'open'), () => emit('close'));

function variantTitle(v: MediaItem): string {
  const res = v.resolution || extractResolutionFromUrl(v.url);
  if (res) return formatResolutionLabel(res);
  return v.filename || (v.ext || v.category).toUpperCase();
}

async function handleAction(v: MediaItem, mux: boolean) {
  busyId.value = v.id;
  try {
    if (mux && props.pairedAudioUrl) {
      await props.onMuxPairDownload(v, props.pairedAudioUrl);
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
      <p class="muted">{{ t('variantModalDesc', { count: group?.items.length || 0 }) }}</p>
      <div v-for="v in group?.items || []" :key="v.id" class="variant-item">
        <div style="min-width: 0; flex: 1">
          <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
            <strong>{{ variantTitle(v) }}</strong>
            <span
              v-if="extractCodecHint(v)"
              class="badge"
              :class="extractCodecHint(v) === 'H264' ? 'badge-codec-h264' : 'badge-codec-other'"
            >
              {{ extractCodecHint(v) }}
            </span>
          </div>
          <div class="muted" style="font-size: 11px">
            {{ (v.ext || v.category).toUpperCase() }}
            · {{ v.size > 0 ? formatBytes(v.size) : t('sizeUnknown') }}
          </div>
        </div>
        <div style="display: flex; gap: 5px; flex-shrink: 0">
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
          <button
            v-if="onCopyCurl && !v.isBlob && v.url.startsWith('http')"
            type="button"
            class="btn btn-xs"
            @click="onCopyCurl(buildCurlCommand(v.url, v.referer, v.filename))"
          >
            curl
          </button>
        </div>
      </div>
    </div>
  </dialog>
</template>
