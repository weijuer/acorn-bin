<script setup lang="ts">
import { computed, ref, toRef, watch } from 'vue';
import { formatBytes } from '../../../utils/media';
import { muxVideoAndAudioBuffers } from '../../../utils/muxer';
import type { MediaItem } from '../../../utils/types';
import { useModalDialog } from '../composables/useDialog';

const props = defineProps<{
  open: boolean;
  items: MediaItem[];
  preselectVideoId?: string | null;
  preselectAudioId?: string | null;
  defaultTranscodeH264?: boolean;
  t: (key: string, vars?: Record<string, string | number>) => string;
  ensureRefererRule: (url: string, referer: string) => Promise<void>;
  saveBlobToDisk: (blob: Blob, rawName: string, ext?: string) => string;
}>();

const emit = defineEmits<{
  close: [];
  success: [msg: string];
  error: [msg: string];
}>();

const dialogRef = ref<HTMLDialogElement | null>(null);
useModalDialog(dialogRef, toRef(props, 'open'), () => emit('close'));

const videos = computed(() => props.items.filter((i) => i.category === 'video' && !i.isBlob));
const audios = computed(() => props.items.filter((i) => i.category === 'audio' && !i.isBlob));

const selectedVideoId = ref('');
const selectedAudioId = ref('');
const transcodeH264 = ref(Boolean(props.defaultTranscodeH264));
const busy = ref(false);
const progressPct = ref(0);
const statusText = ref('');

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return;
    selectedVideoId.value = props.preselectVideoId || videos.value[0]?.id || '';
    selectedAudioId.value = props.preselectAudioId || audios.value[0]?.id || '';
    transcodeH264.value = Boolean(props.defaultTranscodeH264);
    busy.value = false;
    progressPct.value = 0;
    statusText.value = '';
  }
);

async function startMux() {
  const vItem = props.items.find((i) => i.id === selectedVideoId.value);
  const aItem = props.items.find((i) => i.id === selectedAudioId.value);
  if (!vItem || !aItem) return;

  busy.value = true;
  progressPct.value = 15;
  statusText.value = props.t('muxDownloading');

  try {
    await Promise.all([
      props.ensureRefererRule(vItem.url, vItem.referer),
      props.ensureRefererRule(aItem.url, aItem.referer)
    ]);
    const [vRes, aRes] = await Promise.all([
      fetch(vItem.url, { credentials: 'include' }),
      fetch(aItem.url, { credentials: 'include' })
    ]);
    if (!vRes.ok) throw new Error(props.t('muxVideoDlFail', { status: vRes.status }));
    if (!aRes.ok) throw new Error(props.t('muxAudioDlFail', { status: aRes.status }));

    progressPct.value = 45;
    const [vBuf, aBuf] = await Promise.all([vRes.arrayBuffer(), aRes.arrayBuffer()]);

    progressPct.value = 65;
    const mergedBlob = await muxVideoAndAudioBuffers(
      vBuf,
      aBuf,
      (st) => {
        statusText.value = st;
      },
      { transcodeToH264: transcodeH264.value }
    );

    progressPct.value = 100;
    const baseName = (vItem.filename || 'muxed_video').replace(/\.[^.]+$/, '');
    const saved = props.saveBlobToDisk(mergedBlob, `${baseName}_muxed.mp4`, 'mp4');
    emit('close');
    emit('success', props.t('muxDoneToast', { name: saved }));
  } catch (err) {
    statusText.value = props.t('muxFail', { msg: err instanceof Error ? err.message : props.t('unknownError') });
    emit('error', statusText.value);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <dialog ref="dialogRef" class="modal-dialog" closedby="any" aria-labelledby="mux-dialog-title">
    <div class="modal-header">
      <h1 id="mux-dialog-title">{{ t('muxTitle') }}</h1>
      <button type="button" class="btn btn-icon" aria-label="Close" @click="emit('close')">&times;</button>
    </div>
    <div class="modal-body">
      <p class="muted">{{ t('muxDesc') }}</p>
      <div class="setting-field">
        <label for="muxVideoSelect">{{ t('muxVideoLabel') }}</label>
        <select id="muxVideoSelect" v-model="selectedVideoId" class="input">
          <option v-if="videos.length === 0" value="">—</option>
          <option v-for="v in videos" :key="v.id" :value="v.id">
            [{{ (v.ext || 'mp4').toUpperCase() }}] {{ v.filename }} ({{ formatBytes(v.size) }})
          </option>
        </select>
      </div>
      <div class="setting-field">
        <label for="muxAudioSelect">{{ t('muxAudioLabel') }}</label>
        <select id="muxAudioSelect" v-model="selectedAudioId" class="input">
          <option v-if="audios.length === 0" value="">—</option>
          <option v-for="a in audios" :key="a.id" :value="a.id">
            [{{ (a.ext || 'm4a').toUpperCase() }}] {{ a.filename }} ({{ formatBytes(a.size) }})
          </option>
        </select>
      </div>
      <label class="setting-row" style="padding: 6px 0; font-size: 12px">
        <span>{{ t('transcodeH264Label') }}</span>
        <span class="switch">
          <input v-model="transcodeH264" type="checkbox" role="switch" switch />
          <span class="slider"></span>
        </span>
      </label>
      <div v-if="statusText" style="display: flex; flex-direction: column; gap: 6px">
        <div class="muted">{{ statusText }}</div>
        <div class="progress-bar"><div class="progress-fill" :style="{ width: `${progressPct}%` }" /></div>
      </div>
      <div class="modal-footer">
        <button
          type="button"
          class="btn btn-primary btn-sm"
          :disabled="busy || videos.length === 0 || audios.length === 0"
          @click="startMux"
        >
          {{ t('batchMux') }}
        </button>
      </div>
    </div>
  </dialog>
</template>
