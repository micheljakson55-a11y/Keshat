import { describe, expect, it } from 'vitest';
import {
  acceptDraw,
  acceptRematch,
  applyMove,
  claimTimeout,
  createGame,
  declineDraw,
  deserializeGame,
  exportFen,
  exportPgn,
  getClock,
  getLegalMoves,
  getSnapshot,
  hasMatingMaterial,
  isInCheck,
  joinGame,
  makeTimeControl,
  offerDraw,
  offerRematch,
  rematch,
  resign,
  serializeGame,
  type GameState,
  type MoveInput,
  type PlayerInfo,
} from '../src/shared/index.js';

const WHITE: PlayerInfo = { id: 'u-white', displayName: 'سارة', rating: 1600 };
const BLACK: PlayerInfo = { id: 'u-black', displayName: 'خالد', rating: 1550 };
const T0 = 1_700_000_000_000;

function newGame(overrides: Partial<Parameters<typeof createGame>[0]> = {}): GameState {
  return createGame({
    id: 'game-1',
    timeControl: makeTimeControl(5, 3), // 5+3 blitz
    nowMs: T0,
    white: WHITE,
    black: BLACK,
    ...overrides,
  });
}

/** Play a sequence of UCI-ish moves, 1s of thinking each. Returns final state. */
function play(state: GameState, moves: string[], startMs = T0): GameState {
  let current = state;
  moves.forEach((uci, i) => {
    const playerId = current.turn === 'white' ? WHITE.id : BLACK.id;
    // In rematches colours swap; resolve the seated player by turn instead.
    const seated = current.players[current.turn];
    const move: MoveInput = {
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      ...(uci[4] ? { promotion: uci[4] as MoveInput['promotion'] } : {}),
    };
    const result = applyMove(current, seated?.id ?? playerId, move, startMs + (i + 1) * 1000);
    if (!result.ok) throw new Error(`move ${uci} failed: ${result.error} ${result.message}`);
    current = result.state;
  });
  return current;
}

describe('createGame / joinGame', () => {
  it('starts immediately with both players seated, White to move, clock running', () => {
    const game = newGame();
    expect(game.status).toBe('active');
    expect(game.turn).toBe('white');
    expect(game.clock.running).toBe('white');
    expect(game.clock.whiteMs).toBe(300_000);
    expect(game.startedAtMs).toBe(T0);
  });

  it('waits with an empty seat, then starts on join', () => {
    const waiting = newGame({ black: null });
    expect(waiting.status).toBe('waiting');
    expect(waiting.clock.running).toBeNull();

    const joined = joinGame(waiting, BLACK, T0 + 60_000);
    expect(joined.ok).toBe(true);
    if (!joined.ok) return;
    expect(joined.state.status).toBe('active');
    expect(joined.state.players.black?.id).toBe(BLACK.id);
    // White's clock only starts ticking once the game starts.
    expect(getClock(joined.state, T0 + 65_000).whiteMs).toBe(295_000);
  });

  it('rejects joining twice and joining a full game', () => {
    const waiting = newGame({ black: null });
    const again = joinGame(waiting, WHITE, T0);
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error).toBe('already_joined');

    const full = joinGame(newGame(), { id: 'u-third', displayName: 'ثالث' }, T0);
    expect(full.ok).toBe(false);
    if (!full.ok) expect(full.error).toBe('game_full');
  });

  it('honours a preferred colour when free', () => {
    const waiting = newGame({ white: null, black: null });
    const joined = joinGame(waiting, WHITE, T0, 'black');
    expect(joined.ok && joined.state.players.black?.id).toBe(WHITE.id);
  });

  it('throws on invalid time control / FEN (programmer error)', () => {
    expect(() =>
      createGame({ id: 'x', timeControl: { initialMs: 0, incrementMs: 0, category: 'bullet' }, nowMs: T0 }),
    ).toThrow(RangeError);
    expect(() => newGame({ initialFen: 'not a fen' })).toThrow(RangeError);
  });
});

