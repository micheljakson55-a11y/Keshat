/**
 * serialize/deserialize robustness: stored state is untrusted input (DB rows,
 * Durable Object storage, old versions, tampering). Anything inconsistent
 * must come back as `corrupt_state`, never as a half-valid game that explodes
 * later; every state the core itself can produce must round-trip.
 */
import { describe, expect, it } from 'vitest';
import {
  applyMove,
  deserializeGame,
  getSnapshot,
  offerDraw,
  offerRematch,
  resign,
  serializeGame,
  type GameState,
} from '../src/shared/index.js';
import { BLACK, T0, WHITE, fenGame, newGame, play } from './helpers.js';

function roundTrip(state: GameState): GameState {
  const restored = deserializeGame(serializeGame(state));
  expect(restored.ok).toBe(true);
  if (!restored.ok) throw new Error(restored.message);
  expect(restored.state).toEqual(state);
  return restored.state;
}

function corrupt(mutate: (draft: Record<string, unknown>) => void, base?: GameState): void {
  const draft = JSON.parse(serializeGame(base ?? play(newGame(), ['e2e4', 'e7e5']))) as Record<
    string,
    unknown
  >;
  mutate(draft);
  const result = deserializeGame(JSON.stringify(draft));
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error).toBe('corrupt_state');
}

describe('round-trips of every reachable phase', () => {
  it('waiting, active, draw-offered, finished, rematch-offered, aborted', () => {
    roundTrip(newGame({ black: null }));
    roundTrip(newGame({ white: null }));
    roundTrip(newGame());
    roundTrip(play(newGame(), ['e2e4', 'e7e5', 'g1f3', 'b8c6']));

    const offered = offerDraw(newGame(), WHITE.id, T0 + 1000);
    if (!offered.ok) throw new Error('offer failed');
    roundTrip(offered.state);

    const finished = play(newGame(), ['f2f3', 'e7e5', 'g2g4', 'd8h4']);
    roundTrip(finished);
    const rematchOffered = offerRematch(finished, WHITE.id);
    if (!rematchOffered.ok) throw new Error('rematch offer failed');
    roundTrip(rematchOffered.state);

    const aborted = resign(newGame({ black: null }), WHITE.id, T0);
    if (!aborted.ok) throw new Error('abort failed');
    roundTrip(aborted.state);
  });

  it('custom-FEN, promotion and castling games round-trip and stay playable', () => {
    const promo = fenGame('4k3/P7/8/8/8/8/8/4K3 w - - 0 1');
    const promoted = applyMove(promo, WHITE.id, { from: 'a7', to: 'a8', promotion: 'n' }, T0 + 1000);
    if (!promoted.ok) throw new Error('promotion failed');
    roundTrip(promoted.state);

    const castled = play(newGame(), ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'e1g1', 'g8f6']);
    const restored = roundTrip(castled);
    const continued = applyMove(restored, WHITE.id, { from: 'd2', to: 'd3' }, T0 + 9000);
    expect(continued.ok).toBe(true);
  });

  it('a display snapshot (clocks resolved to now) also round-trips', () => {
    roundTrip(getSnapshot(play(newGame(), ['e2e4']), T0 + 30_000));
  });

  it('accepts an already-parsed object, and does not alias it', () => {
    const game = play(newGame(), ['e2e4']);
    const parsed = JSON.parse(serializeGame(game)) as GameState;
    const restored = deserializeGame(parsed);
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    parsed.moves.length = 0;
    expect(restored.state.moves).toHaveLength(1);
  });
});

