/**
 * Chess-rules edge cases: castling, en passant, promotion, terminal
 * positions and automatic draws. Rules come from chess.js, but these tests
 * pin the behaviour of *our* state machine around them (result, reason,
 * SAN, state unchanged on illegal attempts).
 */
import { describe, expect, it } from 'vitest';
import {
  applyMove,
  hasMatingMaterial,
  joinGame,
  type GameState,
} from '../src/shared/index.js';
import { BLACK, T0, WHITE, expectRejectedUnchanged, fenGame, newGame, play } from './helpers.js';

function move(state: GameState, from: string, to: string, promotion?: 'q' | 'r' | 'b' | 'n') {
  const seated = state.players[state.turn];
  if (!seated) throw new Error('no seated player');
  return applyMove(state, seated.id, { from, to, ...(promotion ? { promotion } : {}) }, T0 + 1000);
}

describe('castling', () => {
  const open = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
  const openBlack = 'r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1';

  it('white can castle both sides, rook lands correctly', () => {
    const short = move(fenGame(open), 'e1', 'g1');
    expect(short.ok && short.move.san).toBe('O-O');
    expect(short.ok && short.state.fen.split(' ')[0]).toBe('r3k2r/8/8/8/8/8/8/R4RK1');

    const long = move(fenGame(open), 'e1', 'c1');
    expect(long.ok && long.move.san).toBe('O-O-O');
    expect(long.ok && long.state.fen.split(' ')[0]).toBe('r3k2r/8/8/8/8/8/8/2KR3R');
  });

  it('black can castle both sides', () => {
    const short = move(fenGame(openBlack), 'e8', 'g8');
    expect(short.ok && short.move.san).toBe('O-O');
    expect(short.ok && short.state.fen.split(' ')[0]).toBe('r4rk1/8/8/8/8/8/8/R3K2R');

    const long = move(fenGame(openBlack), 'e8', 'c8');
    expect(long.ok && long.move.san).toBe('O-O-O');
    expect(long.ok && long.state.fen.split(' ')[0]).toBe('2kr3r/8/8/8/8/8/8/R3K2R');
  });

  it('castling in a real game sequence (Italian game)', () => {
    const game = play(newGame(), ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'e1g1']);
    expect(game.moves.at(-1)?.san).toBe('O-O');
    expect(game.fen).toContain('RNBQ1RK1');
  });

  it('cannot castle through check, out of check, or into check', () => {
    // Rook on f8 attacks f1, the square the king crosses.
    const through = fenGame('k4r2/8/8/8/8/8/8/4K2R w K - 0 1');
    expectRejectedUnchanged(through, () => move(through, 'e1', 'g1'), 'illegal_move');
    // ...but stepping elsewhere is fine.
    expect(move(through, 'e1', 'e2').ok).toBe(true);

    // Rook on e8 gives check along the e-file.
    const outOf = fenGame('k3r3/8/8/8/8/8/8/4K2R w K - 0 1');
    expectRejectedUnchanged(outOf, () => move(outOf, 'e1', 'g1'), 'illegal_move');

    // Rook on g8 attacks g1, the destination.
    const into = fenGame('k5r1/8/8/8/8/8/8/4K2R w K - 0 1');
    expectRejectedUnchanged(into, () => move(into, 'e1', 'g1'), 'illegal_move');
    expect(move(into, 'e1', 'f1').ok).toBe(true);
  });

  it('queenside: d1 attacked forbids castling, b1 attacked does not', () => {
    const throughD = fenGame('k2r4/8/8/8/8/8/8/R3K3 w Q - 0 1');
    expectRejectedUnchanged(throughD, () => move(throughD, 'e1', 'c1'), 'illegal_move');

    // The rook passes over b1; only the king's squares matter.
    const bAttacked = fenGame('1r2k3/8/8/8/8/8/8/R3K3 w Q - 0 1');
    const castled = move(bAttacked, 'e1', 'c1');
    expect(castled.ok && castled.move.san).toBe('O-O-O');
  });

  it('cannot castle with pieces between king and rook', () => {
    const game = newGame();
    expectRejectedUnchanged(game, () => move(game, 'e1', 'g1'), 'illegal_move');
    expectRejectedUnchanged(game, () => move(game, 'e1', 'c1'), 'illegal_move');
  });

  it('rights are lost when the king moves, even if it returns', () => {
    let game = play(fenGame(open), ['e1e2', 'e8e7', 'e2e1', 'e7e8']);
    expect(game.fen.split(' ')[2]).toBe('-');
    expectRejectedUnchanged(game, () => move(game, 'e1', 'g1'), 'illegal_move');
    expectRejectedUnchanged(game, () => move(game, 'e1', 'c1'), 'illegal_move');
    game = play(game, ['a1a2']); // ordinary moves still work
    expect(game.status).toBe('active');
  });

  it('rights are lost per-rook when a rook moves', () => {
    const game = play(fenGame(open), ['h1h2', 'a8a7']);
    // White lost K, black lost q; the other two rights remain.
    expect(game.fen.split(' ')[2]).toBe('Qk');
    expectRejectedUnchanged(game, () => move(game, 'e1', 'g1'), 'illegal_move');
    const long = move(game, 'e1', 'c1');
    expect(long.ok && long.move.san).toBe('O-O-O');
  });

  it('rights are lost when the rook is captured on its home square', () => {
    const game = fenGame('r3k2r/8/8/8/8/8/7r/R3K2R b KQkq - 0 1');
    const captured = move(game, 'h2', 'h1');
    expect(captured.ok && captured.move.captured).toBe('r');
    expect(captured.ok && captured.state.fen.split(' ')[2]).toBe('Qkq');
  });
});

