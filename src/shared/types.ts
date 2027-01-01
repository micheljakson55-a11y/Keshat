/**
 * Shared types for «كشات» (Keshat).
 *
 * Everything in this file is plain JSON-safe data: a {@link GameState} can be
 * stored as-is in a Durable Object / database and sent to clients over the
 * wire without any class instances, functions, or `Date` objects.
 *
 * Time convention: all timestamps are epoch milliseconds (`*Ms` suffix) and
 * are always injected by the caller — core logic never calls `Date.now()`,
 * so the server stays authoritative and the logic stays deterministic in
 * tests.
 */

/** A side of the board. (chess.js uses 'w'/'b' internally; we do not.) */
export type Color = 'white' | 'black';

/** The opposite colour. */
export function opposite(color: Color): Color {
  return color === 'white' ? 'black' : 'white';
}

/** Rating / matchmaking category, derived from the time control. */
export type TimeControlCategory = 'bullet' | 'blitz' | 'rapid' | 'classical';

/**
 * A clock setting. `initialMs` is each player's starting time,
 * `incrementMs` is added to a player's clock after each of their moves
 * (Fischer increment; 0 = sudden death).
 */
export interface TimeControl {
  initialMs: number;
  incrementMs: number;
  category: TimeControlCategory;
}

/**
 * Lifecycle of a game:
 * - `waiting`  — created, at least one seat still empty; clocks not running.
 * - `active`   — both players seated; the side to move's clock is running.
 * - `finished` — `result` is set; clocks are frozen.
 */
export type GameStatus = 'waiting' | 'active' | 'finished';

/** Why a game ended. `winner === null` in the result means a draw. */
export type ResultReason =
  | 'checkmate'
  | 'stalemate'
  | 'resignation'
  | 'timeout'
  /** Flag fell, but the opponent has no mating material (K, K+B or K+N) → draw. */
  | 'timeout_vs_insufficient_material'
  | 'draw_agreement'
  | 'insufficient_material'
  | 'threefold_repetition'
  | 'fifty_move_rule'
  | 'aborted';

/** Final outcome of a finished game. Scores are from White's perspective. */
export interface GameResult {
  /** Winning side, or `null` for a draw. */
  winner: Color | null;
  /** Winning player's id, or `null` for a draw / aborted game. */
  winnerId: string | null;
  reason: ResultReason;
  /** 1, 0.5 or 0 — White's score. */
  scoreWhite: number;
  /** 1, 0.5 or 0 — Black's score. */
  scoreBlack: number;
}

/** Public identity of a seated player (safe to send to any client). */
export interface PlayerInfo {
  id: string;
  displayName: string;
  /** Display rating in this game's category, if known (rounded). */
  rating?: number;
  avatarUrl?: string;
  isGuest?: boolean;
}

/** A move as sent by a client. Squares are algebraic, e.g. `"e2"` → `"e4"`. */
export interface MoveInput {
  from: string;
  to: string;
  /**
   * Promotion piece: 'q' | 'r' | 'b' | 'n'. If a pawn reaches the last rank
   * and this is omitted, the move auto-promotes to a queen.
   */
  promotion?: 'q' | 'r' | 'b' | 'n';
}

/** One played move, as recorded in the game history. */
export interface MoveRecord {
  /** 1-based half-move number. */
  ply: number;
  color: Color;
  playerId: string;
  from: string;
  to: string;
  promotion?: 'q' | 'r' | 'b' | 'n';
  /** Standard algebraic notation, e.g. "Nf3", "exd8=Q#". */
  san: string;
  /** Long algebraic notation, e.g. "g1f3". */
  lan: string;
  piece: 'p' | 'n' | 'b' | 'r' | 'q' | 'k';
  captured?: 'p' | 'n' | 'b' | 'r' | 'q' | 'k';
  fenBefore: string;
  fenAfter: string;
  /** Epoch ms when the server accepted the move. */
  movedAtMs: number;
  /** Time the mover spent thinking on this move. */
  elapsedMs: number;
  /** Mover's remaining clock after elapsed time and increment. */
  clockMsAfter: number;
}

/**
 * Stored clock state. `whiteMs`/`blackMs` are the remaining times as of
 * `lastMoveAtMs`; the running side's live remaining time is
 * `stored - (now - lastMoveAtMs)`. See `getClock()` in clock.ts.
 */
