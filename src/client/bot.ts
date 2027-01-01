import { Chess, type Move, type PieceSymbol } from 'chess.js';

export type BotLevel = 'easy' | 'medium' | 'hard';

/** Nominal ratings used for the guest's local Elo update. */
export const BOT_RATINGS: Record<BotLevel, number> = {
  easy: 800,
  medium: 1300,
  hard: 1800,
};

const VALUES: Record<PieceSymbol, number> = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };

// Piece-square tables from White's perspective, a8..h1 order (rank 8 first).
const PST: Record<PieceSymbol, number[]> = {
  p: [
    0, 0, 0, 0, 0, 0, 0, 0,
    50, 50, 50, 50, 50, 50, 50, 50,
    10, 10, 20, 30, 30, 20, 10, 10,
    5, 5, 10, 25, 25, 10, 5, 5,
    0, 0, 0, 20, 20, 0, 0, 0,
    5, -5, -10, 0, 0, -10, -5, 5,
    5, 10, 10, -20, -20, 10, 10, 5,
    0, 0, 0, 0, 0, 0, 0, 0,
  ],
  n: [
    -50, -40, -30, -30, -30, -30, -40, -50,
    -40, -20, 0, 0, 0, 0, -20, -40,
    -30, 0, 10, 15, 15, 10, 0, -30,
    -30, 5, 15, 20, 20, 15, 5, -30,
    -30, 0, 15, 20, 20, 15, 0, -30,
    -30, 5, 10, 15, 15, 10, 5, -30,
    -40, -20, 0, 5, 5, 0, -20, -40,
    -50, -40, -30, -30, -30, -30, -40, -50,
  ],
  b: [
    -20, -10, -10, -10, -10, -10, -10, -20,
    -10, 0, 0, 0, 0, 0, 0, -10,
    -10, 0, 5, 10, 10, 5, 0, -10,
    -10, 5, 5, 10, 10, 5, 5, -10,
    -10, 0, 10, 10, 10, 10, 0, -10,
    -10, 10, 10, 10, 10, 10, 10, -10,
    -10, 5, 0, 0, 0, 0, 5, -10,
    -20, -10, -10, -10, -10, -10, -10, -20,
  ],
  r: [
    0, 0, 0, 0, 0, 0, 0, 0,
    5, 10, 10, 10, 10, 10, 10, 5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    0, 0, 0, 5, 5, 0, 0, 0,
  ],
  q: [
    -20, -10, -10, -5, -5, -10, -10, -20,
    -10, 0, 0, 0, 0, 0, 0, -10,
    -10, 0, 5, 5, 5, 5, 0, -10,
    -5, 0, 5, 5, 5, 5, 0, -5,
    0, 0, 5, 5, 5, 5, 0, -5,
    -10, 5, 5, 5, 5, 5, 0, -10,
    -10, 0, 5, 0, 0, 0, 0, -10,
    -20, -10, -10, -5, -5, -10, -10, -20,
  ],
  k: [
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -20, -30, -30, -40, -40, -30, -30, -20,
    -10, -20, -20, -20, -20, -20, -20, -10,
    20, 20, 0, 0, 0, 0, 20, 20,
    20, 30, 10, 0, 0, 10, 30, 20,
  ],
};

/** Static evaluation in centipawns, from White's perspective. */
export function evaluate(game: Chess): number {
  let score = 0;
  const board = game.board(); // rank 8 first
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const sq = board[r][f];
      if (!sq) continue;
      const idx = sq.color === 'w' ? r * 8 + f : (7 - r) * 8 + f;
      const v = VALUES[sq.type] + PST[sq.type][idx];
      score += sq.color === 'w' ? v : -v;
    }
  }
  return score;
}

function orderedMoves(game: Chess): Move[] {
  const moves = game.moves({ verbose: true });
  // Captures first (MVV-LVA-ish) — makes alpha-beta prune far better.
  return moves.sort((a, b) => {
    const sa = a.captured ? 10 * VALUES[a.captured] - VALUES[a.piece] : 0;
    const sb = b.captured ? 10 * VALUES[b.captured] - VALUES[b.piece] : 0;
    return sb - sa;
  });
}

const MATE = 1_000_000;

function negamax(game: Chess, depth: number, alpha: number, beta: number, ply: number): number {
  if (depth === 0) {
    const e = evaluate(game);
    return game.turn() === 'w' ? e : -e;
  }
  const moves = orderedMoves(game);
  if (moves.length === 0) {
    if (game.isCheck()) return -MATE + ply; // checkmated; prefer slower mates against us
    return 0; // stalemate
  }
  if (game.isDraw()) return 0;
  let best = -Infinity;
  for (const m of moves) {
    game.move(m);
    const s = -negamax(game, depth - 1, -beta, -alpha, ply + 1);
    game.undo();
    if (s > best) best = s;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

/**
 * Pick a move for the side to move. Works on a clone so the live game
 * is never mutated. Easy blunders on purpose; hard is depth-3 alpha-beta.
 */
export function chooseBotMove(fen: string, level: BotLevel): Move | null {
  const game = new Chess(fen);
  const moves = orderedMoves(game);
  if (moves.length === 0) return null;

  if (level === 'easy') {
    // Mostly shallow-greedy with heavy noise; sometimes fully random.
    if (Math.random() < 0.25) return moves[Math.floor(Math.random() * moves.length)];
    let best: Move | null = null;
    let bestScore = -Infinity;
    for (const m of moves) {
      game.move(m);
      const e = evaluate(game);
      const s = (game.turn() === 'w' ? -e : e) + Math.random() * 350 - 175;
      game.undo();
      if (s > bestScore) { bestScore = s; best = m; }
    }
    return best;
  }

  const depth = level === 'medium' ? 2 : 3;
  const noise = level === 'medium' ? 60 : 8;
  let best: Move | null = null;
  let bestScore = -Infinity;
  let alpha = -Infinity;
  for (const m of moves) {
    game.move(m);
    const s = -negamax(game, depth - 1, -Infinity, -alpha, 1) + Math.random() * noise;
    game.undo();
    if (s > bestScore) { bestScore = s; best = m; }
    if (s > alpha) alpha = s;
  }
  return best;
}

/** Rough centipawn score from the bot's perspective — for draw offers. */
export function botAdvantage(fen: string, botColor: 'w' | 'b'): number {
  const e = evaluate(new Chess(fen));
  return botColor === 'w' ? e : -e;
}

/** Static evaluation of a FEN, centipawns from White's perspective. */
export function evaluateFen(fen: string): number {
  return evaluate(new Chess(fen));
}

/**
 * Deterministic best move for the side to move (depth-3 alpha-beta,
 * no noise) — used for the Hint button. Null when no legal move.
 */
export function bestMove(fen: string): Move | null {
  const game = new Chess(fen);
  const moves = orderedMoves(game);
  if (moves.length === 0) return null;
  let best: Move | null = null;
  let bestScore = -Infinity;
  let alpha = -Infinity;
  for (const m of moves) {
    game.move(m);
    const s = -negamax(game, 2, -Infinity, -alpha, 1);
    game.undo();
    if (s > bestScore) { bestScore = s; best = m; }
    if (s > alpha) alpha = s;
  }
  return best;
}
