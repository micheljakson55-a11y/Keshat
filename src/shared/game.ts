/**
 * Server-authoritative game state machine for «كشات».
 *
 * Design rules:
 * - Pure functions over a plain JSON {@link GameState}. Every action takes
 *   the current state plus an injected `nowMs` and returns a
 *   {@link GameActionResult}; inputs are never mutated and `Date.now()` is
 *   never called, so the same code runs in a Durable Object, in the browser
 *   (for optimistic display) and in tests.
 * - Illegal actions return `{ ok: false, error, state }`, they never throw.
 *   The one case where a failed action still changes the state is a flag
 *   fall discovered while attempting a move (`error: 'timeout'`): the
 *   returned state is the finished game and must be persisted/broadcast.
 * - chess.js is the rules engine. Positions are rebuilt by replaying the
 *   move list from `initialFen`, because threefold repetition needs the
 *   full history, not just the current FEN.
 * - Clocks are timestamp-based (see clock.ts). A player's clock starts
 *   running when both seats are filled; increment is added after each move.
 *   Draws by stalemate / insufficient material / threefold / 50-move rule
 *   end the game automatically (online-chess convention), no claim needed.
 */
import { Chess } from 'chess.js';
import { getClock, isValidTimeControl, readClock } from './clock.js';
import {
  opposite,
  type Color,
  type GameActionResult,
  type GameErrorCode,
  type GameResult,
  type GameState,
  type MoveInput,
  type MoveRecord,
  type PlayerInfo,
  type ResultReason,
  type TimeControl,
} from './types.js';

export const STARTING_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

/** Takeback (تراجع) limits: requests per player per game… */
export const TAKEBACK_MAX_REQUESTS = 3;
/** …minimum wait after your request is declined before asking again… */
export const TAKEBACK_COOLDOWN_MS = 30_000;
/** …and how long a request stays open before it expires unanswered. */
export const TAKEBACK_OFFER_TTL_MS = 30_000;

/** Minimum half-moves (plies) before re-offering a draw after a decline. */
export const DRAW_COOLDOWN_PLIES = 10;

const SQUARE_RE = /^[a-h][1-8]$/;
const PROMOTIONS = ['q', 'r', 'b', 'n'] as const;

/* ------------------------------------------------------------------ */
/* Internal helpers                                                    */
/* ------------------------------------------------------------------ */

function clone(state: GameState): GameState {
  const next = structuredClone(state);
  // States stored before takeback/draw-cooldown existed lack these fields;
  // filling defaults here keeps invariants consistent everywhere.
  next.drawLastDeclinedAtPly ??= { white: null, black: null };
  next.takebackOfferBy ??= null;
  next.takebackOfferedAtMs ??= null;
  next.takebackRequests ??= { white: 0, black: 0 };
  next.takebackLastDeclinedAtMs ??= { white: null, black: null };
  return next;
}

function fail<Extra = Record<never, never>>(
  state: GameState,
  error: GameErrorCode,
  message: string,
): GameActionResult<Extra> {
  return { ok: false, state, error, message };
}

function toChessColor(color: Color): 'w' | 'b' {
  return color === 'white' ? 'w' : 'b';
}

function fromChessColor(color: 'w' | 'b'): Color {
  return color === 'w' ? 'white' : 'black';
}

/** Rebuild a chess.js instance with full history (for repetition/PGN). */
function loadChess(state: Pick<GameState, 'initialFen' | 'moves'>): Chess {
  const chess = new Chess(state.initialFen);
  for (const move of state.moves) {
    chess.move({ from: move.from, to: move.to, promotion: move.promotion });
  }
  return chess;
}

export function colorOfPlayer(state: GameState, playerId: string): Color | null {
  if (state.players.white?.id === playerId) return 'white';
  if (state.players.black?.id === playerId) return 'black';
  return null;
}

function makeResult(state: GameState, winner: Color | null, reason: ResultReason): GameResult {
  return {
    winner,
    winnerId: winner ? (state.players[winner]?.id ?? null) : null,
    reason,
    scoreWhite: winner === null ? 0.5 : winner === 'white' ? 1 : 0,
    scoreBlack: winner === null ? 0.5 : winner === 'black' ? 1 : 0,
  };
}

/** Freeze clocks at `nowMs` and mark the game finished. Mutates the clone. */
function finish(state: GameState, winner: Color | null, reason: ResultReason, nowMs: number): void {
  const reading = readClock(state.clock, nowMs);
  state.clock = {
    whiteMs: reading.whiteMs,
    blackMs: reading.blackMs,
    lastMoveAtMs: null,
    running: null,
  };
  state.status = 'finished';
  state.result = makeResult(state, winner, reason);
  state.finishedAtMs = nowMs;
  state.drawOfferBy = null;
  state.takebackOfferBy = null;
  state.takebackOfferedAtMs = null;
}

/**
 * Does `color` have mating material in this FEN? Simplified online rule:
 * a bare king, or king + single minor piece (bishop/knight), cannot deliver
 * checkmate, so a flag fall against them is a draw instead of a loss.
 */
export function hasMatingMaterial(fen: string, color: Color): boolean {
  const board = fen.split(' ')[0] ?? '';
  const pieces: string[] = [];
  for (const ch of board) {
    if (!/[a-zA-Z]/.test(ch)) continue;
    const isWhitePiece = ch === ch.toUpperCase();
    if ((color === 'white') === isWhitePiece) pieces.push(ch.toLowerCase());
  }
  const nonKing = pieces.filter((p) => p !== 'k');
  if (nonKing.length === 0) return false;
  if (nonKing.length === 1 && (nonKing[0] === 'b' || nonKing[0] === 'n')) return false;
  return true;
}