export interface ClockState {
  whiteMs: number;
  blackMs: number;
  /** When the clock last switched (game start or last move); null if not started. */
  lastMoveAtMs: number | null;
  /** Whose clock is currently ticking; null when waiting/finished. */
  running: Color | null;
}

/**
 * The complete, JSON-safe state of one game. This is both the server's
 * authoritative record (persist it in the Durable Object) and the snapshot
 * sent to clients. Use `getSnapshot(state, nowMs)` to get a copy whose clock
 * values are resolved to "right now" for display.
 */
export interface GameState {
  /** Schema version, for future migrations of stored games. */
  version: 1;
  id: string;
  status: GameStatus;
  timeControl: TimeControl;
  /** Whether this game counts toward ratings. */
  rated: boolean;
  players: {
    white: PlayerInfo | null;
    black: PlayerInfo | null;
  };
  /** FEN the game started from (standard start position unless custom). */
  initialFen: string;
  /** Current position. */
  fen: string;
  /** Side to move (meaningful while active). */
  turn: Color;
  moves: MoveRecord[];
  clock: ClockState;
  /** Side that has an outstanding draw offer, if any. */
  drawOfferBy: Color | null;
  /** Ply count at which each side's draw offer was last declined (for cooldown). */
  drawLastDeclinedAtPly?: { white: number | null; black: number | null };
  /**
   * Side that has an outstanding takeback (تراجع) request, if any. The
   * opponent may accept (rewind to before the requester's last move),
   * decline, or let it expire; any move cancels it. See game.ts.
   */
  takebackOfferBy: Color | null;
  /** Epoch ms when the outstanding takeback request was made; null if none. */
  takebackOfferedAtMs: number | null;
  /** Takeback requests made per side this game (capped; see game.ts). */
  takebackRequests: { white: number; black: number };
  /**
   * Epoch ms when each side's takeback request was last declined, keyed by
   * the *requesting* side (drives that side's re-request cooldown).
   */
  takebackLastDeclinedAtMs: { white: number | null; black: number | null };
  /** Side that has offered a rematch (only meaningful once finished). */
  rematchOfferBy: Color | null;
  result: GameResult | null;
  createdAtMs: number;
  startedAtMs: number | null;
  finishedAtMs: number | null;
  /** Id of the previous game in a rematch series, if this is a rematch. */
  rematchOf: string | null;
  /** 1 for the first game between the pair, +1 per rematch. */
  gameNumber: number;
}

/** Alias emphasising that a GameState is itself the wire/storage snapshot. */
export type GameSnapshot = GameState;

/** Machine-readable error codes returned by game actions (never thrown). */
export type GameErrorCode =
  | 'game_not_found'
  | 'game_not_active'
  | 'game_already_finished'
  | 'game_full'
  | 'already_joined'
  | 'not_a_player'
  | 'not_your_turn'
  | 'illegal_move'
  | 'invalid_move_format'
  | 'invalid_time_control'
  | 'invalid_fen'
  | 'timeout'
  | 'not_timed_out'
  | 'no_draw_offer'
  | 'draw_already_offered'
  | 'draw_cooldown'
  | 'cannot_accept_own_draw_offer'
  | 'no_takeback_offer'
  | 'takeback_already_offered'
  | 'cannot_accept_own_takeback_offer'
  | 'takeback_no_moves'
  | 'takeback_limit_reached'
  | 'takeback_cooldown'
  | 'takeback_expired'
  | 'no_rematch_offer'
  | 'cannot_accept_own_rematch_offer'
  | 'corrupt_state';

/**
 * Result of a game action. Illegal actions return `{ ok: false, error }`
 * instead of throwing. `state` is always present: on failure it is the
 * unchanged state — except for `error: 'timeout'`, where the returned state
 * is the newly finished game, and `error: 'takeback_expired'`, where the
 * returned state has the stale takeback request cleared; both **must be
 * persisted/broadcast**.
 */
export type GameActionResult<Extra = Record<never, never>> =
  | ({ ok: true; state: GameState } & Extra)
  | { ok: false; state: GameState; error: GameErrorCode; message: string };