describe('en passant', () => {
  it('legal en passant in a real sequence removes the captured pawn', () => {
    const game = play(newGame(), ['e2e4', 'a7a6', 'e4e5', 'd7d5', 'e5d6']);
    const last = game.moves.at(-1);
    expect(last?.san).toBe('exd6');
    expect(last?.captured).toBe('p');
    // White pawn on d6, black pawn gone from d5.
    expect(game.fen.split(' ')[0]).toContain('p2P4'); // pawn on d6
    expect(game.fen).not.toContain('3pP3');
  });

  it('en passant expires after one move', () => {
    const game = play(newGame(), ['e2e4', 'a7a6', 'e4e5', 'd7d5', 'g1f3', 'a6a5']);
    expectRejectedUnchanged(game, () => move(game, 'e5', 'd6'), 'illegal_move');
  });

  it('pinned en passant along the rank is illegal', () => {
    // bxc6 e.p. removes both pawns from rank 5, opening Rh5's line to Ka5.
    const game = fenGame('4k3/8/8/KPp4r/8/8/8/8 w - c6 0 2');
    expectRejectedUnchanged(game, () => move(game, 'b5', 'c6'), 'illegal_move');
    // The pawn itself is not pinned for a normal push... b6 still blocks? No:
    // b6 leaves c5 pawn on the rank, so the king stays covered. Legal.
    expect(move(game, 'b5', 'b6').ok).toBe(true);
  });

  it('pinned en passant along the file is illegal', () => {
    // exd6 e.p. steps off the e-file, exposing Ke1 to Re8.
    const game = fenGame('4r2k/8/8/3pP3/8/8/8/4K3 w - d6 0 2');
    expectRejectedUnchanged(game, () => move(game, 'e5', 'd6'), 'illegal_move');
    // Pushing keeps the file blocked.
    expect(move(game, 'e5', 'e6').ok).toBe(true);
  });

  it('black can capture en passant', () => {
    const game = play(newGame(), ['a2a3', 'd7d5', 'a3a4', 'd5d4', 'e2e4', 'd4e3']);
    expect(game.moves.at(-1)?.san).toBe('dxe3');
    expect(game.moves.at(-1)?.captured).toBe('p');
  });
});

describe('promotion', () => {
  it('capture promotion to queen, with check', () => {
    const game = fenGame('3r3k/4P3/8/8/8/8/8/4K3 w - - 0 1');
    const result = move(game, 'e7', 'd8', 'q');
    expect(result.ok && result.move.san).toBe('exd8=Q+');
    expect(result.ok && result.move.captured).toBe('r');
    expect(result.ok && result.move.promotion).toBe('q');
  });

  it('underpromotion to rook, bishop and knight', () => {
    const fen = '4k3/P7/8/8/8/8/8/4K3 w - - 0 1';
    for (const [piece, san] of [['r', 'a8=R+'], ['b', 'a8=B'], ['n', 'a8=N']] as const) {
      const result = move(fenGame(fen), 'a7', 'a8', piece);
      expect(result.ok && result.move.san).toBe(san);
      expect(result.ok && result.state.fen.split(' ')[0]).toContain(piece.toUpperCase());
    }
  });

  it('black promotion: capture-promote and auto-queen', () => {
    const capture = fenGame('1k6/8/8/8/8/8/1p6/R3K3 b - - 0 1');
    const result = move(capture, 'b2', 'a1', 'q');
    expect(result.ok && result.move.san).toBe('bxa1=Q+');

    const auto = fenGame('4k3/8/8/8/8/8/p7/4K3 b - - 0 1');
    const autoResult = move(auto, 'a2', 'a1');
    expect(autoResult.ok && autoResult.move.promotion).toBe('q');
    expect(autoResult.ok && autoResult.move.san).toBe('a1=Q+');
  });

  it('promotion delivering checkmate finishes the game', () => {
    const game = fenGame('7k/6P1/8/8/8/8/8/4K1R1 w - - 0 1');
    const result = move(game, 'g7', 'g8', 'q');
    expect(result.ok && result.move.san).toBe('g8=Q#');
    expect(result.ok && result.state.result).toMatchObject({ winner: 'white', reason: 'checkmate' });
  });

  it('invalid promotion piece is a format error, state unchanged', () => {
    const game = fenGame('4k3/P7/8/8/8/8/8/4K3 w - - 0 1');
    expectRejectedUnchanged(
      game,
      () => applyMove(game, WHITE.id, { from: 'a7', to: 'a8', promotion: 'k' as never }, T0 + 1000),
      'invalid_move_format',
    );
  });
});