/** Finish the game if the running clock has flagged at `nowMs`. */
function settleTimeout(state: GameState, nowMs: number): boolean {
  if (state.status !== 'active') return false;
  const { flagged } = readClock(state.clock, nowMs);
  if (!flagged) return false;
  const opponent = opposite(flagged);
  if (hasMatingMaterial(state.fen, opponent)) {
    finish(state, opponent, 'timeout', nowMs);
  } else {
    finish(state, null, 'timeout_vs_insufficient_material', nowMs);
  }
  return true;
}

/** Terminal-position check after a move (mate, stalemate, automatic draws). */
function settlePosition(state: GameState, chess: Chess, nowMs: number): void {
  if (chess.isCheckmate()) {
    finish(state, opposite(state.turn), 'checkmate', nowMs);
  } else if (chess.isStalemate()) {
    finish(state, null, 'stalemate', nowMs);
  } else if (chess.isInsufficientMaterial()) {
    finish(state, null, 'insufficient_material', nowMs);
  } else if (chess.isThreefoldRepetition()) {
    finish(state, null, 'threefold_repetition', nowMs);
  } else if (chess.isDrawByFiftyMoves()) {
    finish(state, null, 'fifty_move_rule', nowMs);
  }
}

function maybeStart(state: GameState, nowMs: number): void {
  if (state.status === 'waiting' && state.players.white && state.players.black) {
    state.status = 'active';
    state.startedAtMs = nowMs;
    state.clock.lastMoveAtMs = nowMs;
    state.clock.running = state.turn;
    // A custom start position that is already checkmate/stalemate has no
    // legal move to settle it later — finish now instead of leaving an
    // "active" game that can only end by resign/timeout. (Insufficient
    // material / fifty-move positions keep the existing convention of
    // settling after the next move, since moves still exist there.)
    const chess = loadChess(state);
    if (chess.isCheckmate()) finish(state, opposite(state.turn), 'checkmate', nowMs);
    else if (chess.isStalemate()) finish(state, null, 'stalemate', nowMs);
  }
}

/* ------------------------------------------------------------------ */
/* Creation / joining                                                  */
/* ------------------------------------------------------------------ */

export interface CreateGameOptions {
  id: string;
  timeControl: TimeControl;
  /** Injected creation time (epoch ms). */
  nowMs: number;
  white?: PlayerInfo | null;
  black?: PlayerInfo | null;
  /** Defaults to true. Casual games pass false. */
  rated?: boolean;
  /** Custom start position (e.g. puzzles / odds games). Defaults to standard. */
  initialFen?: string;
  rematchOf?: string | null;
  gameNumber?: number;
}

/**
 * Create a game. With both players seated it starts immediately (White's
 * clock — or the side to move in a custom FEN — starts running); with a
 * seat empty it waits for {@link joinGame}.
 * Throws only on programmer error (invalid time control / FEN).
 */
export function createGame(opts: CreateGameOptions): GameState {
  if (!isValidTimeControl(opts.timeControl)) {
    throw new RangeError('createGame: timeControl.initialMs must be > 0 and incrementMs >= 0');
  }
  const initialFen = opts.initialFen ?? STARTING_FEN;
  let chess: Chess;
  try {
    chess = new Chess(initialFen);
  } catch {
    throw new RangeError(`createGame: invalid initialFen: ${initialFen}`);
  }
  const state: GameState = {
    version: 1,
    id: opts.id,
    status: 'waiting',
    timeControl: { ...opts.timeControl },
    rated: opts.rated ?? true,
    players: {
      white: opts.white ? { ...opts.white } : null,
      black: opts.black ? { ...opts.black } : null,
    },
    initialFen,
    fen: chess.fen(),
    turn: fromChessColor(chess.turn()),
    moves: [],
    clock: {
      whiteMs: opts.timeControl.initialMs,
      blackMs: opts.timeControl.initialMs,
      lastMoveAtMs: null,
      running: null,
    },
    drawOfferBy: null,
    drawLastDeclinedAtPly: { white: null, black: null },
    takebackOfferBy: null,
    takebackOfferedAtMs: null,
    takebackRequests: { white: 0, black: 0 },
    takebackLastDeclinedAtMs: { white: null, black: null },
    rematchOfferBy: null,
    result: null,
    createdAtMs: opts.nowMs,
    startedAtMs: null,
    finishedAtMs: null,
    rematchOf: opts.rematchOf ?? null,
    gameNumber: opts.gameNumber ?? 1,
  };
  maybeStart(state, opts.nowMs);
  return state;
}

/**
 * Seat a player in a waiting game. Takes the empty seat (or
 * `preferredColor` if it is free). The game starts — and the clock starts
 * running — as soon as both seats are filled.
 */
export function joinGame(
  state: GameState,
  player: PlayerInfo,
  nowMs: number,
  preferredColor?: Color,
): GameActionResult {
  const next = clone(state);
  if (next.status === 'finished') return fail(next, 'game_already_finished', 'Game is finished');
  if (
    !player ||
    typeof player.id !== 'string' ||
    player.id.length === 0 ||
    typeof player.displayName !== 'string'
  ) {
    return fail(next, 'not_a_player', 'Invalid player info');
  }
  if (colorOfPlayer(next, player.id)) return fail(next, 'already_joined', 'Player already seated');
  let seat: Color | null = null;
  if (preferredColor && !next.players[preferredColor]) seat = preferredColor;
  else if (!next.players.white) seat = 'white';
  else if (!next.players.black) seat = 'black';
  if (!seat) return fail(next, 'game_full', 'Both seats are taken');
  next.players[seat] = { ...player };
  maybeStart(next, nowMs);
  return { ok: true, state: next };
}

