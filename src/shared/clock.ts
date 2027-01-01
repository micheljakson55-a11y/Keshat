/**
 * Clock maths and time-control helpers.
 *
 * The clock is timestamp-based, never tick-counted: the stored state holds
 * each side's remaining time as of the last move, and the live value is
 * derived from `nowMs`. This makes it immune to timer drift, tab throttling
 * and Durable Object hibernation — the server only needs `now` at the moment
 * a move/claim arrives.
 */
import type { ClockState, Color, GameState, TimeControl, TimeControlCategory } from './types.js';

/**
 * Category from estimated game length: `initial + 40 × increment`
 * (the usual lichess-style estimate for a 40-move game).
 * bullet < 3 min ≤ blitz < 10 min ≤ rapid < 60 min ≤ classical.
 */
export function classifyTimeControl(initialMs: number, incrementMs: number): TimeControlCategory {
  const estimatedMs = initialMs + 40 * incrementMs;
  if (estimatedMs < 3 * 60_000) return 'bullet';
  if (estimatedMs < 10 * 60_000) return 'blitz';
  if (estimatedMs < 60 * 60_000) return 'rapid';
  return 'classical';
}

/** Build a TimeControl from friendly units, deriving the category. */
export function makeTimeControl(initialMinutes: number, incrementSeconds = 0): TimeControl {
  const initialMs = Math.round(initialMinutes * 60_000);
  const incrementMs = Math.round(incrementSeconds * 1000);
  return { initialMs, incrementMs, category: classifyTimeControl(initialMs, incrementMs) };
}

/** Common presets offered in the lobby. Keys are "minutes+incrementSeconds". */
export const TIME_CONTROL_PRESETS: Record<string, TimeControl> = {
  '1+0': makeTimeControl(1, 0),
  '2+1': makeTimeControl(2, 1),
  '3+0': makeTimeControl(3, 0),
  '3+2': makeTimeControl(3, 2),
  '5+0': makeTimeControl(5, 0),
  '5+3': makeTimeControl(5, 3),
  '10+0': makeTimeControl(10, 0),
  '10+5': makeTimeControl(10, 5),
  '15+10': makeTimeControl(15, 10),
  '30+0': makeTimeControl(30, 0),
};

const CATEGORIES: readonly TimeControlCategory[] = ['bullet', 'blitz', 'rapid', 'classical'];

export function isValidTimeControl(tc: TimeControl): boolean {
  return (
    !!tc &&
    typeof tc === 'object' &&
    Number.isFinite(tc.initialMs) &&
    Number.isFinite(tc.incrementMs) &&
    tc.initialMs > 0 &&
    tc.incrementMs >= 0 &&
    CATEGORIES.includes(tc.category)
  );
}

/** Live clock reading at `nowMs`. */
export interface ClockReading {
  whiteMs: number;
  blackMs: number;
  running: Color | null;
  /** Side whose time has run out (remaining ≤ 0), if any. */
  flagged: Color | null;
}

/**
 * Resolve a stored clock to live remaining times at `nowMs`.
 * Pure: does not mutate state and does not end the game — use
 * `claimTimeout()` / `applyMove()` in game.ts to actually finish on flag.
 * Clock skew (now before the last move) is clamped to zero elapsed.
 */
export function readClock(clock: ClockState, nowMs: number): ClockReading {
  let { whiteMs, blackMs } = clock;
  if (clock.running !== null && clock.lastMoveAtMs !== null) {
    const elapsed = Math.max(0, nowMs - clock.lastMoveAtMs);
    if (clock.running === 'white') whiteMs -= elapsed;
    else blackMs -= elapsed;
  }
  whiteMs = Math.max(0, whiteMs);
  blackMs = Math.max(0, blackMs);
  let flagged: Color | null = null;
  if (clock.running === 'white' && whiteMs <= 0) flagged = 'white';
  if (clock.running === 'black' && blackMs <= 0) flagged = 'black';
  return { whiteMs, blackMs, running: clock.running, flagged };
}

/** Convenience: live clock reading for a whole game state. */
export function getClock(state: GameState, nowMs: number): ClockReading {
  return readClock(state.clock, nowMs);
}

/**
 * Format remaining time for display: "5:03", "0:09.4" under 20 seconds
 * (tenths matter in bullet), "1:02:03" over an hour.
 */
export function formatClock(ms: number): string {
  const clamped = Math.max(0, ms);
  const totalSeconds = Math.floor(clamped / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${ss}`;
  if (clamped < 20_000) {
    const tenths = Math.floor((clamped % 1000) / 100);
    return `${minutes}:${ss}.${tenths}`;
  }
  return `${minutes}:${ss}`;
}
