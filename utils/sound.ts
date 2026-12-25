let audioCtx: AudioContext | null = null;
let soundEnabled = true;
let lastSniffSoundAt = 0;

export function setSoundEnabled(enabled: boolean): void {
  soundEnabled = Boolean(enabled);
}

function getCtx(): AudioContext | null {
  if (!soundEnabled || typeof AudioContext === 'undefined') return null;
  if (!audioCtx) {
    audioCtx = new AudioContext();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(freq: number, duration: number, type: OscillatorType = 'sine', volume = 0.05, delay = 0): void {
  const ctx = getCtx();
  if (!ctx) return;
  try {
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  } catch {
    // ignore
  }
}

export function playTapSound(): void {
  playTone(620, 0.045, 'triangle', 0.025);
}

export function playSniffSound(): void {
  const now = Date.now();
  if (now - lastSniffSoundAt < 1500) return;
  lastSniffSoundAt = now;
  playTone(880, 0.09, 'sine', 0.03);
}

export function playSuccessSound(): void {
  playTone(784, 0.11, 'sine', 0.04, 0);
  playTone(1046.5, 0.18, 'sine', 0.045, 0.07);
}

export function playErrorSound(): void {
  playTone(300, 0.09, 'triangle', 0.04, 0);
  playTone(220, 0.13, 'triangle', 0.04, 0.08);
}