/* ------------------------------------------------------------------ */
/* Moves                                                               */
/* ------------------------------------------------------------------ */

/**
 * Apply a move, server-authoritatively: checks the game is active, the
 * player is seated, it is their turn, their flag has not fallen, and the
 * move is legal. On success the mover's clock is charged the elapsed time
 * and credited the increment, and terminal positions finish the game.
 *
 * If the mover's flag has already fallen, returns
 * `{ ok: false, error: 'timeout', state: <finished game> }` — persist and
 * broadcast that state.
 */
export function applyMove(
  state: GameState,
  playerId: string,
  move: MoveInput,
  nowMs: number,
): GameActionResult<{ move: MoveRecord }> {
  const next = clone(state);
  if (next.status === 'finished') return fail(next, 'game_already_finished', 'Game is finished');
  if (next.status !== 'active') return fail(next, 'game_not_active', 'Game has not started');
  const color = colorOfPlayer(next, playerId);
  if (!color) return fail(next, 'not_a_player', 'Player is not seated in this game');
  if (color !== next.turn) return fail(next, 'not_your_turn', `It is ${next.turn}'s move`);
  if (
    !move ||
    typeof move.from !== 'string' ||
    typeof move.to !== 'string' ||
    !SQUARE_RE.test(move.from) ||
    !SQUARE_RE.test(move.to)
  ) {
    return fail(next, 'invalid_move_format', 'Squares must look like "e2"');
  }
  if (move.promotion !== undefined && !PROMOTIONS.includes(move.promotion)) {
    return fail(next, 'invalid_move_format', 'Promotion must be q, r, b or n');
  }

  // Flag check comes before legality: a move played after time expires
  // does not count, however good it was.
  const reading = readClock(next.clock, nowMs);
  if (reading.flagged === color) {
    settleTimeout(next, nowMs);
    return fail(next, 'timeout', `${color} ran out of time`);
  }

  const chess = loadChess(next);
  const fenBefore = chess.fen();
  // Auto-queen when a pawn reaches the last rank without a promotion choice.
  let promotion = move.promotion;
  if (!promotion) {
    const piece = chess.get(move.from as Parameters<Chess['get']>[0]);
    const lastRank = color === 'white' ? '8' : '1';
    if (piece?.type === 'p' && move.to[1] === lastRank) promotion = 'q';
  }
  let played;
  try {
    played = chess.move({ from: move.from, to: move.to, promotion });
  } catch {
    return fail(next, 'illegal_move', `${move.from}-${move.to} is not legal here`);
  }

  const elapsedMs =
    next.clock.lastMoveAtMs === null ? 0 : Math.max(0, nowMs - next.clock.lastMoveAtMs);
  const remainingBefore = color === 'white' ? reading.whiteMs : reading.blackMs;
  const clockMsAfter = remainingBefore + next.timeControl.incrementMs;

  const record: MoveRecord = {
    ply: next.moves.length + 1,
    color,
    playerId,
    from: played.from,
    to: played.to,
    ...(played.promotion
      ? { promotion: played.promotion as NonNullable<MoveInput['promotion']> }
      : {}),
    san: played.san,
    lan: played.lan,
    piece: played.piece,
    ...(played.captured ? { captured: played.captured } : {}),
    fenBefore,
    fenAfter: played.after,
    movedAtMs: nowMs,
    elapsedMs,
    clockMsAfter,
  };
  next.moves.push(record);
  next.fen = played.after;
  next.turn = fromChessColor(chess.turn());
  // Moving instead of accepting a draw offer declines it implicitly.
  if (next.drawOfferBy && next.drawOfferBy !== color) {
    next.drawLastDeclinedAtPly![next.drawOfferBy] = next.moves.length;
    next.drawOfferBy = null;
  }
  // Any move cancels a pending takeback request, whoever made it: the
  // position it asked to rewind to no longer exists.
  next.takebackOfferBy = null;
  next.takebackOfferedAtMs = null;

  next.clock = {
    whiteMs: color === 'white' ? clockMsAfter : reading.whiteMs,
    blackMs: color === 'black' ? clockMsAfter : reading.blackMs,
    lastMoveAtMs: nowMs,
    running: next.turn,
  };

  settlePosition(next, chess, nowMs);
  return { ok: true, state: next, move: record };
}

/** Legal moves in the current position (optionally from one square). */
export function getLegalMoves(
  state: GameState,
  square?: string,
): Array<MoveInput & { san: string }> {
  if (state.status !== 'active') return [];
  const chess = loadChess(state);
  const moves = square
    ? chess.moves({ square: square as Parameters<Chess['moves']>[0]['square'], verbose: true })
    : chess.moves({ verbose: true });
  return moves.map((m) => ({
    from: m.from,
    to: m.to,
    ...(m.promotion
      ? { promotion: m.promotion as NonNullable<MoveInput['promotion']> }
      : {}),
    san: m.san,
  }));
}

export function isInCheck(state: GameState): boolean {
  return loadChess(state).isCheck();
}

/* ------------------------------------------------------------------ */
/* Resign / draw offers / timeout                                      */
/* ------------------------------------------------------------------ */

/**
 * Resign. In a waiting game this aborts the game (no winner); in an active
 * game the opponent wins. If the resigning side's flag already fell, the
 * timeout result takes precedence (it can differ: draw vs insufficient
 * mating material).
 */