describe('applyMove', () => {
  it('applies a legal move, records SAN, switches turn and clock', () => {
    const result = applyMove(newGame(), WHITE.id, { from: 'e2', to: 'e4' }, T0 + 4000);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.move.san).toBe('e4');
    expect(result.state.turn).toBe('black');
    expect(result.state.fen).toContain(' b ');
    expect(result.state.clock.running).toBe('black');
    // 300s - 4s thinking + 3s increment = 299s.
    expect(result.state.clock.whiteMs).toBe(299_000);
    expect(result.move.elapsedMs).toBe(4000);
    expect(result.move.clockMsAfter).toBe(299_000);
  });

  it('does not mutate the input state', () => {
    const game = newGame();
    applyMove(game, WHITE.id, { from: 'e2', to: 'e4' }, T0 + 1000);
    expect(game.moves).toHaveLength(0);
    expect(game.turn).toBe('white');
  });

  it('rejects illegal moves, wrong turn, strangers and bad formats', () => {
    const game = newGame();
    const illegal = applyMove(game, WHITE.id, { from: 'e2', to: 'e5' }, T0 + 1000);
    expect(!illegal.ok && illegal.error).toBe('illegal_move');

    const wrongTurn = applyMove(game, BLACK.id, { from: 'e7', to: 'e5' }, T0 + 1000);
    expect(!wrongTurn.ok && wrongTurn.error).toBe('not_your_turn');

    const stranger = applyMove(game, 'u-nobody', { from: 'e2', to: 'e4' }, T0 + 1000);
    expect(!stranger.ok && stranger.error).toBe('not_a_player');

    const badFormat = applyMove(game, WHITE.id, { from: 'e9', to: 'e4' }, T0 + 1000);
    expect(!badFormat.ok && badFormat.error).toBe('invalid_move_format');
  });

  it('rejects moves before the game starts', () => {
    const waiting = newGame({ black: null });
    const result = applyMove(waiting, WHITE.id, { from: 'e2', to: 'e4' }, T0 + 1000);
    expect(!result.ok && result.error).toBe('game_not_active');
  });

  it("detects checkmate (Fool's mate) and freezes the game", () => {
    const game = play(newGame(), ['f2f3', 'e7e5', 'g2g4', 'd8h4']);
    expect(game.status).toBe('finished');
    expect(game.result).toMatchObject({ winner: 'black', winnerId: BLACK.id, reason: 'checkmate' });
    expect(game.result?.scoreWhite).toBe(0);
    expect(game.result?.scoreBlack).toBe(1);
    expect(game.moves.at(-1)?.san).toBe('Qh4#');
    expect(game.clock.running).toBeNull();

    const after = applyMove(game, WHITE.id, { from: 'e2', to: 'e4' }, T0 + 99_000);
    expect(!after.ok && after.error).toBe('game_already_finished');
  });

  it('detects stalemate', () => {
    const game = newGame({ initialFen: '7k/8/6K1/5Q2/8/8/8/8 w - - 0 1' });
    const result = applyMove(game, WHITE.id, { from: 'f5', to: 'f7' }, T0 + 1000);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.result).toMatchObject({ winner: null, reason: 'stalemate' });
  });

  it('detects threefold repetition automatically', () => {
    const game = play(newGame(), [
      'g1f3', 'g8f6', 'f3g1', 'f6g8',
      'g1f3', 'g8f6', 'f3g1', 'f6g8',
    ]);
    expect(game.status).toBe('finished');
    expect(game.result).toMatchObject({ winner: null, reason: 'threefold_repetition' });
  });

  it('detects insufficient material and the fifty-move rule', () => {
    const bare = newGame({ initialFen: '8/8/4k3/8/8/3NK3/8/8 w - - 0 1' });
    const moved = applyMove(bare, WHITE.id, { from: 'd3', to: 'e5' }, T0 + 1000);
    expect(moved.ok && moved.state.result?.reason).toBe('insufficient_material');

    const fifty = newGame({ initialFen: '8/8/4k3/8/8/8/3RK3/8 w - - 99 60' });
    const quiet = applyMove(fifty, WHITE.id, { from: 'd2', to: 'd1' }, T0 + 1000);
    expect(quiet.ok && quiet.state.result?.reason).toBe('fifty_move_rule');
  });

  it('supports promotion, underpromotion and auto-queen', () => {
    const fen = '4k3/P7/8/8/8/8/8/4K3 w - - 0 1';
    const queen = applyMove(newGame({ initialFen: fen }), WHITE.id,
      { from: 'a7', to: 'a8', promotion: 'q' }, T0 + 1000);
    expect(queen.ok && queen.move.san).toBe('a8=Q+');

    const knight = applyMove(newGame({ initialFen: fen }), WHITE.id,
      { from: 'a7', to: 'a8', promotion: 'n' }, T0 + 1000);
    expect(knight.ok && knight.move.san).toBe('a8=N');

    const auto = applyMove(newGame({ initialFen: fen }), WHITE.id,
      { from: 'a7', to: 'a8' }, T0 + 1000);
    expect(auto.ok && auto.move.promotion).toBe('q');
  });

  it('exposes legal moves and check state for the client', () => {
    const game = newGame();
    expect(getLegalMoves(game)).toHaveLength(20);
    expect(getLegalMoves(game, 'e2').map((m) => m.to).sort()).toEqual(['e3', 'e4']);
    expect(isInCheck(game)).toBe(false);
    const checked = play(newGame(), ['f2f3', 'e7e5', 'g2g4']);
    expect(isInCheck(play(checked, ['d8h4'], T0 + 4000))).toBe(true);
  });
});

