import { onUnmounted, watch, type Ref } from 'vue';

export function useModalDialog(dialogRef: Ref<HTMLDialogElement | null>, open: Ref<boolean>, onClose: () => void) {
  let pressedOutside = false;

  const isOutside = (e: PointerEvent, dialog: HTMLDialogElement) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  const handlePointerDown = (e: PointerEvent) => {
    const dialog = dialogRef.value;
    if (!dialog) return;
    pressedOutside = isOutside(e, dialog);
  };

  const handlePointerUp = (e: PointerEvent) => {
    const dialog = dialogRef.value;
    if (!dialog) return;
    if (pressedOutside && isOutside(e, dialog)) {
      dialog.close();
    }
    pressedOutside = false;
  };

  const handleNativeClose = () => {
    if (dialogRef.value) {
      dialogRef.value.returnValue = '';
    }
    if (open.value) onClose();
  };

  watch(
    [dialogRef, open],
    ([el, isOpen], _prev, onCleanup) => {
      if (!el) return;
      el.addEventListener('close', handleNativeClose);
      if (!('closedBy' in HTMLDialogElement.prototype)) {
        el.addEventListener('pointerdown', handlePointerDown);
        el.addEventListener('pointerup', handlePointerUp);
      }

      if (isOpen && !el.open) {
        el.showModal();
      } else if (!isOpen && el.open) {
        el.close();
      }

      onCleanup(() => {
        el.removeEventListener('close', handleNativeClose);
        el.removeEventListener('pointerdown', handlePointerDown);
        el.removeEventListener('pointerup', handlePointerUp);
      });
    },
    { immediate: true }
  );

  onUnmounted(() => {
    if (dialogRef.value?.open) {
      dialogRef.value.close();
    }
  });
}