export function resign(state: GameState, playerId: string, nowMs: number): GameActionResult {
  const next = clone(state);
  if (next.status === 'finished') return fail(next, 'game_already_finished', 'Game is finished');
  const color = colorOfPlayer(next, playerId);
  if (!color) return fail(next, 'not_a_player', 'Player is not seated in this game');
  if (next.status === 'waiting') {
    finish(next, null, 'aborted', nowMs);
    return { ok: true, state: next };
  }
  if (settleTimeout(next, nowMs)) return { ok: true, state: next };
  finish(next, opposite(color), 'resignation', nowMs);
  return { ok: true, state: next };
}

/** Offer a draw. The opponent may accept, decline, or decline by moving. */
export function offerDraw(state: GameState, playerId: string, nowMs: number): GameActionResult {
  const next = clone(state);
  if (next.status !== 'active') return fail(next, 'game_not_active', 'Game is not active');
  const color = colorOfPlayer(next, playerId);
  if (!color) return fail(next, 'not_a_player', 'Player is not seated in this game');
  if (settleTimeout(next, nowMs)) return fail(next, 'timeout', 'Flag fell before the offer');
  if (next.drawOfferBy === color) return fail(next, 'draw_already_offered', 'Draw already offered');
  if (next.drawOfferBy === opposite(color)) {
    // Offering back counts as accepting.
    finish(next, null, 'draw_agreement', nowMs);
    return { ok: true, state: next };
  }
  const declinedAtPly = next.drawLastDeclinedAtPly?.[color] ?? null;
  if (declinedAtPly !== null && next.moves.length - declinedAtPly < DRAW_COOLDOWN_PLIES) {
    return fail(next, 'draw_cooldown', `Wait ${DRAW_COOLDOWN_PLIES} plies before offering a draw again`);
  }
  next.drawOfferBy = color;
  return { ok: true, state: next };
}

/** Accept the opponent's draw offer. */
export function acceptDraw(state: GameState, playerId: string, nowMs: number): GameActionResult {
  const next = clone(state);
  if (next.status !== 'active') return fail(next, 'game_not_active', 'Game is not active');
  const color = colorOfPlayer(next, playerId);
  if (!color) return fail(next, 'not_a_player', 'Player is not seated in this game');
  if (!next.drawOfferBy) return fail(next, 'no_draw_offer', 'No draw offer to accept');
  if (next.drawOfferBy === color) {
    return fail(next, 'cannot_accept_own_draw_offer', 'You offered this draw');
  }
  if (settleTimeout(next, nowMs)) return fail(next, 'timeout', 'Flag fell before acceptance');
  finish(next, null, 'draw_agreement', nowMs);
  return { ok: true, state: next };
}

/** Decline the opponent's draw offer (the offerer may also withdraw it). */
export function declineDraw(state: GameState, playerId: string): GameActionResult {
  const next = clone(state);
  if (next.status !== 'active') return fail(next, 'game_not_active', 'Game is not active');
  const color = colorOfPlayer(next, playerId);
  if (!color) return fail(next, 'not_a_player', 'Player is not seated in this game');
  if (!next.drawOfferBy) return fail(next, 'no_draw_offer', 'No draw offer to decline');
  if (next.drawOfferBy !== color) {
    next.drawLastDeclinedAtPly![next.drawOfferBy] = next.moves.length;
  }
  next.drawOfferBy = null;
  return { ok: true, state: next };
}

/* ------------------------------------------------------------------ */
/* Takeback (تراجع)                                                    */
/* ------------------------------------------------------------------ */

/**
 * Takeback is consent-based undo for mistakes: a player asks, the opponent
 * decides. Rules (enforced here, so rated and casual behave identically):
 * - Active games only; the requester must have made at least one move.
 * - Accepting rewinds to just before the requester's last move: one ply if
 *   the opponent has not replied yet, a full round (two plies) if they
 *   have. It is the requester's turn again either way.
 * - Both clocks are restored to the snapshot from the start of that turn
 *   (each side's remaining time after their last surviving move, or the
 *   initial time), and the requester's clock restarts at acceptance. The
 *   thinking time spent on the rewound move(s) is refunded to both sides;
 *   time spent negotiating is charged to nobody on accept, while on
 *   decline/expiry the clocks simply kept running as usual.
 * - At most {@link TAKEBACK_MAX_REQUESTS} requests per player per game
 *   (every request counts, however it ends), and after a decline the
 *   requester waits {@link TAKEBACK_COOLDOWN_MS} before asking again.
 * - A request expires after {@link TAKEBACK_OFFER_TTL_MS} unanswered, and
 *   any move by either side cancels it (see applyMove). Expiry/cancel do
 *   not trigger the decline cooldown.
 */

function takebackExpired(state: GameState, nowMs: number): boolean {
  return (
    state.takebackOfferBy !== null &&
    state.takebackOfferedAtMs !== null &&
    nowMs >= state.takebackOfferedAtMs + TAKEBACK_OFFER_TTL_MS
  );
}

function clearTakebackOffer(state: GameState): void {
  state.takebackOfferBy = null;
  state.takebackOfferedAtMs = null;
}

/**
 * Ask the opponent to allow undoing your last move. On success the request
 * is outstanding until the opponent accepts/declines, it expires, or a
 * move cancels it.
 */