describe('checkmate and stalemate patterns', () => {
  it("scholar's mate", () => {
    const game = play(newGame(), ['e2e4', 'e7e5', 'f1c4', 'b8c6', 'd1h5', 'g8f6', 'h5f7']);
    expect(game.moves.at(-1)?.san).toBe('Qxf7#');
    expect(game.result).toMatchObject({ winner: 'white', winnerId: WHITE.id, reason: 'checkmate' });
  });

  it('back-rank mate', () => {
    const result = move(fenGame('6k1/5ppp/8/8/8/8/8/R3K3 w - - 0 1'), 'a1', 'a8');
    expect(result.ok && result.move.san).toBe('Ra8#');
    expect(result.ok && result.state.result?.reason).toBe('checkmate');
  });

  it('smothered mate', () => {
    const result = move(fenGame('6rk/6pp/8/6N1/8/8/8/4K3 w - - 0 1'), 'g5', 'f7');
    expect(result.ok && result.move.san).toBe('Nf7#');
    expect(result.ok && result.state.result).toMatchObject({ winner: 'white', reason: 'checkmate' });
  });

  it('checkmate on the 50th move beats the fifty-move draw', () => {
    const result = move(fenGame('6k1/5ppp/8/8/8/8/8/R3K3 w - - 99 60'), 'a1', 'a8');
    expect(result.ok && result.state.result?.reason).toBe('checkmate');
  });

  it('a custom FEN that is already checkmate finishes immediately', () => {
    // Fool's mate final position, White to move and mated.
    const game = fenGame('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3');
    expect(game.status).toBe('finished');
    expect(game.result).toMatchObject({ winner: 'black', winnerId: BLACK.id, reason: 'checkmate' });
    expect(game.clock.running).toBeNull();
  });

  it('a custom FEN that is already stalemate finishes immediately', () => {
    const game = fenGame('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
    expect(game.status).toBe('finished');
    expect(game.result).toMatchObject({ winner: null, reason: 'stalemate' });
  });

  it('joining a waiting game whose position is already mate finishes it', () => {
    const waiting = fenGame('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3', {
      black: null,
    });
    expect(waiting.status).toBe('waiting');
    const joined = joinGame(waiting, BLACK, T0 + 5000);
    expect(joined.ok && joined.state.status).toBe('finished');
    expect(joined.ok && joined.state.result?.reason).toBe('checkmate');
  });
});

describe('insufficient material variants', () => {
  const cases: Array<[string, string, boolean]> = [
    // [name, fen, isDrawAfterKingMove]
    ['K vs K', '8/8/4k3/8/8/8/8/4K3 w - - 0 1', true],
    ['K+B vs K', '4k3/8/8/8/8/8/8/2B1K3 w - - 0 1', true],
    ['K+N vs K', '4k3/8/8/8/8/8/8/1N2K3 w - - 0 1', true],
    ['K+B vs K+B, same-colour bishops', '4k3/6b1/8/8/8/8/8/2B1K3 w - - 0 1', true],
    ['K+B vs K+B, opposite-colour bishops', '4k3/5b2/8/8/8/8/8/2B1K3 w - - 0 1', false],
    ['K+N vs K+N', '4k3/8/5n2/8/8/8/8/1N2K3 w - - 0 1', false],
    ['K+B vs K+N', '4k3/8/5n2/8/8/8/8/2B1K3 w - - 0 1', false],
    ['K+R vs K', '4k3/8/8/8/8/8/8/3RK3 w - - 0 1', false],
  ];
  for (const [name, fen, isDraw] of cases) {
    it(`${name} ${isDraw ? 'is' : 'is not'} an automatic draw`, () => {
      const result = move(fenGame(fen), 'e1', 'e2');
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      if (isDraw) {
        expect(result.state.result).toMatchObject({ winner: null, reason: 'insufficient_material' });
      } else {
        expect(result.state.status).toBe('active');
        expect(result.state.result).toBeNull();
      }
    });
  }

  it('hasMatingMaterial: minor pieces alone cannot mate, anything more can', () => {
    const fen = (white: string) => `4k3/8/8/8/8/8/8/${white} w - - 0 1`;
    expect(hasMatingMaterial(fen('4K3'), 'white')).toBe(false);
    expect(hasMatingMaterial(fen('2B1K3'), 'white')).toBe(false);
    expect(hasMatingMaterial(fen('1N2K3'), 'white')).toBe(false);
    expect(hasMatingMaterial(fen('2B1KB2'), 'white')).toBe(true); // two bishops
    expect(hasMatingMaterial(fen('1N2KN2'), 'white')).toBe(true); // two knights
    expect(hasMatingMaterial(fen('4KP2'), 'white')).toBe(true); // pawn
    expect(hasMatingMaterial(fen('3QK3'), 'white')).toBe(true);
    // The opponent's material does not count for this side.
    expect(hasMatingMaterial('3qk3/8/8/8/8/8/8/4K3 w - - 0 1', 'white')).toBe(false);
    expect(hasMatingMaterial('3qk3/8/8/8/8/8/8/4K3 w - - 0 1', 'black')).toBe(true);
  });
});

describe('threefold repetition', () => {
  it('twofold is not enough; the third occurrence finishes the game', () => {
    const twofold = play(newGame(), ['g1f3', 'g8f6', 'f3g1', 'f6g8']);
    expect(twofold.status).toBe('active');
    const threefold = play(twofold, ['g1f3', 'g8f6', 'f3g1', 'f6g8'], T0 + 4000);
    expect(threefold.status).toBe('finished');
    expect(threefold.result).toMatchObject({ winner: null, reason: 'threefold_repetition' });
    expect(threefold.moves).toHaveLength(8);
  });

  it('same pieces with different castling rights are different positions', () => {
    // King shuffle: after 4 ply the board looks identical to the start but
    // castling rights are gone, so that is a different position from the
    // initial one. The first position to occur three times is the
    // both-kings-advanced one (Ke2/Ke7, no rights), on ply 10.
    const fen = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
    const cycle = ['e1e2', 'e8e7', 'e2e1', 'e7e8'];
    let game = play(fenGame(fen), cycle);
    expect(game.status).toBe('active');
    game = play(game, cycle, T0 + 4000);
    expect(game.status).toBe('active');
    game = play(game, ['e1e2'], T0 + 8000);
    expect(game.status).toBe('active');
    game = play(game, ['e8e7'], T0 + 9000);
    expect(game.status).toBe('finished');
    expect(game.result?.reason).toBe('threefold_repetition');
    expect(game.moves).toHaveLength(10);
  });

  it('an irreversible move breaks the repetition count', () => {
    // Shuffle once, push a pawn, shuffle again: no position occurs 3 times.
    const game = play(newGame(), [
      'g1f3', 'g8f6', 'f3g1', 'f6g8',
      'e2e4', 'e7e5',
      'g1f3', 'g8f6', 'f3g1', 'f6g8',
    ]);
    expect(game.status).toBe('active');
  });
});

describe('fifty-move rule', () => {
  it('99 halfmoves is still live, the 100th quiet halfmove draws', () => {
    const game = fenGame('8/8/4k3/8/8/8/3RK3/8 w - - 98 60');
    const at99 = move(game, 'd2', 'd1');
    expect(at99.ok && at99.state.status).toBe('active');
    if (!at99.ok) return;
    const at100 = applyMove(at99.state, BLACK.id, { from: 'e6', to: 'e7' }, T0 + 2000);
    expect(at100.ok && at100.state.result).toMatchObject({
      winner: null,
      reason: 'fifty_move_rule',
    });
  });

  it('a capture on halfmove 99 resets the counter', () => {
    const result = move(fenGame('4k3/8/8/8/8/8/3p4/3RK3 w - - 99 60'), 'd1', 'd2');
    expect(result.ok && result.state.status).toBe('active');
    expect(result.ok && result.state.fen.split(' ')[4]).toBe('0');
  });

  it('a pawn move on halfmove 99 resets the counter', () => {
    const result = move(fenGame('4k3/8/8/8/8/8/3P4/4K3 w - - 99 60'), 'd2', 'd4');
    expect(result.ok && result.state.status).toBe('active');
    expect(result.ok && result.state.fen.split(' ')[4]).toBe('0');
  });

  it('giving check on the 100th halfmove still draws if it is not mate', () => {
    const result = move(fenGame('4k3/8/8/8/8/8/8/R3K3 w - - 99 60'), 'a1', 'a8');
    expect(result.ok && result.move.san).toBe('Ra8+');
    expect(result.ok && result.state.result?.reason).toBe('fifty_move_rule');
  });
});
