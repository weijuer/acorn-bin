<script setup lang="ts">
import { computed, ref, toRef, watch } from 'vue';
import {
  downloadAndMergeM3U8,
  estimateM3u8Size,
  parseM3U8,
  parseTimeToSeconds,
  sliceSegmentsByTime
} from '../../../utils/m3u8';
import { buildCurlCommand, formatBytes, formatDuration, getMediaGroupKey } from '../../../utils/media';
import { muxVideoAndAudioBuffers } from '../../../utils/muxer';
import { remuxToMp4 } from '../../../utils/transmux';
import type { MediaItem, ParsedM3u8 } from '../../../utils/types';
import { useModalDialog } from '../composables/useDialog';

const props = defineProps<{
  open: boolean;
  item: MediaItem | null;
  allItems: MediaItem[];
  autoRemuxToMp4?: boolean;
  t: (key: string, vars?: Record<string, string | number>) => string;
  ensureRefererRule: (url: string, referer: string) => Promise<void>;
  resolveGroupAudioUri: (item: MediaItem) => Promise<string>;
  resolveDownloadFilename: (item: MediaItem, ext?: string) => string;
  saveBlobToDisk: (blob: Blob, rawName: string, ext?: string) => string;
  copyText: (text: string, msg: string) => Promise<void>;
  onQueueAdd?: (task: {
    id: string;
    filename: string;
    ext: string;
    kind: 'm3u8';
    status: 'downloading' | 'paused' | 'muxing';
    pct: number;
    done: number;
    total: number;
    statusText: string;
    createdAt: number;
    canPause: boolean;
    onPause?: () => void;
    onResume?: () => void;
    onCancel?: () => void;
  }) => void;
  onQueueUpdate?: (id: string, patch: Record<string, unknown>) => void;
  onQueueComplete?: (id: string, payload: { filename: string; ext: string; kind: 'm3u8'; size: number }) => void;
  onQueueRemove?: (id: string) => void;
}>();

const emit = defineEmits<{
  close: [];
  success: [msg: string];
  error: [msg: string];
}>();

const dialogRef = ref<HTMLDialogElement | null>(null);
const loading = ref(false);
const parseError = ref('');
const parsed = ref<ParsedM3u8 | null>(null);
const variantEstimates = ref<Record<number, string>>({});
const attachedAudioUri = ref('');
const manualAudioUrl = ref('');
const estSizeText = ref('');
const trimStart = ref('');
const trimEnd = ref('');
const customFilename = ref('');
const busy = ref(false);
const paused = ref(false);
const concurrency = ref(4);
const progressPct = ref(0);
const progressText = ref('');
let abortCtrl: AbortController | null = null;
let pauseAbortCtrl: AbortController | null = null;
let pauseResolvers: Array<() => void> = [];
let activeTaskId = '';

function resumeAllPaused() {
  paused.value = false;
  pauseAbortCtrl = new AbortController();
  const list = pauseResolvers;
  pauseResolvers = [];
  for (const r of list) r();
  if (activeTaskId) props.onQueueUpdate?.(activeTaskId, { status: 'downloading' });
}

function pauseNow() {
  if (!busy.value || paused.value) return;
  paused.value = true;
  pauseAbortCtrl?.abort();
  progressText.value = props.t('m3u8PausedHint');
  if (activeTaskId) {
    props.onQueueUpdate?.(activeTaskId, { status: 'paused', statusText: progressText.value });
  }
}

function waitIfPaused(): Promise<void> {
  if (!paused.value) return Promise.resolve();
  return new Promise((resolve) => {
    pauseResolvers.push(resolve);
  });
}

function togglePause() {
  if (!busy.value) return;
  if (paused.value) {
    resumeAllPaused();
  } else {
    pauseNow();
  }
}

function handleCancelDownload() {
  const id = activeTaskId;
  activeTaskId = '';
  resumeAllPaused();
  if (abortCtrl) {
    abortCtrl.abort();
    abortCtrl = null;
  }
  busy.value = false;
  progressText.value = props.t('m3u8Cancelled');
  if (id) props.onQueueRemove?.(id);
}