describe('corrupt inputs are rejected', () => {
  it('non-JSON, wrong top-level types, wrong version', () => {
    for (const input of ['not json', '', '42', '"game"', 'null', '[1,2]', '{"version":2}', '{}']) {
      const result = deserializeGame(input);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toBe('corrupt_state');
    }
    expect(deserializeGame(null).ok).toBe(false);
    expect(deserializeGame(42).ok).toBe(false);
    expect(deserializeGame(undefined).ok).toBe(false);
  });

  it('missing or mistyped scalar fields', () => {
    corrupt((d) => delete d.id);
    corrupt((d) => (d.id = ''));
    corrupt((d) => (d.id = 42));
    corrupt((d) => (d.status = 'paused'));
    corrupt((d) => (d.rated = 'yes'));
    corrupt((d) => (d.turn = 'green'));
    corrupt((d) => (d.createdAtMs = 'now'));
    corrupt((d) => (d.gameNumber = 0));
    corrupt((d) => (d.gameNumber = -3));
    corrupt((d) => (d.gameNumber = 1.5));
    corrupt((d) => (d.rematchOf = 42));
    corrupt((d) => (d.drawOfferBy = 'green'));
    corrupt((d) => (d.rematchOfferBy = 'green'));
    corrupt((d) => delete d.fen);
    corrupt((d) => delete d.initialFen);
    corrupt((d) => (d.moves = 'e4 e5'));
  });

  it('invalid time control', () => {
    corrupt((d) => (d.timeControl = { initialMs: 0, incrementMs: 0, category: 'bullet' }));
    corrupt((d) => (d.timeControl = { initialMs: 60_000, incrementMs: -1, category: 'bullet' }));
    corrupt((d) => (d.timeControl = { initialMs: 60_000, incrementMs: 0, category: 'hyper' }));
    corrupt((d) => (d.timeControl = null));
  });

  it('invalid players / seats inconsistent with status', () => {
    corrupt((d) => ((d.players as Record<string, unknown>).white = 'سارة'));
    corrupt((d) => ((d.players as Record<string, unknown>).white = { displayName: 'x' }));
    corrupt((d) => ((d.players as Record<string, unknown>).white = { id: '', displayName: 'x' }));
    corrupt(
      (d) =>
        ((d.players as Record<string, unknown>).white = {
          id: 'u-white',
          displayName: 'x',
          rating: 'high',
        }),
    );
    corrupt((d) => (d.players = null));
    // Same player in both seats.
    corrupt((d) => ((d.players as Record<string, unknown>).black = { ...WHITE }));
    // Active game missing a player.
    corrupt((d) => ((d.players as Record<string, unknown>).black = null));
    // Waiting game with both players seated.
    corrupt((d) => (d.status = 'waiting'), newGame());
  });

  it('result inconsistent with status', () => {
    const finished = play(newGame(), ['f2f3', 'e7e5', 'g2g4', 'd8h4']);
    // Active game carrying a result.
    corrupt(
      (d) =>
        (d.result = {
          winner: 'white',
          winnerId: WHITE.id,
          reason: 'resignation',
          scoreWhite: 1,
          scoreBlack: 0,
        }),
    );
    // Finished game without a result / finish time.
    corrupt((d) => (d.result = null), finished);
    corrupt((d) => (d.finishedAtMs = null), finished);
    // Scores that disagree with the winner.
    corrupt((d) => ((d.result as Record<string, unknown>).scoreWhite = 1), finished);
    corrupt((d) => ((d.result as Record<string, unknown>).scoreBlack = 0.5), finished);
    // Winner id that is not the seated winner.
    corrupt((d) => ((d.result as Record<string, unknown>).winnerId = WHITE.id), finished);
    corrupt((d) => ((d.result as Record<string, unknown>).winner = 'green'), finished);
    corrupt((d) => ((d.result as Record<string, unknown>).reason = 'rage_quit'), finished);
    // Draw offer recorded on a finished game.
    corrupt((d) => (d.drawOfferBy = 'white'), finished);
    // Rematch offer recorded on an active game.
    corrupt((d) => (d.rematchOfferBy = 'white'));
  });

  it('invalid or inconsistent clock', () => {
    corrupt((d) => (d.clock = {}));
    corrupt((d) => (d.clock = null));
    corrupt((d) => ((d.clock as Record<string, unknown>).whiteMs = -5));
    corrupt((d) => ((d.clock as Record<string, unknown>).blackMs = 'lots'));
    corrupt((d) => ((d.clock as Record<string, unknown>).running = 'green'));
    // Active game: clock must run for the side to move.
    corrupt((d) => ((d.clock as Record<string, unknown>).running = 'black'));
    corrupt((d) => ((d.clock as Record<string, unknown>).running = null));
    corrupt((d) => ((d.clock as Record<string, unknown>).lastMoveAtMs = null));
    // Finished game: clock must be frozen.
    const finished = play(newGame(), ['f2f3', 'e7e5', 'g2g4', 'd8h4']);
    corrupt((d) => ((d.clock as Record<string, unknown>).running = 'white'), finished);
  });

  it('tampered position / turn / history', () => {
    // FEN rewound to the start while moves say otherwise.
    corrupt(
      (d) => (d.fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'),
    );
    // Turn disagrees with the FEN (after e4 e5 it is White to move).
    corrupt((d) => (d.turn = 'black'));
    // Invalid initial FEN.
    corrupt((d) => (d.initialFen = 'not a fen'));
    // Move records tampered with, even though the final FEN still matches.
    corrupt((d) => ((d.moves as Record<string, unknown>[])[0]!.san = 'Qh5#'));
    corrupt((d) => ((d.moves as Record<string, unknown>[])[0]!.fenAfter = 'bogus'));
    corrupt((d) => ((d.moves as Record<string, unknown>[])[0]!.fenBefore = 'bogus'));
    corrupt((d) => ((d.moves as Record<string, unknown>[])[0]!.playerId = BLACK.id));
    corrupt((d) => ((d.moves as Record<string, unknown>[])[0]!.color = 'black'));
    corrupt((d) => ((d.moves as Record<string, unknown>[])[0]!.ply = 7));
    corrupt((d) => ((d.moves as Record<string, unknown>[])[0]!.from = 'e9'));
    corrupt((d) => ((d.moves as Record<string, unknown>[])[0]!.piece = 'x'));
    corrupt((d) => ((d.moves as Record<string, unknown>[])[0]!.elapsedMs = -1));
    corrupt((d) => ((d.moves as Record<string, unknown>[])[0]!.clockMsAfter = 'soon'));
    // Illegal move spliced into the history.
    corrupt((d) => {
      const moves = d.moves as Record<string, unknown>[];
      moves[0] = { ...moves[0], from: 'e2', to: 'e5' };
    });
    // Truncated history no longer lands on the stored FEN.
    corrupt((d) => ((d.moves as unknown[]).length = 1));
  });
});