export function offerTakeback(
  state: GameState,
  playerId: string,
  nowMs: number,
): GameActionResult {
  const next = clone(state);
  if (next.status === 'finished') return fail(next, 'game_already_finished', 'Game is finished');
  if (next.status !== 'active') return fail(next, 'game_not_active', 'Game is not active');
  const color = colorOfPlayer(next, playerId);
  if (!color) return fail(next, 'not_a_player', 'Player is not seated in this game');
  if (settleTimeout(next, nowMs)) return fail(next, 'timeout', 'Flag fell before the request');
  if (takebackExpired(next, nowMs)) clearTakebackOffer(next);
  if (next.takebackOfferBy === color) {
    return fail(next, 'takeback_already_offered', 'Takeback already requested');
  }
  if (next.takebackOfferBy === opposite(color)) {
    return fail(next, 'takeback_already_offered', "Opponent's takeback request is still pending");
  }
  if (!next.moves.some((move) => move.color === color)) {
    return fail(next, 'takeback_no_moves', 'You have not made a move to take back');
  }
  if (next.takebackRequests[color] >= TAKEBACK_MAX_REQUESTS) {
    return fail(next, 'takeback_limit_reached', 'Takeback request limit reached for this game');
  }
  const declinedAt = next.takebackLastDeclinedAtMs[color];
  if (declinedAt !== null && nowMs - declinedAt < TAKEBACK_COOLDOWN_MS) {
    return fail(next, 'takeback_cooldown', 'Wait before requesting another takeback');
  }
  next.takebackOfferBy = color;
  next.takebackOfferedAtMs = nowMs;
  next.takebackRequests[color] += 1;
  return { ok: true, state: next };
}

/**
 * Accept the opponent's takeback request: truncate the move history back
 * to before their last move and restore both clocks to that turn's
 * snapshot (see the section header). Returns `rewoundPlies` (1 or 2) and
 * `takebackBy` (the requesting side, now to move again).
 *
 * If the request has already expired, returns
 * `{ ok: false, error: 'takeback_expired', state: <request cleared> }` —
 * persist/broadcast that state, like the timeout case.
 */
export function acceptTakeback(
  state: GameState,
  playerId: string,
  nowMs: number,
): GameActionResult<{ rewoundPlies: number; takebackBy: Color }> {
  const next = clone(state);
  if (next.status === 'finished') return fail(next, 'game_already_finished', 'Game is finished');
  if (next.status !== 'active') return fail(next, 'game_not_active', 'Game is not active');
  const color = colorOfPlayer(next, playerId);
  if (!color) return fail(next, 'not_a_player', 'Player is not seated in this game');
  if (!next.takebackOfferBy) return fail(next, 'no_takeback_offer', 'No takeback request to accept');
  if (next.takebackOfferBy === color) {
    return fail(next, 'cannot_accept_own_takeback_offer', 'You requested this takeback');
  }
  // A flag that fell while negotiating stands: takeback cannot rescue it.
  if (settleTimeout(next, nowMs)) return fail(next, 'timeout', 'Flag fell before acceptance');
  if (takebackExpired(next, nowMs)) {
    clearTakebackOffer(next);
    return fail(next, 'takeback_expired', 'The takeback request has expired');
  }

  const requester = next.takebackOfferBy;
  let lastOwn = -1;
  for (let i = next.moves.length - 1; i >= 0; i--) {
    if (next.moves[i]!.color === requester) {
      lastOwn = i;
      break;
    }
  }
  if (lastOwn < 0) return fail(next, 'takeback_no_moves', 'Requester has no move to take back');

  // Rewind the requester's last move plus the opponent's reply, if played.
  const rewoundPlies = next.moves.length - lastOwn;
  const fenBefore = next.moves[lastOwn]!.fenBefore;
  next.moves = next.moves.slice(0, lastOwn);
  next.fen = fenBefore;
  next.turn = requester;
  // Clock snapshot from the start of the rewound turn: each side's
  // remaining time after their last surviving move (initial time if the
  // rewind goes back to before their first move).
  const clockAfterLastMove = (side: Color): number => {
    for (let i = next.moves.length - 1; i >= 0; i--) {
      if (next.moves[i]!.color === side) return next.moves[i]!.clockMsAfter;
    }
    return next.timeControl.initialMs;
  };
  next.clock = {
    whiteMs: clockAfterLastMove('white'),
    blackMs: clockAfterLastMove('black'),
    lastMoveAtMs: nowMs,
    running: requester,
  };
  clearTakebackOffer(next);
  // The position changed under any outstanding draw offer; it lapses.
  next.drawOfferBy = null;
  return { ok: true, state: next, rewoundPlies, takebackBy: requester };
}

/**
 * Decline the opponent's takeback request (starts the requester's
 * re-request cooldown). The requester sending this withdraws their own
 * request instead, with no cooldown. Returns `offeredBy` and `withdrawn`.
 */
export function declineTakeback(
  state: GameState,
  playerId: string,
  nowMs: number,
): GameActionResult<{ offeredBy: Color; withdrawn: boolean }> {
  const next = clone(state);
  if (next.status === 'finished') return fail(next, 'game_already_finished', 'Game is finished');
  if (next.status !== 'active') return fail(next, 'game_not_active', 'Game is not active');
  const color = colorOfPlayer(next, playerId);
  if (!color) return fail(next, 'not_a_player', 'Player is not seated in this game');
  if (!next.takebackOfferBy) return fail(next, 'no_takeback_offer', 'No takeback request to decline');
  if (takebackExpired(next, nowMs)) {
    clearTakebackOffer(next);
    return fail(next, 'takeback_expired', 'The takeback request has expired');
  }
  const offeredBy = next.takebackOfferBy;
  const withdrawn = offeredBy === color;
  clearTakebackOffer(next);
  if (!withdrawn) next.takebackLastDeclinedAtMs[offeredBy] = nowMs;
  return { ok: true, state: next, offeredBy, withdrawn };
}

/**
 * Clear an outstanding takeback request if it has expired at `nowMs`
 * (server alarm / lazy check on any incoming message). Always succeeds;
 * `expiredBy` names the requester whose request lapsed, or null if there
 * was nothing to expire (state then unchanged).
 */
