import { computed, reactive, ref } from 'vue';

export type DownloadTaskKind = 'm3u8' | 'mux' | 'direct';
export type DownloadTaskStatus = 'downloading' | 'paused' | 'muxing' | 'completed' | 'failed';

export interface ActiveDownloadTask {
  id: string;
  filename: string;
  ext: string;
  kind: DownloadTaskKind;
  status: DownloadTaskStatus;
  pct: number;
  done: number;
  total: number;
  statusText: string;
  createdAt: number;
  canPause: boolean;
  onPause?: () => void;
  onResume?: () => void;
  onCancel?: () => void;
}

export interface CompletedDownloadTask {
  id: string;
  filename: string;
  ext: string;
  kind: DownloadTaskKind;
  size: number;
  completedAt: number;
  url?: string;
}

const STORAGE_KEY = 'downloadQueueCompleted';
const MAX_COMPLETED = 100;

export function useDownloadQueue() {
  const activeTasks = reactive<ActiveDownloadTask[]>([]);
  const completedTasks = ref<CompletedDownloadTask[]>([]);

  const activeCount = computed(() => activeTasks.length);
  const completedCount = computed(() => completedTasks.value.length);

  async function loadCompletedTasks() {
    try {
      const res = await chrome.storage.local.get(STORAGE_KEY);
      if (Array.isArray(res[STORAGE_KEY])) {
        completedTasks.value = res[STORAGE_KEY] as CompletedDownloadTask[];
      }
    } catch {
      // ignore
    }
  }

  function persistCompleted() {
    chrome.storage.local
      .set({ [STORAGE_KEY]: completedTasks.value.slice(0, MAX_COMPLETED) })
      .catch(() => {});
  }

  function addActiveTask(task: ActiveDownloadTask) {
    const idx = activeTasks.findIndex((t) => t.id === task.id);
    if (idx >= 0) {
      activeTasks[idx] = task;
    } else {
      activeTasks.unshift(task);
    }
  }

  function updateActiveTask(id: string, patch: Partial<ActiveDownloadTask>) {
    const target = activeTasks.find((t) => t.id === id);
    if (!target) return;
    Object.assign(target, patch);
  }

  function removeActiveTask(id: string) {
    const idx = activeTasks.findIndex((t) => t.id === id);
    if (idx >= 0) activeTasks.splice(idx, 1);
  }

  function cancelActiveTask(id: string) {
    const target = activeTasks.find((t) => t.id === id);
    if (target?.onCancel) {
      try {
        target.onCancel();
      } catch {
        // ignore
      }
    }
    removeActiveTask(id);
  }

  function togglePauseTask(id: string) {
    const target = activeTasks.find((t) => t.id === id);
    if (!target || !target.canPause) return;
    if (target.status === 'paused') {
      target.onResume?.();
      target.status = 'downloading';
    } else if (target.status === 'downloading') {
      target.onPause?.();
      target.status = 'paused';
    }
  }

  function markTaskCompleted(id: string, payload: Omit<CompletedDownloadTask, 'id' | 'completedAt'>) {
    removeActiveTask(id);
    const entry: CompletedDownloadTask = {
      id,
      ...payload,
      completedAt: Date.now()
    };
    completedTasks.value = [entry, ...completedTasks.value].slice(0, MAX_COMPLETED);
    persistCompleted();
  }

  function recordCompletedDirect(payload: Omit<CompletedDownloadTask, 'id' | 'completedAt'>) {
    const entry: CompletedDownloadTask = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      ...payload,
      completedAt: Date.now()
    };
    completedTasks.value = [entry, ...completedTasks.value].slice(0, MAX_COMPLETED);
    persistCompleted();
  }

  function renameCompletedTask(id: string, nextFilename: string) {
    const target = completedTasks.value.find((t) => t.id === id);
    if (!target) return;
    target.filename = nextFilename;
    persistCompleted();
  }

  function removeCompletedTask(id: string) {
    completedTasks.value = completedTasks.value.filter((t) => t.id !== id);
    persistCompleted();
  }

  function clearCompletedTasks() {
    completedTasks.value = [];
    persistCompleted();
  }

  return {
    activeTasks,
    completedTasks,
    activeCount,
    completedCount,
    loadCompletedTasks,
    addActiveTask,
    updateActiveTask,
    removeActiveTask,
    cancelActiveTask,
    togglePauseTask,
    markTaskCompleted,
    recordCompletedDirect,
    renameCompletedTask,
    removeCompletedTask,
    clearCompletedTasks
  };
}
