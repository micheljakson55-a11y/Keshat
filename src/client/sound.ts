/**
 * Original warm tactile WebAudio sound palette for Keshat.
 *
 * Pure synthesized wooden-tap + filtered-noise + harmonic tones — zero
 * external audio files and zero copyrighted sounds. Features:
 * - Separate event sounds for select, move, capture, castle, promotion,
 *   check, checkmate, victory, defeat, draw, end, illegal, notify
 * - Persistent volume scalar (0..1, default 0.75) + on/off toggle
 * - Mobile gesture unlock (never autoplays on page load)
 * - Per-sound overlap throttling so rapid sequences stay clean
 */

export type SoundKind =
  | 'select'
  | 'move'
  | 'capture'
  | 'castle'
  | 'promotion'
  | 'check'
  | 'checkmate'
  | 'victory'
  | 'defeat'
  | 'draw'
  | 'end'
  | 'illegal'
  | 'notify';

let ctx: AudioContext | null = null;
let noiseBuffer: AudioBuffer | null = null;
let enabled = true;
let volume = 0.75;
let unlocked = false;

const lastPlayedAt: Partial<Record<SoundKind, number>> = {};
const MIN_SPACING_MS = 45;

export function setSoundEnabled(on: boolean): void {
  enabled = Boolean(on);
}

export function isSoundEnabled(): boolean {
  return enabled;
}

export function setSoundVolume(next: number): void {
  if (!Number.isFinite(next)) return;
  volume = Math.max(0, Math.min(1, next));
}

export function getSoundVolume(): number {
  return volume;
}

/** Unlock WebAudio cleanly on the first user gesture (safe on iOS/Android). */
export function unlockAudio(): void {
  if (unlocked) return;
  unlocked = true;
  ensureCtx();
}

function ensureCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  try {
    if (!ctx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => { /* ignore until next gesture */ });
    }
    return ctx;
  } catch {
    return null;
  }
}

function getNoiseBuffer(ac: AudioContext): AudioBuffer | null {
  try {
    if (noiseBuffer && noiseBuffer.sampleRate === ac.sampleRate) return noiseBuffer;
    const len = Math.floor(ac.sampleRate * 0.12);
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      // Softened pink-ish noise for warm wooden contact transients
      const white = Math.random() * 2 - 1;
      last = (last + 0.12 * white) / 1.12;
      data[i] = last * 2.8;
    }
    noiseBuffer = buf;
    return buf;
  } catch {
    return null;
  }
}

function tone(
  ac: AudioContext,
  freq: number,
  endFreq: number,
  startOffset: number,
  duration: number,
  type: OscillatorType,
  gainPeak: number,
): void {
  const scaled = gainPeak * volume;
  if (scaled <= 0.0005) return;
  const t0 = ac.currentTime + startOffset;
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (endFreq !== freq) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), t0 + duration);
  }
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(scaled, t0 + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(gain).connect(ac.destination);
  osc.start(t0);
  osc.stop(t0 + duration + 0.03);
}