export function expireTakebackOffer(
  state: GameState,
  nowMs: number,
): GameActionResult<{ expiredBy: Color | null }> {
  const next = clone(state);
  if (next.status !== 'active' || !takebackExpired(next, nowMs)) {
    return { ok: true, state: next, expiredBy: null };
  }
  const expiredBy = next.takebackOfferBy;
  clearTakebackOffer(next);
  return { ok: true, state: next, expiredBy };
}

/**
 * Claim a win on time (or let the server's alarm call this). Succeeds only
 * if the side to move's flag has actually fallen at `nowMs`; if the
 * opponent of the flagged side has no mating material the game is drawn.
 * `claimantId` is optional — when given it must be a seated player.
 */
export function claimTimeout(
  state: GameState,
  nowMs: number,
  claimantId?: string,
): GameActionResult {
  const next = clone(state);
  if (next.status === 'finished') return fail(next, 'game_already_finished', 'Game is finished');
  if (next.status !== 'active') return fail(next, 'game_not_active', 'Game has not started');
  if (claimantId !== undefined && !colorOfPlayer(next, claimantId)) {
    return fail(next, 'not_a_player', 'Claimant is not seated in this game');
  }
  if (!settleTimeout(next, nowMs)) {
    return fail(next, 'not_timed_out', 'The running clock has not flagged');
  }
  return { ok: true, state: next };
}

/* ------------------------------------------------------------------ */
/* Rematch                                                             */
/* ------------------------------------------------------------------ */

/**
 * Start the rematch immediately: same time control and rated flag, colours
 * swapped, fresh clocks and board. Only from a finished game with both
 * players seated. The new game is active right away.
 */
export function rematch(
  state: GameState,
  opts: { id: string; nowMs: number },
): GameActionResult {
  if (state.status !== 'finished') {
    return fail(clone(state), 'game_not_active', 'Rematch needs a finished game');
  }
  if (!state.players.white || !state.players.black) {
    return fail(clone(state), 'game_not_active', 'Rematch needs both players');
  }
  const next = createGame({
    id: opts.id,
    timeControl: state.timeControl,
    nowMs: opts.nowMs,
    white: state.players.black,
    black: state.players.white,
    rated: state.rated,
    rematchOf: state.id,
    gameNumber: state.gameNumber + 1,
  });
  return { ok: true, state: next };
}

/** Offer a rematch after the game has finished. */
export function offerRematch(state: GameState, playerId: string): GameActionResult {
  const next = clone(state);
  if (next.status !== 'finished') return fail(next, 'game_not_active', 'Game is not finished');
  const color = colorOfPlayer(next, playerId);
  if (!color) return fail(next, 'not_a_player', 'Player is not seated in this game');
  next.rematchOfferBy = color;
  return { ok: true, state: next };
}

/**
 * Accept the opponent's rematch offer; returns the new game (colours
 * swapped) as `state`, with the finished game as `previousGame`.
 */
export function acceptRematch(
  state: GameState,
  playerId: string,
  opts: { id: string; nowMs: number },
): GameActionResult<{ previousGame: GameState }> {
  const next = clone(state);
  if (next.status !== 'finished') return fail(next, 'game_not_active', 'Game is not finished');
  const color = colorOfPlayer(next, playerId);
  if (!color) return fail(next, 'not_a_player', 'Player is not seated in this game');
  if (!next.rematchOfferBy) return fail(next, 'no_rematch_offer', 'No rematch offer to accept');
  if (next.rematchOfferBy === color) {
    return fail(next, 'cannot_accept_own_rematch_offer', 'You offered this rematch');
  }
  const created = rematch(next, opts);
  if (!created.ok) return created;
  return { ok: true, state: created.state, previousGame: next };
}

/** Decline/withdraw a rematch offer. */
export function declineRematch(state: GameState, playerId: string): GameActionResult {
  const next = clone(state);
  if (!colorOfPlayer(next, playerId)) return fail(next, 'not_a_player', 'Player is not seated');
  if (!next.rematchOfferBy) return fail(next, 'no_rematch_offer', 'No rematch offer to decline');
  next.rematchOfferBy = null;
  return { ok: true, state: next };
}

/* ------------------------------------------------------------------ */
/* Snapshot / export / persistence                                     */
/* ------------------------------------------------------------------ */

/**
 * A copy of the state with clock values resolved to `nowMs`, ready to send
 * to clients for display. Does not end the game on flag — the stored state
 * remains authoritative until a move/claim settles it.
 */
export function getSnapshot(state: GameState, nowMs: number): GameState {
  const snapshot = clone(state);
  const reading = getClock(state, nowMs);
  snapshot.clock.whiteMs = reading.whiteMs;
  snapshot.clock.blackMs = reading.blackMs;
  if (snapshot.status === 'active') snapshot.clock.lastMoveAtMs = nowMs;
  return snapshot;
}

/** Current FEN. */
export function exportFen(state: GameState): string {
  return state.fen;
}

/** PGN with headers (players, result, time control, date). */
export function exportPgn(state: GameState): string {
  const chess = loadChess(state);
  const result = state.result;
  const resultTag = !result
    ? '*'
    : result.winner === null
      ? '1/2-1/2'
      : result.winner === 'white'
        ? '1-0'
        : '0-1';
  const date = new Date(state.createdAtMs);
  const dateTag = `${date.getUTCFullYear()}.${String(date.getUTCMonth() + 1).padStart(2, '0')}.${String(date.getUTCDate()).padStart(2, '0')}`;
  chess.setHeader('Event', 'Keshat');
  chess.setHeader('Site', 'كشات');
  chess.setHeader('Date', dateTag);
  chess.setHeader('White', state.players.white?.displayName ?? '?');
  chess.setHeader('Black', state.players.black?.displayName ?? '?');
  chess.setHeader('Result', resultTag);
  chess.setHeader(
    'TimeControl',
    `${Math.round(state.timeControl.initialMs / 1000)}+${Math.round(state.timeControl.incrementMs / 1000)}`,
  );
  if (state.initialFen !== STARTING_FEN) {
    chess.setHeader('SetUp', '1');
    chess.setHeader('FEN', state.initialFen);
  }
  return chess.pgn();
}