describe('clock and timeout', () => {
  it('charges elapsed time and adds increment each move', () => {
    let game = newGame(); // 5+3
    game = play(game, ['e2e4'], T0); // white thinks 1s -> 300-1+3 = 302
    expect(game.clock.whiteMs).toBe(302_000);
    // Black to move since T0+1s; 10s later black has 290s live.
    expect(getClock(game, T0 + 11_000).blackMs).toBe(290_000);
    expect(getClock(game, T0 + 11_000).whiteMs).toBe(302_000);
  });

  it('getSnapshot resolves clocks to now without ending the game', () => {
    const game = newGame();
    const snapshot = getSnapshot(game, T0 + 30_000);
    expect(snapshot.clock.whiteMs).toBe(270_000);
    expect(snapshot.status).toBe('active');
    expect(game.clock.whiteMs).toBe(300_000); // original untouched
  });

  it('a move after the flag falls loses on time and returns the finished state', () => {
    const game = newGame({ timeControl: makeTimeControl(1, 0) });
    const result = applyMove(game, WHITE.id, { from: 'e2', to: 'e4' }, T0 + 61_000);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('timeout');
    expect(result.state.status).toBe('finished');
    expect(result.state.result).toMatchObject({ winner: 'black', reason: 'timeout' });
    expect(result.state.moves).toHaveLength(0); // the late move does not count
  });

  it('claimTimeout only succeeds once the flag has actually fallen', () => {
    const game = newGame({ timeControl: makeTimeControl(1, 0) });
    const early = claimTimeout(game, T0 + 30_000, BLACK.id);
    expect(!early.ok && early.error).toBe('not_timed_out');
    expect(early.state.status).toBe('active');

    const claimed = claimTimeout(game, T0 + 60_001, BLACK.id);
    expect(claimed.ok).toBe(true);
    if (!claimed.ok) return;
    expect(claimed.state.result).toMatchObject({ winner: 'black', reason: 'timeout' });
  });

  it('timeout against a bare king / K+minor is a draw', () => {
    // White (K+Q) flags, but Black has only a king: draw, not a loss.
    const game = newGame({
      timeControl: makeTimeControl(1, 0),
      initialFen: '4k3/8/8/8/8/8/8/4K2Q w - - 0 1',
    });
    const claimed = claimTimeout(game, T0 + 61_000);
    expect(claimed.ok).toBe(true);
    if (!claimed.ok) return;
    expect(claimed.state.result).toMatchObject({
      winner: null,
      reason: 'timeout_vs_insufficient_material',
    });

    expect(hasMatingMaterial('4k3/8/8/8/8/8/8/4K2Q w - - 0 1', 'white')).toBe(true);
    expect(hasMatingMaterial('4k3/8/8/8/8/8/8/4K2Q w - - 0 1', 'black')).toBe(false);
    expect(hasMatingMaterial('4k3/8/8/8/8/8/5n2/4K3 w - - 0 1', 'black')).toBe(false);
    expect(hasMatingMaterial('4k3/8/8/8/8/8/5r2/4K3 w - - 0 1', 'black')).toBe(true);
  });
});

