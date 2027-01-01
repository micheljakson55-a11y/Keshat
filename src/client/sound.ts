/** Tiny WebAudio sound effects — oscillators only, no audio files. */

export type SoundKind = 'move' | 'capture' | 'check' | 'select' | 'end' | 'illegal';

let ctx: AudioContext | null = null;
let enabled = true;

export function setSoundEnabled(on: boolean): void {
  enabled = on;
}
export function isSoundEnabled(): boolean {
  return enabled;
}

function ensureCtx(): AudioContext | null {
  try {
    if (!ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

function tone(freq: number, startOffset: number, duration: number, type: OscillatorType, gainPeak: number): void {
  const ac = ensureCtx();
  if (!ac) return;
  const t0 = ac.currentTime + startOffset;
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(gainPeak, t0 + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(gain).connect(ac.destination);
  osc.start(t0);
  osc.stop(t0 + duration + 0.05);
}

export function playSound(kind: SoundKind): void {
  if (!enabled) return;
  switch (kind) {
    case 'move':
      tone(220, 0, 0.09, 'triangle', 0.18);
      tone(140, 0, 0.07, 'sine', 0.12);
      break;
    case 'capture':
      tone(320, 0, 0.08, 'square', 0.08);
      tone(180, 0.05, 0.12, 'triangle', 0.2);
      break;
    case 'check':
      tone(660, 0, 0.12, 'sine', 0.16);
      tone(880, 0.1, 0.16, 'sine', 0.16);
      break;
    case 'select':
      tone(520, 0, 0.05, 'sine', 0.06);
      break;
    case 'illegal':
      tone(160, 0, 0.12, 'sawtooth', 0.05);
      break;
    case 'end':
      tone(523, 0, 0.18, 'triangle', 0.16);
      tone(659, 0.16, 0.18, 'triangle', 0.16);
      tone(784, 0.32, 0.32, 'triangle', 0.18);
      break;
  }
}
