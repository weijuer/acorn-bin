<script setup lang="ts">
import { ref, toRef, watch } from 'vue';
import { formatBytes, sanitizeFilename } from '../../../utils/media';
import type { ActiveDownloadTask, CompletedDownloadTask } from '../composables/useDownloadQueue';
import { useModalDialog } from '../composables/useDialog';

const props = defineProps<{
  open: boolean;
  activeTasks: ActiveDownloadTask[];
  completedTasks: CompletedDownloadTask[];
  t: (key: string, vars?: Record<string, string | number>) => string;
  onTogglePause: (id: string) => void;
  onCancelActive: (id: string) => void;
  onRenameCompleted: (id: string, nextName: string) => void;
  onRemoveCompleted: (id: string) => void;
  onClearCompleted: () => void;
}>();

const emit = defineEmits<{ close: [] }>();
const dialogRef = ref<HTMLDialogElement | null>(null);
useModalDialog(dialogRef, toRef(props, 'open'), () => emit('close'));

const tab = ref<'active' | 'completed'>('active');
const editingId = ref('');
const editingName = ref('');

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return;
    editingId.value = '';
    tab.value = props.activeTasks.length > 0 ? 'active' : 'completed';
  }
);

function startRename(item: CompletedDownloadTask) {
  editingId.value = item.id;
  editingName.value = item.filename;
}

function commitRename(item: CompletedDownloadTask) {
  if (editingId.value !== item.id) return;
  const trimmed = editingName.value.trim();
  editingId.value = '';
  if (trimmed && trimmed !== item.filename) {
    const safe = sanitizeFilename(trimmed, item.ext || 'mp4');
    props.onRenameCompleted(item.id, safe);
  }
}

function formatTime(ts: number): string {
  try {
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(
      d.getSeconds()
    ).padStart(2, '0')}`;
  } catch {
    return '';
  }
}
</script>

<template>
  <dialog ref="dialogRef" class="modal-dialog" closedby="any" aria-labelledby="downloads-dialog-title">
    <div class="modal-header">
      <h1 id="downloads-dialog-title">{{ t('downloadsTitle') }}</h1>
      <button type="button" class="btn btn-icon" aria-label="Close" @click="emit('close')">&times;</button>
    </div>

    <div class="modal-body">
      <div class="dl-tabs">
        <button
          type="button"
          class="tab-pill"
          :class="{ active: tab === 'active' }"
          @click="tab = 'active'"
        >
          <span>{{ t('dlTabActive') }}</span>
          <span class="count">{{ activeTasks.length }}</span>
        </button>
        <button
          type="button"
          class="tab-pill"
          :class="{ active: tab === 'completed' }"
          @click="tab = 'completed'"
        >
          <span>{{ t('dlTabCompleted') }}</span>
          <span class="count">{{ completedTasks.length }}</span>
        </button>
        <button
          v-if="tab === 'completed' && completedTasks.length > 0"
          type="button"
          class="btn btn-xs btn-danger-text"
          style="margin-left: auto"
          @click="onClearCompleted()"
        >
          {{ t('clearBtn') }}
        </button>
      </div>

      <template v-if="tab === 'active'">
        <div v-if="activeTasks.length === 0" class="img-empty muted">{{ t('dlActiveEmpty') }}</div>
        <div v-for="task in activeTasks" :key="task.id" class="variant-item">
          <div class="variant-item-row">
            <div style="min-width: 0; flex: 1">
              <strong class="variant-title" :title="task.filename">{{ task.filename }}</strong>
              <div class="muted" style="font-size: 11px">
                {{ task.statusText || `${task.pct}%` }}
              </div>
            </div>
            <div style="display: flex; gap: 5px; flex-shrink: 0">
              <button
                v-if="task.canPause"
                type="button"
                class="btn btn-xs"
                @click="onTogglePause(task.id)"
              >
                {{ task.status === 'paused' ? t('m3u8ResumeBtn') : t('m3u8PauseBtn') }}
              </button>
              <button
                type="button"
                class="btn btn-xs btn-danger-text"
                @click="onCancelActive(task.id)"
              >
                {{ t('dlRemoveBtn') }}
              </button>
            </div>
          </div>
          <div class="progress-bar" style="width: 100%">
            <div class="progress-fill" :style="{ width: `${Math.max(2, Math.min(100, task.pct))}%` }" />
          </div>
        </div>
      </template>

      <template v-else>
        <div v-if="completedTasks.length === 0" class="img-empty muted">{{ t('dlCompletedEmpty') }}</div>
        <div v-for="item in completedTasks" :key="item.id" class="variant-item">
          <div class="variant-item-row">
            <div style="min-width: 0; flex: 1">
              <input
                v-if="editingId === item.id"
                v-model="editingName"
                type="text"
                class="input"
                style="padding: 2px 8px; font-size: 12px"
                @keydown.enter="commitRename(item)"
                @keydown.esc="editingId = ''"
                @blur="commitRename(item)"
              />
              <strong
                v-else
                class="variant-title editable-title"
                :title="item.filename"
                @click="startRename(item)"
              >
                {{ item.filename }}
              </strong>
              <div class="muted" style="font-size: 11px">
                {{ item.ext.toUpperCase() }}
                <template v-if="item.size > 0"> · {{ formatBytes(item.size) }}</template>
                · {{ formatTime(item.completedAt) }}
              </div>
            </div>
            <div style="display: flex; gap: 5px; flex-shrink: 0">
              <button type="button" class="btn btn-xs" @click="startRename(item)">
                {{ t('dlRenameBtn') }}
              </button>
              <button
                type="button"
                class="btn btn-xs btn-danger-text"
                @click="onRemoveCompleted(item.id)"
              >
                {{ t('dlRemoveBtn') }}
              </button>
            </div>
          </div>
        </div>
      </template>
    </div>
  </dialog>
</template>
