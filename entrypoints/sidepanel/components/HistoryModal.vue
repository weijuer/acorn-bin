<script setup lang="ts">
import { computed, ref, toRef } from 'vue';
import { formatBytes } from '../../../utils/media';
import type { MediaItem } from '../../../utils/types';
import { useModalDialog } from '../composables/useDialog';

const props = defineProps<{
  open: boolean;
  history: MediaItem[];
  t: (key: string) => string;
}>();

const emit = defineEmits<{
  close: [];
  clear: [];
  download: [item: MediaItem];
  openM3u8: [item: MediaItem];
  openQr: [item: MediaItem];
}>();

const dialogRef = ref<HTMLDialogElement | null>(null);
const query = ref('');

useModalDialog(dialogRef, toRef(props, 'open'), () => emit('close'));

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return props.history;
  return props.history.filter((h) => `${h.filename} ${h.url} ${h.tabTitle || ''}`.toLowerCase().includes(q));
});
</script>

<template>
  <dialog ref="dialogRef" class="modal-dialog" closedby="any" aria-labelledby="history-dialog-title">
    <div class="modal-header">
      <h1 id="history-dialog-title">{{ t('historyTitle') }}</h1>
      <div style="display: flex; gap: 6px; align-items: center">
        <button type="button" class="btn btn-xs btn-danger-text" @click="emit('clear')">{{ t('clearBtn') }}</button>
        <button type="button" class="btn btn-icon" aria-label="Close" @click="emit('close')">&times;</button>
      </div>
    </div>
    <div class="modal-body">
      <input v-model="query" type="search" class="search-input" :placeholder="t('searchPlaceholder')" autofocus />
      <div class="history-list">
        <p v-if="filtered.length === 0" class="muted" style="text-align: center; padding: 16px">—</p>
        <div v-for="h in filtered" :key="h.id + h.url" class="variant-item">
          <div style="min-width: 0; flex: 1">
            <div class="filename">{{ h.filename || 'Media' }}</div>
            <div class="muted" style="font-size: 11px">
              {{ (h.ext || h.category || '').toUpperCase() }}
              {{ h.size > 0 ? ` · ${formatBytes(h.size)}` : '' }}
              · {{ new Date(h.timestamp).toLocaleTimeString() }}
            </div>
          </div>
          <div style="display: flex; gap: 4px">
            <button
              v-if="h.ext === 'm3u8'"
              type="button"
              class="btn btn-xs btn-primary"
              @click="() => { emit('close'); emit('openM3u8', h); }"
            >
              {{ t('parseDownload') }}
            </button>
            <button v-else type="button" class="btn btn-xs btn-primary" @click="emit('download', h)">
              {{ t('download') }}
            </button>
            <button type="button" class="btn btn-xs" @click="emit('openQr', h)">{{ t('qrBtn') }}</button>
          </div>
        </div>
      </div>
    </div>
  </dialog>
</template>