/** Serialize for Durable Object / DB storage. */
export function serializeGame(state: GameState): string {
  return JSON.stringify(state);
}

const RESULT_REASONS: readonly ResultReason[] = [
  'checkmate',
  'stalemate',
  'resignation',
  'timeout',
  'timeout_vs_insufficient_material',
  'draw_agreement',
  'insufficient_material',
  'threefold_repetition',
  'fifty_move_rule',
  'aborted',
];
const PIECES = ['p', 'n', 'b', 'r', 'q', 'k'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
function isColor(value: unknown): value is Color {
  return value === 'white' || value === 'black';
}
function isValidPlayerInfo(value: unknown): value is PlayerInfo {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.displayName === 'string' &&
    (value.rating === undefined || isFiniteNumber(value.rating)) &&
    (value.avatarUrl === undefined || typeof value.avatarUrl === 'string') &&
    (value.isGuest === undefined || typeof value.isGuest === 'boolean')
  );
}

/**
 * Parse and validate a stored game. Accepts the JSON string from
 * {@link serializeGame} or an already-parsed object. Validates the full
 * shape and internal consistency (status/result/clock/turn/seats/offers),
 * and that replaying the moves from `initialFen` — checking each recorded
 * `fenBefore`/`fenAfter` along the way — lands on the stored FEN. Anything
 * else means corrupt/tampered storage and is reported, not silently trusted:
 * a half-valid state (empty clock, string player, turn disagreeing with the
 * FEN) would otherwise explode or misbehave far from the cause.
 */
