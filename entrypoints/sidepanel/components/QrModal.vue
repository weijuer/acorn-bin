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
const qrError = ref('');

useModalDialog(dialogRef, toRef(props, 'open'), () => emit('close'));

watch(
  () => [props.open, props.url] as const,
  async ([isOpen, url]) => {
    if (!isOpen || !url) return;
    qrError.value = '';
    await nextTick();
    if (canvasRef.value) {
      try {
        renderQrToCanvas(canvasRef.value, url, 240);
      } catch (err) {
        qrError.value = err instanceof Error ? err.message : '生成二维码失败';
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
      <canvas v-show="!qrError" ref="canvasRef" id="qrCanvas" style="max-width: 100%; height: auto" />
      <p v-if="qrError" class="muted" style="text-align: center; font-size: 12px; padding: 16px 8px">
        {{ qrError }}
      </p>
      <p class="muted" style="word-break: break-all; text-align: center; font-size: 11px">{{ title }}</p>
    </div>
  </dialog>
</template>