function handleClose() {
  // If a download is actively running, keep it alive in the background download queue!
  if (!busy.value && abortCtrl) {
    abortCtrl.abort();
    abortCtrl = null;
  }
  emit('close');
}

useModalDialog(dialogRef, toRef(props, 'open'), handleClose);

const audioCandidates = computed(() => {
  if (!props.item) return [];
  const itemGrp = getMediaGroupKey(props.item);
  return props.allItems
    .filter(
      (x) =>
        x.id !== props.item!.id &&
        x.url !== (parsed.value?.url || props.item!.url) &&
        !x.isBlob &&
        (x.category === 'audio' || x.ext === 'm3u8' || /mp4a|audio/i.test(x.url))
    )
    .sort((a, b) => {
      const aSame = getMediaGroupKey(a) === itemGrp ? 0 : 1;
      const bSame = getMediaGroupKey(b) === itemGrp ? 0 : 1;
      if (aSame !== bSame) return aSame - bSame;
      return (/mp4a|audio/i.test(a.url) ? 0 : 1) - (/mp4a|audio/i.test(b.url) ? 0 : 1);
    });
});

const activeSegments = computed(() => {
  if (!parsed.value || parsed.value.type !== 'media') return [];
  const sSec = parseTimeToSeconds(trimStart.value);
  const eSec = parseTimeToSeconds(trimEnd.value);
  return sliceSegmentsByTime(parsed.value.segments, sSec, eSec).segments;
});

async function loadPlaylist(targetUrl: string, audioUri = '', bandwidth = 0) {
  if (!props.item) return;
  if (abortCtrl) abortCtrl.abort();
  abortCtrl = new AbortController();

  loading.value = true;
  parseError.value = '';
  parsed.value = null;
  variantEstimates.value = {};
  attachedAudioUri.value = audioUri;
  manualAudioUrl.value = '';
  trimStart.value = '';
  trimEnd.value = '';
  busy.value = false;
  progressPct.value = 0;
  progressText.value = '';
  estSizeText.value = props.t('m3u8Estimating');

  try {
    await props.ensureRefererRule(targetUrl, props.item.referer);
    const res = await parseM3U8(targetUrl, abortCtrl.signal);
    parsed.value = res;

    if (res.type === 'master') {
      res.variants.forEach(async (v, idx) => {
        variantEstimates.value[idx] = props.t('m3u8Estimating');
        try {
          await props.ensureRefererRule(v.url, props.item!.referer);
          const sub = await parseM3U8(v.url, abortCtrl!.signal);
          if (sub.type !== 'media') return;
          const durStr = formatDuration(sub.totalDuration);
          let est = await estimateM3u8Size(sub, abortCtrl!.signal);
          if (est <= 0 && v.bandwidth > 0 && sub.totalDuration > 0) {
            est = Math.round((v.bandwidth * sub.totalDuration) / 8);
          }
          const parts: string[] = [];
          if (durStr) parts.push(durStr);
          if (est > 0) parts.push(props.t('m3u8ApproxSize', { size: formatBytes(est) }));
          variantEstimates.value[idx] = parts.join(' · ') || props.t('m3u8SizeUnknown');
        } catch {
          variantEstimates.value[idx] = props.t('m3u8SizeUnknown');
        }
      });
      return;
    }

    if (!attachedAudioUri.value) {
      attachedAudioUri.value = await props.resolveGroupAudioUri(props.item);
    }

    estimateM3u8Size(res, abortCtrl.signal).then((estBytes) => {
      if (estBytes > 0) {
        estSizeText.value = props.t('m3u8ApproxSize', { size: formatBytes(estBytes) });
      } else if (bandwidth > 0 && res.totalDuration > 0) {
        estSizeText.value = props.t('m3u8ApproxBitrate', {
          size: formatBytes(Math.round((bandwidth * res.totalDuration) / 8))
        });
      } else {
        estSizeText.value = props.t('m3u8CannotEstimate');
      }
    });
  } catch (err) {
    if ((err as Error).name !== 'AbortError') {
      parseError.value = err instanceof Error ? err.message : props.t('unknownError');
    }
  } finally {
    loading.value = false;
  }
}

