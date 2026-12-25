<script setup lang="ts">
import { nextTick, ref, toRef, watch } from 'vue';
import { renderQrToCanvas } from '../../../utils/qrcode';
import { useModalDialog } from '../composables/useDialog';

const props = defineProps<{
  open: boolean;
  url: string;
  title: string;
  t: (key: string) => string;
}>();

const emit = defineEmits<{ close: [] }>();
const dialogRef = ref<HTMLDialogElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);

useModalDialog(dialogRef, toRef(props, 'open'), () => emit('close'));

watch(
  () => [props.open, props.url] as const,
  async ([isOpen, url]) => {
    if (!isOpen || !url) return;
    await nextTick();
    if (canvasRef.value) {
      try {
        renderQrToCanvas(canvasRef.value, url, 210);
      } catch {
        // handled by caller
      }
    }
  }
);
</script>

<template>
  <dialog ref="dialogRef" class="modal-dialog" closedby="any" aria-labelledby="qr-dialog-title">
    <div class="modal-header">
      <h1 id="qr-dialog-title">{{ t('qrTitle') }}</h1>
      <button type="button" class="btn btn-icon" aria-label="Close" @click="emit('close')">&times;</button>
    </div>
    <div class="modal-body qr-wrap">
      <canvas ref="canvasRef" id="qrCanvas" />
      <p class="muted" style="word-break: break-all; text-align: center; font-size: 11px">{{ title }}</p>
    </div>
  </dialog>
</template>