describe('resign and draw offers', () => {
  it('resignation gives the opponent the win', () => {
    const game = play(newGame(), ['e2e4', 'e7e5']);
    const result = resign(game, BLACK.id, T0 + 5000);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.result).toMatchObject({
      winner: 'white',
      winnerId: WHITE.id,
      reason: 'resignation',
    });
  });

  it('resigning a waiting game aborts it', () => {
    const result = resign(newGame({ black: null }), WHITE.id, T0);
    expect(result.ok && result.state.result?.reason).toBe('aborted');
    expect(result.ok && result.state.result?.winner).toBeNull();
  });

  it('draw offer → accept ends the game drawn', () => {
    const offered = offerDraw(newGame(), WHITE.id, T0 + 1000);
    expect(offered.ok && offered.state.drawOfferBy).toBe('white');
    if (!offered.ok) return;

    const ownAccept = acceptDraw(offered.state, WHITE.id, T0 + 2000);
    expect(!ownAccept.ok && ownAccept.error).toBe('cannot_accept_own_draw_offer');

    const accepted = acceptDraw(offered.state, BLACK.id, T0 + 2000);
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    expect(accepted.state.result).toMatchObject({ winner: null, reason: 'draw_agreement' });
    expect(accepted.state.result?.scoreWhite).toBe(0.5);
  });

  it('draw offer can be declined, and moving declines it implicitly', () => {
    const offered = offerDraw(newGame(), WHITE.id, T0 + 1000);
    if (!offered.ok) throw new Error('offer failed');
    const declined = declineDraw(offered.state, BLACK.id);
    expect(declined.ok && declined.state.drawOfferBy).toBeNull();

    const noOffer = acceptDraw(newGame(), BLACK.id, T0);
    expect(!noOffer.ok && noOffer.error).toBe('no_draw_offer');

    // Black offers, White just plays a move: offer lapses.
    let game = play(newGame(), ['e2e4']);
    const blackOffer = offerDraw(game, BLACK.id, T0 + 2000);
    if (!blackOffer.ok) throw new Error('offer failed');
    game = play(blackOffer.state, ['e7e5'], T0 + 2000);
    // (that was Black's own move; offer stands until White moves)
    game = play(game, ['g1f3'], T0 + 4000);
    expect(game.drawOfferBy).toBeNull();
    expect(game.status).toBe('active');
  });

  it('offering a draw back counts as accepting', () => {
    const offered = offerDraw(newGame(), WHITE.id, T0 + 1000);
    if (!offered.ok) throw new Error('offer failed');
    const counter = offerDraw(offered.state, BLACK.id, T0 + 2000);
    expect(counter.ok && counter.state.result?.reason).toBe('draw_agreement');
  });
});

describe('rematch', () => {
  it('swaps colours, resets board/clocks and links the series', () => {
    const finished = play(newGame(), ['f2f3', 'e7e5', 'g2g4', 'd8h4']);
    const result = rematch(finished, { id: 'game-2', nowMs: T0 + 100_000 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.state;
    expect(next.id).toBe('game-2');
    expect(next.players.white?.id).toBe(BLACK.id);
    expect(next.players.black?.id).toBe(WHITE.id);
    expect(next.status).toBe('active');
    expect(next.moves).toHaveLength(0);
    expect(next.clock.whiteMs).toBe(300_000);
    expect(next.rematchOf).toBe('game-1');
    expect(next.gameNumber).toBe(2);
    expect(next.timeControl).toEqual(finished.timeControl);
  });

  it('refuses a rematch of an unfinished game', () => {
    const result = rematch(newGame(), { id: 'game-2', nowMs: T0 });
    expect(result.ok).toBe(false);
  });

  it('supports offer → accept rematch flow', () => {
    const finished = play(newGame(), ['f2f3', 'e7e5', 'g2g4', 'd8h4']);
    const offered = offerRematch(finished, WHITE.id);
    expect(offered.ok && offered.state.rematchOfferBy).toBe('white');
    if (!offered.ok) return;

    const ownAccept = acceptRematch(offered.state, WHITE.id, { id: 'g2', nowMs: T0 });
    expect(!ownAccept.ok && ownAccept.error).toBe('cannot_accept_own_rematch_offer');

    const accepted = acceptRematch(offered.state, BLACK.id, { id: 'g2', nowMs: T0 + 1000 });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    expect(accepted.state.players.white?.id).toBe(BLACK.id);
    expect(accepted.previousGame.id).toBe('game-1');
  });
});

describe('export and persistence', () => {
  it('exports FEN and PGN with headers and result', () => {
    const game = play(newGame(), ['f2f3', 'e7e5', 'g2g4', 'd8h4']);
    expect(exportFen(game)).toBe(game.fen);
    const pgn = exportPgn(game);
    expect(pgn).toContain('[White "سارة"]');
    expect(pgn).toContain('[Black "خالد"]');
    expect(pgn).toContain('[Result "0-1"]');
    expect(pgn).toContain('[TimeControl "300+3"]');
    expect(pgn).toContain('1. f3 e5 2. g4 Qh4#');
  });

  it('serialize → deserialize round-trips exactly', () => {
    const game = play(newGame(), ['e2e4', 'e7e5', 'g1f3']);
    const restored = deserializeGame(serializeGame(game));
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.state).toEqual(game);
    // And the restored game is fully playable (history intact for repetition).
    const continued = applyMove(restored.state, BLACK.id, { from: 'b8', to: 'c6' }, T0 + 4000);
    expect(continued.ok).toBe(true);
  });

  it('rejects corrupt stored state instead of trusting it', () => {
    expect(deserializeGame('not json').ok).toBe(false);
    expect(deserializeGame('{"version":2}').ok).toBe(false);

    const game = play(newGame(), ['e2e4']);
    const tampered = { ...game, fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1' };
    const result = deserializeGame(JSON.stringify(tampered));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('corrupt_state');
  });
});