watch(
  () => [props.open, props.item] as const,
  ([isOpen, item]) => {
    if (isOpen && item) {
      customFilename.value = '';
      loadPlaylist(item.url);
    }
  }
);

async function handleMergeDownload() {
  if (!props.item || !parsed.value || parsed.value.type !== 'media') return;
  const segs = activeSegments.value;
  if (segs.length === 0) {
    progressText.value = props.t('m3u8NoSegInTrim');
    return;
  }

  busy.value = true;
  paused.value = false;
  pauseAbortCtrl = new AbortController();
  progressPct.value = 0;

  try {
    const chosenAudioUrl = attachedAudioUri.value || manualAudioUrl.value;
    const customBase = customFilename.value.trim().replace(/\.[^.]+$/, '');
    const resolvedBase = customBase || props.resolveDownloadFilename(props.item, 'mp4').replace(/\.[^.]+$/, '');
    const targetExt = parsed.value.initMapUrl || chosenAudioUrl || props.autoRemuxToMp4 !== false ? 'mp4' : 'ts';

    activeTaskId = `m3u8-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const taskId = activeTaskId;
    props.onQueueAdd?.({
      id: taskId,
      filename: `${resolvedBase}.${targetExt}`,
      ext: targetExt,
      kind: 'm3u8',
      status: 'downloading',
      pct: 0,
      done: 0,
      total: segs.length,
      statusText: '',
      createdAt: Date.now(),
      canPause: true,
      onPause: pauseNow,
      onResume: resumeAllPaused,
      onCancel: handleCancelDownload
    });

    let vDone = 0;
    const vTotal = segs.length;
    let aDone = 0;
    let aTotal = chosenAudioUrl ? 1 : 0;

    const updateCombinedProgress = () => {
      const total = vTotal + aTotal;
      const done = vDone + aDone;
      progressPct.value = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
      if (chosenAudioUrl) {
        progressText.value = props.t('m3u8DlParallelProgress', {
          vDone,
          vTotal,
          aDone,
          aTotal,
          pct: progressPct.value
        });
      } else {
        progressText.value = props.t('m3u8DlVideoProgress', {
          done: vDone,
          total: vTotal,
          pct: progressPct.value
        });
      }
      if (activeTaskId) {
        props.onQueueUpdate?.(activeTaskId, {
          pct: progressPct.value,
          done,
          total,
          statusText: progressText.value
        });
      }
    };

    const videoPromise = downloadAndMergeM3U8(
      { ...parsed.value, segments: segs },
      (done) => {
        vDone = done;
        updateCombinedProgress();
      },
      abortCtrl?.signal,
      {
        concurrency: concurrency.value,
        isPaused: () => paused.value,
        getPauseSignal: () => pauseAbortCtrl?.signal,
        waitIfPaused
      }
    );

    const audioPromise: Promise<Blob | null> = chosenAudioUrl
      ? (async () => {
          await props.ensureRefererRule(chosenAudioUrl, props.item!.referer);
          if (/\.m3u8(\?|$)/i.test(chosenAudioUrl)) {
            const audioParsed = await parseM3U8(chosenAudioUrl, abortCtrl?.signal);
            if (audioParsed.type === 'media') {
              const sSec = parseTimeToSeconds(trimStart.value);
              const eSec = parseTimeToSeconds(trimEnd.value);
              const aSegs = sliceSegmentsByTime(audioParsed.segments, sSec, eSec).segments;
              const targetSegs = aSegs.length > 0 ? aSegs : audioParsed.segments;
              aTotal = targetSegs.length;
              updateCombinedProgress();
              return await downloadAndMergeM3U8(
                { ...audioParsed, segments: targetSegs },
                (done) => {
                  aDone = done;
                  updateCombinedProgress();
                },
                abortCtrl?.signal,
                {
                  concurrency: concurrency.value,
                  isPaused: () => paused.value,
                  getPauseSignal: () => pauseAbortCtrl?.signal,
                  waitIfPaused
                }
              );
            }
            aDone = aTotal;
            updateCombinedProgress();
            return null;
          }
          const aResp = await fetch(chosenAudioUrl, { credentials: 'include', signal: abortCtrl?.signal });
          if (!aResp.ok) throw new Error(props.t('m3u8AudioDlFail', { status: aResp.status }));
          const blob = await aResp.blob();
          aDone = aTotal;
          updateCombinedProgress();
          return blob;
        })()
      : Promise.resolve(null);

    updateCombinedProgress();
    const [videoBlob, audioBlob] = await Promise.all([videoPromise, audioPromise]);

    if (audioBlob) {
      progressText.value = props.t('m3u8MuxingMp4');
      try {
        const [vBuf, aBuf] = await Promise.all([videoBlob.arrayBuffer(), audioBlob.arrayBuffer()]);
        const muxedBlob = await muxVideoAndAudioBuffers(vBuf, aBuf, (st) => {
          progressText.value = st;
        });
        const saved = props.saveBlobToDisk(muxedBlob, `${resolvedBase}.mp4`, 'mp4');
        if (activeTaskId) {
          props.onQueueComplete?.(activeTaskId, { filename: saved, ext: 'mp4', kind: 'm3u8', size: muxedBlob.size });
          activeTaskId = '';
        }
        busy.value = false;
        handleClose();
        emit('success', props.t('m3u8MuxDoneToast', { name: saved }));
        return;
      } catch (muxErr) {
        console.warn('M3U8 audio mux failed, falling back to video only:', muxErr);
      }
    }

    if (!parsed.value.initMapUrl && props.autoRemuxToMp4 !== false) {
      try {
        const tsBytes = new Uint8Array(await videoBlob.arrayBuffer());
        const mp4Blob = remuxToMp4(tsBytes, (st) => {
          progressText.value = st;
        });
        if (mp4Blob) {
          const saved = props.saveBlobToDisk(mp4Blob, `${resolvedBase}.mp4`, 'mp4');
          if (activeTaskId) {
            props.onQueueComplete?.(activeTaskId, { filename: saved, ext: 'mp4', kind: 'm3u8', size: mp4Blob.size });
            activeTaskId = '';
          }
          busy.value = false;
          handleClose();
          emit('success', props.t('m3u8MergeDoneToast', { name: saved }));
          return;
        }
      } catch (remuxErr) {
        console.warn('TS -> MP4 remux failed, falling back to raw .ts:', remuxErr);
      }
    }

    const outExt = parsed.value.initMapUrl ? 'mp4' : 'ts';
    const saved = props.saveBlobToDisk(videoBlob, `${resolvedBase}.${outExt}`, outExt);
    if (activeTaskId) {
      props.onQueueComplete?.(activeTaskId, { filename: saved, ext: outExt, kind: 'm3u8', size: videoBlob.size });
      activeTaskId = '';
    }
    busy.value = false;
    handleClose();
    emit('success', props.t('m3u8MergeDoneToast', { name: saved }));
  } catch (err) {
    if (activeTaskId) {
      props.onQueueRemove?.(activeTaskId);
      activeTaskId = '';
    }
    if ((err as Error).name !== 'AbortError') {
      progressText.value = props.t('m3u8MergeFail', {
        msg: err instanceof Error ? err.message : props.t('unknownError')
      });
      emit('error', progressText.value);
      busy.value = false;
    }
  }
}

async function handleAudioOnly() {
  if (!props.item) return;
  const chosenAudioUrl = attachedAudioUri.value || manualAudioUrl.value;
  if (!chosenAudioUrl) return;
  busy.value = true;
  progressPct.value = 0;

  try {
    await props.ensureRefererRule(chosenAudioUrl, props.item.referer);
    let audioBlob: Blob | null = null;
    if (/\.m3u8(\?|$)/i.test(chosenAudioUrl)) {
      const audioParsed = await parseM3U8(chosenAudioUrl, abortCtrl?.signal);
      if (audioParsed.type === 'media') {
        audioBlob = await downloadAndMergeM3U8(
          audioParsed,
          (done, total) => {
            progressPct.value = Math.round((done / total) * 100);
            progressText.value = props.t('m3u8ExtractAudioProgress', {
              done,
              total,
              pct: progressPct.value
            });
          },
          abortCtrl?.signal,
          { concurrency: concurrency.value, waitIfPaused }
        );
      }
    } else {
      const aResp = await fetch(chosenAudioUrl, { credentials: 'include', signal: abortCtrl?.signal });
      if (!aResp.ok) throw new Error(`HTTP ${aResp.status}`);
      audioBlob = await aResp.blob();
    }
    if (audioBlob) {
      const customBase = customFilename.value.trim().replace(/\.[^.]+$/, '');
      const audioName = customBase ? `${customBase}.m4a` : props.resolveDownloadFilename(props.item, 'm4a');
      const saved = props.saveBlobToDisk(audioBlob, audioName, 'm4a');
      handleClose();
      emit('success', props.t('m3u8AudioSavedToast', { name: saved }));
    }
  } catch (err) {
    if ((err as Error).name !== 'AbortError') {
      progressText.value = props.t('m3u8ExtractFail', {
        msg: err instanceof Error ? err.message : props.t('unknownError')
      });
      emit('error', progressText.value);
      busy.value = false;
    }
  }
}
</script>

<template>
  <dialog ref="dialogRef" class="modal-dialog" closedby="any" aria-labelledby="m3u8-dialog-title">
    <div class="modal-header">
      <h1 id="m3u8-dialog-title">{{ t('m3u8Title') }}</h1>
      <button type="button" class="btn btn-icon" aria-label="Close" @click="handleClose">&times;</button>
    </div>
    <div class="modal-body">
      <p v-if="loading" class="muted">{{ t('m3u8Loading') }}</p>
      <p v-else-if="parseError" class="muted">{{ t('m3u8ParseFailed', { msg: parseError }) }}</p>

      <template v-else-if="parsed?.type === 'master'">
        <p>{{ t('m3u8MasterDetected', { count: parsed.variants.length }) }}</p>
        <div v-for="(v, idx) in parsed.variants" :key="v.url" class="variant-item">
          <div>
            <strong>{{ v.resolution || t('m3u8UnknownRes') }}</strong>
            <div class="muted">
              {{ Math.round(v.bandwidth / 1000) }} kbps
              {{ v.audioUri ? `· ${t('m3u8HasAudio', { name: v.audioName || t('m3u8DefaultAudio') })}` : '' }}
              · {{ variantEstimates[idx] || t('m3u8Estimating') }}
            </div>
          </div>
          <button
            type="button"
            class="btn btn-xs btn-primary"
            @click="loadPlaylist(v.url, v.audioUri || '', v.bandwidth || 0)"
          >
            {{ t('m3u8SelectParse') }}
          </button>
        </div>
      </template>

      <template v-else-if="parsed?.type === 'media'">
        <div>
          <div><strong>{{ t('m3u8SegCountLabel') }}</strong>{{ t('m3u8SegCountUnit', { count: activeSegments.length }) }}</div>
          <div><strong>{{ t('m3u8DurationLabel') }}</strong>{{ formatDuration(parsed.totalDuration) || t('m3u8Unknown') }}</div>
          <div><strong>{{ t('m3u8EstSizeLabel') }}</strong>{{ estSizeText }}</div>
          <div><strong>{{ t('m3u8EncLabel') }}</strong>{{ parsed.encrypted ? t('m3u8EncAes') : t('m3u8EncNone') }}</div>
          <div><strong>{{ t('m3u8AudioLabel') }}</strong>{{ attachedAudioUri ? t('m3u8AudioAttached') : t('m3u8AudioSingle') }}</div>
        </div>

        <div class="setting-field">
          <label>{{ t('m3u8TrimLabel') }}</label>
          <div class="trim-row">
            <input v-model="trimStart" type="text" class="input" :placeholder="t('m3u8TrimStartPh')" />
            <span class="muted">~</span>
            <input
              v-model="trimEnd"
              type="text"
              class="input"
              :placeholder="t('m3u8TrimEndPh', { dur: formatDuration(parsed.totalDuration) || t('m3u8TrimFull') })"
            />
          </div>
        </div>

        <div v-if="!attachedAudioUri && audioCandidates.length > 0" class="setting-field">
          <label>{{ t('m3u8ManualAudioLabel') }}</label>
          <select v-model="manualAudioUrl" class="input">
            <option value="">{{ t('m3u8ManualAudioNone') }}</option>
            <option v-for="ac in audioCandidates" :key="ac.id" :value="ac.url">
              [{{ (ac.ext || ac.category).toUpperCase() }}] {{ ac.filename }}
            </option>
          </select>
        </div>

        <div class="setting-field">
          <label for="m3u8CustomName">{{ t('customFilenameLabel') }}</label>
          <input
            id="m3u8CustomName"
            v-model="customFilename"
            type="text"
            class="input"
            :disabled="busy"
            :placeholder="item ? resolveDownloadFilename(item, 'mp4').replace(/\.[^.]+$/, '') : t('customFilenamePh')"
          />
        </div>

        <div class="setting-field">
          <label for="m3u8Concurrency">{{ t('m3u8ConcurrencyLabel') }}: {{ concurrency }}</label>
          <div style="display: flex; gap: 6px; flex-wrap: wrap">
            <button
              v-for="n in [1, 2, 4, 6, 8]"
              :key="n"
              type="button"
              class="btn btn-xs"
              :class="{ 'btn-primary': concurrency === n }"
              :disabled="busy"
              @click="concurrency = n"
            >
              {{ n }}
            </button>
          </div>
        </div>

        <div v-if="busy || progressText" style="display: flex; flex-direction: column; gap: 4px">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px">
            <span class="muted" style="min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
              {{ progressText }}
            </span>
            <div v-if="busy" style="display: flex; gap: 4px; flex-shrink: 0">
              <button
                type="button"
                class="btn btn-xs"
                @click="togglePause"
              >
                {{ paused ? t('m3u8ResumeBtn') : t('m3u8PauseBtn') }}
              </button>
              <button
                type="button"
                class="btn btn-xs btn-danger-text"
                @click="handleCancelDownload"
              >
                {{ t('cancelBtn') }}
              </button>
            </div>
          </div>
          <div class="progress-bar"><div class="progress-fill" :style="{ width: `${progressPct}%` }" /></div>
        </div>

        <div style="display: flex; flex-wrap: wrap; gap: 8px">
          <button type="button" class="btn btn-xs btn-primary" :disabled="busy" @click="handleMergeDownload">
            {{ t('m3u8MergeBtn') }}
          </button>
          <button
            v-if="attachedAudioUri || manualAudioUrl"
            type="button"
            class="btn btn-xs"
            :disabled="busy"
            @click="handleAudioOnly"
          >
            {{ t('m3u8AudioOnlyBtn') }}
          </button>
          <button
            type="button"
            class="btn btn-xs"
            @click="copyText(parsed.segments.map((s) => s.url).join('\n'), t('m3u8CopiedSegsToast', { count: parsed.segments.length }))"
          >
            {{ t('m3u8CopySegsBtn') }}
          </button>
          <button
            v-if="item"
            type="button"
            class="btn btn-xs"
            @click="copyText(buildCurlCommand(item.url, item.referer, resolveDownloadFilename(item, 'mp4')), t('curlCopiedToast'))"
          >
            {{ t('copyCurlBtn') }}
          </button>
        </div>
      </template>
    </div>
  </dialog>
</template>