export function deserializeGame(
  data: string | unknown,
): { ok: true; state: GameState } | { ok: false; error: GameErrorCode; message: string } {
  const corrupt = (message: string) =>
    ({ ok: false, error: 'corrupt_state', message }) as const;
  let parsed: unknown = data;
  if (typeof data === 'string') {
    try {
      parsed = JSON.parse(data);
    } catch {
      return corrupt('Stored game is not valid JSON');
    }
  }
  if (!isRecord(parsed)) return corrupt('Stored game has an invalid shape');
  const s = parsed as unknown as GameState;
  // Games stored before takeback existed lack its bookkeeping; default it
  // rather than declaring a live game corrupt. Present-but-wrong values
  // are still validated (and rejected) below.
  s.drawLastDeclinedAtPly ??= { white: null, black: null };
  s.takebackOfferBy ??= null;
  s.takebackOfferedAtMs ??= null;
  s.takebackRequests ??= { white: 0, black: 0 };
  s.takebackLastDeclinedAtMs ??= { white: null, black: null };

  if (
    s.version !== 1 ||
    typeof s.id !== 'string' ||
    s.id.length === 0 ||
    (s.status !== 'waiting' && s.status !== 'active' && s.status !== 'finished') ||
    !isValidTimeControl(s.timeControl) ||
    typeof s.rated !== 'boolean' ||
    typeof s.initialFen !== 'string' ||
    typeof s.fen !== 'string' ||
    !isColor(s.turn) ||
    !Array.isArray(s.moves) ||
    !isFiniteNumber(s.createdAtMs) ||
    !(s.startedAtMs === null || isFiniteNumber(s.startedAtMs)) ||
    !(s.finishedAtMs === null || isFiniteNumber(s.finishedAtMs)) ||
    !(s.rematchOf === null || typeof s.rematchOf === 'string') ||
    !Number.isInteger(s.gameNumber) ||
    s.gameNumber < 1 ||
    !(s.drawOfferBy === null || isColor(s.drawOfferBy)) ||
    !isRecord(s.drawLastDeclinedAtPly) ||
    !(s.drawLastDeclinedAtPly.white === null ||
      (Number.isInteger(s.drawLastDeclinedAtPly.white) && s.drawLastDeclinedAtPly.white >= 0)) ||
    !(s.drawLastDeclinedAtPly.black === null ||
      (Number.isInteger(s.drawLastDeclinedAtPly.black) && s.drawLastDeclinedAtPly.black >= 0)) ||
    !(s.rematchOfferBy === null || isColor(s.rematchOfferBy)) ||
    !(s.takebackOfferBy === null || isColor(s.takebackOfferBy)) ||
    !(s.takebackOfferedAtMs === null || isFiniteNumber(s.takebackOfferedAtMs)) ||
    (s.takebackOfferBy === null) !== (s.takebackOfferedAtMs === null) ||
    !isRecord(s.takebackRequests) ||
    !Number.isInteger(s.takebackRequests.white) ||
    s.takebackRequests.white < 0 ||
    s.takebackRequests.white > TAKEBACK_MAX_REQUESTS ||
    !Number.isInteger(s.takebackRequests.black) ||
    s.takebackRequests.black < 0 ||
    s.takebackRequests.black > TAKEBACK_MAX_REQUESTS ||
    !isRecord(s.takebackLastDeclinedAtMs) ||
    !(s.takebackLastDeclinedAtMs.white === null ||
      isFiniteNumber(s.takebackLastDeclinedAtMs.white)) ||
    !(s.takebackLastDeclinedAtMs.black === null ||
      isFiniteNumber(s.takebackLastDeclinedAtMs.black))
  ) {
    return corrupt('Stored game has an invalid shape');
  }

  // Seats: valid player info or empty, distinct ids, consistent with status
  // (both seated ⇒ the game started; active ⇒ both seated).
  if (!isRecord(s.players)) return corrupt('Stored game has invalid players');
  for (const color of ['white', 'black'] as const) {
    const player = s.players[color];
    if (player !== null && !isValidPlayerInfo(player)) {
      return corrupt('Stored game has invalid players');
    }
  }
  if (s.players.white && s.players.black && s.players.white.id === s.players.black.id) {
    return corrupt('Stored game seats the same player twice');
  }
  if (s.status === 'active' && (!s.players.white || !s.players.black)) {
    return corrupt('Active stored game is missing a player');
  }
  if (s.status === 'waiting' && s.players.white && s.players.black) {
    return corrupt('Waiting stored game already has both players');
  }
  if (s.status === 'waiting' && s.startedAtMs !== null) {
    return corrupt('Waiting stored game has a start time');
  }
  if (s.status === 'active' && s.startedAtMs === null) {
    return corrupt('Active stored game has no start time');
  }

  // Result: present exactly when finished, scores/winnerId agreeing.
  if (s.status === 'finished') {
    if (!isRecord(s.result) || s.finishedAtMs === null) {
      return corrupt('Finished stored game has no result');
    }
    const r = s.result;
    if (
      !(r.winner === null || isColor(r.winner)) ||
      !RESULT_REASONS.includes(r.reason) ||
      r.scoreWhite !== (r.winner === null ? 0.5 : r.winner === 'white' ? 1 : 0) ||
      r.scoreBlack !== (r.winner === null ? 0.5 : r.winner === 'black' ? 1 : 0) ||
      r.winnerId !== (r.winner ? (s.players[r.winner]?.id ?? null) : null) ||
      (r.winner !== null && r.winnerId === null)
    ) {
      return corrupt('Stored game result is inconsistent');
    }
  } else if (s.result !== null || s.finishedAtMs !== null) {
    return corrupt('Unfinished stored game carries a result');
  }
  // Offers only exist in the phase that creates them.
  if (s.drawOfferBy !== null && s.status !== 'active') {
    return corrupt('Stored game has a draw offer outside an active game');
  }
  if (s.takebackOfferBy !== null && s.status !== 'active') {
    return corrupt('Stored game has a takeback request outside an active game');
  }
  if (s.rematchOfferBy !== null && s.status !== 'finished') {
    return corrupt('Stored game has a rematch offer before the game finished');
  }

  // Clock: real numbers, and running exactly while active (side to move).
  if (!isRecord(s.clock)) return corrupt('Stored game has an invalid clock');
  const clock = s.clock;
  if (
    !isFiniteNumber(clock.whiteMs) ||
    !isFiniteNumber(clock.blackMs) ||
    clock.whiteMs < 0 ||
    clock.blackMs < 0 ||
    !(clock.running === null || isColor(clock.running)) ||
    !(clock.lastMoveAtMs === null || isFiniteNumber(clock.lastMoveAtMs))
  ) {
    return corrupt('Stored game has an invalid clock');
  }
  if (s.status === 'active') {
    if (clock.running !== s.turn || clock.lastMoveAtMs === null) {
      return corrupt('Active stored game clock is not running for the side to move');
    }
  } else if (clock.running !== null || clock.lastMoveAtMs !== null) {
    return corrupt('Stored game clock is running while not active');
  }

  // Replay: every record well-formed, by the seated player of the side to
  // move, with fenBefore/fenAfter chaining onto the stored FEN, and the
  // stored turn agreeing with the position.
  let chess: Chess;
  try {
    chess = new Chess(s.initialFen);
  } catch {
    return corrupt('Stored initial FEN is invalid');
  }
  for (let i = 0; i < s.moves.length; i++) {
    const move = s.moves[i] as MoveRecord;
    const mover = fromChessColor(chess.turn());
    if (
      !isRecord(move) ||
      move.ply !== i + 1 ||
      move.color !== mover ||
      move.playerId !== s.players[mover]?.id ||
      typeof move.from !== 'string' ||
      typeof move.to !== 'string' ||
      !SQUARE_RE.test(move.from) ||
      !SQUARE_RE.test(move.to) ||
      (move.promotion !== undefined && !PROMOTIONS.includes(move.promotion)) ||
      typeof move.san !== 'string' ||
      typeof move.lan !== 'string' ||
      !PIECES.includes(move.piece) ||
      (move.captured !== undefined && !PIECES.includes(move.captured)) ||
      move.fenBefore !== chess.fen() ||
      typeof move.fenAfter !== 'string' ||
      !isFiniteNumber(move.movedAtMs) ||
      !isFiniteNumber(move.elapsedMs) ||
      move.elapsedMs < 0 ||
      !isFiniteNumber(move.clockMsAfter) ||
      move.clockMsAfter < 0
    ) {
      return corrupt('Stored move history is malformed');
    }
    let played;
    try {
      played = chess.move({ from: move.from, to: move.to, promotion: move.promotion });
    } catch {
      return corrupt('Stored move history does not replay');
    }
    if (
      chess.fen() !== move.fenAfter ||
      played.san !== move.san ||
      played.lan !== move.lan ||
      played.piece !== move.piece ||
      played.captured !== move.captured ||
      played.promotion !== move.promotion
    ) {
      return corrupt('Stored move history does not match its FEN chain');
    }
  }
  if (chess.fen() !== s.fen) {
    return corrupt('Stored FEN does not match move history');
  }
  if (fromChessColor(chess.turn()) !== s.turn) {
    return corrupt('Stored turn does not match the position');
  }
  return { ok: true, state: clone(s) };
}
