<script setup lang="ts">
import { computed, ref, toRef, watch } from 'vue';
import { sanitizeFilename } from '../../../utils/media';
import { useModalDialog } from '../composables/useDialog';

export interface ScannedImageItem {
  url: string;
  width: number;
  height: number;
  alt: string;
  ext: string;
}

const props = defineProps<{
  open: boolean;
  tabId: number | null;
  t: (key: string, vars?: Record<string, string | number>) => string;
  ensureRefererRule: (url: string, referer: string) => Promise<void>;
}>();

const emit = defineEmits<{
  close: [];
  success: [msg: string];
  error: [msg: string];
}>();

const dialogRef = ref<HTMLDialogElement | null>(null);
useModalDialog(dialogRef, toRef(props, 'open'), () => emit('close'));

const loading = ref(false);
const errorMsg = ref('');
const referer = ref('');
const allImages = ref<ScannedImageItem[]>([]);
const hideSmall = ref(true);
const selectedUrls = ref<Set<string>>(new Set());
const downloading = ref(false);
const dlDone = ref(0);
const dlTotal = ref(0);

const visibleImages = computed(() =>
  hideSmall.value
    ? allImages.value.filter((img) => {
        if (img.width === 0 && img.height === 0) return true;
        return Math.max(img.width, img.height) >= 120;
      })
    : allImages.value
);

const allChecked = computed(
  () => visibleImages.value.length > 0 && visibleImages.value.every((i) => selectedUrls.value.has(i.url))
);

const selectedImages = computed(() => visibleImages.value.filter((i) => selectedUrls.value.has(i.url)));

const dlPct = computed(() => (dlTotal.value > 0 ? Math.round((dlDone.value / dlTotal.value) * 100) : 0));

async function scanImages() {
  if (!props.tabId) return;
  loading.value = true;
  errorMsg.value = '';
  allImages.value = [];
  selectedUrls.value = new Set();
  try {
    const res = await chrome.runtime.sendMessage({ type: 'SCAN_TAB_IMAGES', tabId: props.tabId });
    if (!res?.ok) {
      errorMsg.value = res?.error || props.t('imgScanFail');
      return;
    }
    allImages.value = Array.isArray(res.images) ? res.images : [];
    referer.value = res.referer || '';
    const autoSelect = new Set<string>();
    for (const img of allImages.value) {
      if ((img.width === 0 && img.height === 0) || Math.max(img.width, img.height) >= 120) {
        autoSelect.add(img.url);
      }
    }
    selectedUrls.value = autoSelect;
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : props.t('imgScanFail');
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      dlDone.value = 0;
      dlTotal.value = 0;
      downloading.value = false;
      void scanImages();
    }
  }
);

function toggleOne(url: string) {
  const next = new Set(selectedUrls.value);
  if (next.has(url)) next.delete(url);
  else next.add(url);
  selectedUrls.value = next;
}

function toggleAll(checked: boolean) {
  const next = new Set(selectedUrls.value);
  for (const img of visibleImages.value) {
    if (checked) next.add(img.url);
    else next.delete(img.url);
  }
  selectedUrls.value = next;
}

function guessName(img: ScannedImageItem, idx: number): string {
  try {
    const u = new URL(img.url);
    const last = u.pathname.split('/').filter(Boolean).pop() || '';
    if (last && last.includes('.')) return sanitizeFilename(decodeURIComponent(last), img.ext || 'jpg');
  } catch {
    // fallback
  }
  const base = (img.alt || `image_${idx + 1}`).replace(/\s+/g, '_').slice(0, 32);
  return sanitizeFilename(`${base}.${img.ext || 'jpg'}`, img.ext || 'jpg');
}

async function handleBatchDownload() {
  const list = selectedImages.value;
  if (!list.length || downloading.value) return;
  downloading.value = true;
  dlDone.value = 0;
  dlTotal.value = list.length;
  let successCount = 0;
  try {
    for (let i = 0; i < list.length; i++) {
      const img = list[i];
      try {
        await props.ensureRefererRule(img.url, referer.value);
        const filename = guessName(img, i);
        const res = await chrome.runtime.sendMessage({
          type: 'DOWNLOAD_MEDIA',
          url: img.url,
          filename,
          ext: img.ext || 'jpg',
          referer: referer.value
        });
        if (res?.ok) successCount++;
      } catch {
        // continue next image
      }
      dlDone.value = i + 1;
      if (i < list.length - 1) {
        await new Promise((r) => setTimeout(r, 120));
      }
    }
    emit('success', props.t('imgExportDone', { count: successCount }));
  } finally {
    downloading.value = false;
  }
}
</script>

<template>
  <dialog ref="dialogRef" class="modal-dialog image-export-dialog" closedby="any" aria-labelledby="img-export-title">
    <div class="modal-header">
      <h1 id="img-export-title">{{ t('imgExportTitle') }}</h1>
      <button type="button" class="btn btn-icon" aria-label="Close" @click="emit('close')">&times;</button>
    </div>

    <div class="modal-body">
      <div class="img-toolbar">
        <label class="checkbox-inline" style="font-size: 12px">
          <input
            type="checkbox"
            :checked="allChecked"
            @change="toggleAll(($event.target as HTMLInputElement).checked)"
          />
          <span>{{ t('selectAll') }} ({{ selectedImages.length }} / {{ visibleImages.length }})</span>
        </label>
        <label class="checkbox-inline" style="font-size: 11px; color: var(--text-muted)">
          <input v-model="hideSmall" type="checkbox" />
          <span>{{ t('imgHideSmall') }}</span>
        </label>
      </div>

      <div v-if="downloading" class="mux-progress-panel">
        <div class="mux-progress-meta">
          <span>{{ t('imgDownloading', { done: dlDone, total: dlTotal }) }}</span>
          <span class="mux-progress-pct">{{ dlPct }}%</span>
        </div>
        <div class="progress-bar">
          <div class="progress-fill" :style="{ width: `${Math.max(4, dlPct)}%` }" />
        </div>
      </div>

      <div v-if="loading" class="img-empty muted">{{ t('imgScanning') }}</div>
      <div v-else-if="errorMsg" class="img-empty" style="color: var(--danger)">{{ errorMsg }}</div>
      <div v-else-if="visibleImages.length === 0" class="img-empty muted">{{ t('imgEmpty') }}</div>

      <div v-else class="image-grid">
        <button
          v-for="img in visibleImages"
          :key="img.url"
          type="button"
          class="image-tile"
          :class="{ 'is-selected': selectedUrls.has(img.url) }"
          :title="img.url"
          @click="toggleOne(img.url)"
        >
          <img :src="img.url" alt="" loading="lazy" referrerpolicy="no-referrer" />
          <span class="image-tile-check">{{ selectedUrls.has(img.url) ? '✓' : '' }}</span>
          <span v-if="img.width > 0 && img.height > 0" class="image-tile-res">
            {{ img.width }}×{{ img.height }}
          </span>
        </button>
      </div>

      <div class="modal-footer" style="gap: 8px; padding-top: 8px">
        <button type="button" class="btn btn-sm" :disabled="loading || downloading" @click="scanImages">
          {{ t('imgRescan') }}
        </button>
        <button
          type="button"
          class="btn btn-primary btn-sm"
          :disabled="selectedImages.length === 0 || downloading"
          @click="handleBatchDownload"
        >
          {{ downloading ? `${dlPct}%` : t('imgDownloadBtn', { count: selectedImages.length }) }}
        </button>
      </div>
    </div>
  </dialog>
</template>