function woodTap(
  ac: AudioContext,
  startOffset: number,
  filterFreq: number,
  duration: number,
  gainPeak: number,
  q = 2.6,
): void {
  const scaled = gainPeak * volume;
  if (scaled <= 0.0005) return;
  const buf = getNoiseBuffer(ac);
  if (!buf) return;
  const t0 = ac.currentTime + startOffset;
  const src = ac.createBufferSource();
  src.buffer = buf;
  const filter = ac.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(filterFreq, t0);
  filter.Q.setValueAtTime(q, t0);
  const gain = ac.createGain();
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(scaled, t0 + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  src.connect(filter).connect(gain).connect(ac.destination);
  src.start(t0);
  src.stop(t0 + duration + 0.02);
}

export function playSound(kind: SoundKind): void {
  if (!enabled || volume <= 0.001) return;

  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const prev = lastPlayedAt[kind];
  if (prev !== undefined && now - prev < MIN_SPACING_MS) return;
  lastPlayedAt[kind] = now;

  const ac = ensureCtx();
  if (!ac) return;

  switch (kind) {
    case 'select':
      woodTap(ac, 0, 1450, 0.028, 0.14, 3.2);
      tone(ac, 460, 420, 0, 0.035, 'sine', 0.05);
      break;

    case 'move':
      // Crisp wooden piece placement on timber board
      woodTap(ac, 0, 920, 0.042, 0.34, 2.2);
      tone(ac, 195, 118, 0, 0.068, 'triangle', 0.22);
      break;

    case 'capture':
      // Sharper double-body clack for taking a piece
      woodTap(ac, 0, 1480, 0.048, 0.42, 2.5);
      woodTap(ac, 0.032, 680, 0.055, 0.28, 2.0);
      tone(ac, 260, 125, 0, 0.085, 'triangle', 0.24);
      break;

    case 'castle':
      // Two distinct wooden taps — king then rook settling
      woodTap(ac, 0, 880, 0.04, 0.32, 2.2);
      tone(ac, 190, 118, 0, 0.06, 'triangle', 0.2);
      woodTap(ac, 0.095, 1080, 0.045, 0.34, 2.4);
      tone(ac, 228, 138, 0.095, 0.07, 'triangle', 0.22);
      break;

    case 'promotion':
      // Warm rising triad over a soft wooden tap
      woodTap(ac, 0, 1020, 0.04, 0.28, 2.2);
      tone(ac, 440, 440, 0, 0.09, 'triangle', 0.12);
      tone(ac, 554.37, 554.37, 0.06, 0.1, 'triangle', 0.13);
      tone(ac, 659.25, 659.25, 0.12, 0.18, 'sine', 0.15);
      break;

    case 'check':
      // Clear warning double-ping (warm, never harsh)
      woodTap(ac, 0, 1200, 0.038, 0.26, 2.8);
      tone(ac, 587.33, 587.33, 0, 0.12, 'triangle', 0.15);
      tone(ac, 783.99, 783.99, 0.085, 0.16, 'sine', 0.16);
      break;

    case 'checkmate':
      // Dignified cadence
      woodTap(ac, 0, 760, 0.05, 0.3, 2.0);
      tone(ac, 392, 392, 0, 0.18, 'triangle', 0.17);
      tone(ac, 493.88, 493.88, 0.13, 0.18, 'triangle', 0.17);
      tone(ac, 587.33, 587.33, 0.26, 0.34, 'sine', 0.19);
      break;

    case 'victory':
      // Warm uplifting arpeggio (G major)
      tone(ac, 392, 392, 0, 0.16, 'triangle', 0.15);
      tone(ac, 493.88, 493.88, 0.11, 0.17, 'triangle', 0.15);
      tone(ac, 587.33, 587.33, 0.22, 0.2, 'triangle', 0.16);
      tone(ac, 783.99, 783.99, 0.34, 0.38, 'sine', 0.18);
      break;

    case 'defeat':
      // Gentle muted descending motif
      tone(ac, 329.63, 329.63, 0, 0.18, 'triangle', 0.14);
      tone(ac, 293.66, 293.66, 0.16, 0.18, 'triangle', 0.13);
      tone(ac, 246.94, 220, 0.32, 0.36, 'sine', 0.14);
      break;

    case 'draw':
      // Balanced neutral fifth resolution
      tone(ac, 392, 392, 0, 0.22, 'sine', 0.13);
      tone(ac, 587.33, 587.33, 0.14, 0.26, 'sine', 0.13);
      break;

    case 'end':
      tone(ac, 440, 440, 0, 0.16, 'triangle', 0.14);
      tone(ac, 523.25, 523.25, 0.14, 0.18, 'triangle', 0.14);
      tone(ac, 659.25, 659.25, 0.28, 0.32, 'sine', 0.15);
      break;

    case 'illegal':
      // Soft low double-thud
      tone(ac, 145, 115, 0, 0.075, 'triangle', 0.13);
      tone(ac, 128, 102, 0.08, 0.085, 'triangle', 0.1);
      break;

    case 'notify':
      // Subtle social chime for chat, draw offer, rematch, or friend joining
      tone(ac, 659.25, 659.25, 0, 0.08, 'sine', 0.09);
      tone(ac, 880, 880, 0.075, 0.12, 'sine', 0.1);
      break;
  }
}

/** Reset throttle state (used by unit tests). */
export function _resetSoundStateForTests(): void {
  for (const k of Object.keys(lastPlayedAt) as SoundKind[]) {
    delete lastPlayedAt[k];
  }
  enabled = true;
  volume = 0.75;
}
