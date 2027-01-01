/**
 * State-machine and clock edge cases: invalid transitions must return the
 * documented error code with the state deep-equal unchanged (the one
 * exception is a flag fall, which settles the game — asserted explicitly).
 */
import { describe, expect, it } from 'vitest';
import {
  TIME_CONTROL_PRESETS,
  acceptDraw,
  acceptRematch,
  applyMove,
  claimTimeout,
  classifyTimeControl,
  declineDraw,
  declineRematch,
  formatClock,
  getClock,
  isValidTimeControl,
  joinGame,
  makeTimeControl,
  offerDraw,
  offerRematch,
  rematch,
  resign,
} from '../src/shared/index.js';
import { BLACK, STRANGER, T0, WHITE, expectRejectedUnchanged, fenGame, newGame, play } from './helpers.js';

describe('clock arithmetic', () => {
  it('increment is credited after every move, including instant moves', () => {
    let game = newGame({ timeControl: makeTimeControl(3, 2) }); // 180s + 2s
    let result = applyMove(game, WHITE.id, { from: 'e2', to: 'e4' }, T0 + 10_000);
    expect(result.ok && result.state.clock.whiteMs).toBe(172_000); // 180-10+2
    if (!result.ok) return;
    game = result.state;

    result = applyMove(game, BLACK.id, { from: 'e7', to: 'e5' }, T0 + 15_000);
    expect(result.ok && result.state.clock.blackMs).toBe(177_000); // 180-5+2
    expect(result.ok && result.move.elapsedMs).toBe(5_000);
    if (!result.ok) return;
    game = result.state;

    // Instant reply: no time spent, increment still credited.
    result = applyMove(game, WHITE.id, { from: 'g1', to: 'f3' }, T0 + 15_000);
    expect(result.ok && result.state.clock.whiteMs).toBe(174_000); // 172-0+2
    expect(result.ok && result.move.elapsedMs).toBe(0);
  });

  it('increment can push the clock above the starting time', () => {
    const game = newGame({ timeControl: makeTimeControl(1, 5) });
    const result = applyMove(game, WHITE.id, { from: 'e2', to: 'e4' }, T0 + 1000);
    expect(result.ok && result.state.clock.whiteMs).toBe(64_000); // 60-1+5
  });

  it('sudden death credits nothing', () => {
    const game = newGame({ timeControl: makeTimeControl(1, 0) });
    const result = applyMove(game, WHITE.id, { from: 'e2', to: 'e4' }, T0 + 7000);
    expect(result.ok && result.state.clock.whiteMs).toBe(53_000);
  });

  it('only the running clock decreases; clock skew is clamped', () => {
    const game = play(newGame(), ['e2e4']); // black to move since T0+1s
    const reading = getClock(game, T0 + 31_000);
    expect(reading.blackMs).toBe(270_000);
    expect(reading.whiteMs).toBe(302_000);
    expect(reading.flagged).toBeNull();
    // A timestamp before the last move must not refund time.
    expect(getClock(game, T0 - 60_000).blackMs).toBe(300_000);
    const skewed = applyMove(game, BLACK.id, { from: 'e7', to: 'e5' }, T0 - 60_000);
    expect(skewed.ok && skewed.move.elapsedMs).toBe(0);
    expect(skewed.ok && skewed.state.clock.blackMs).toBe(303_000); // 300-0+3
  });

  it('formatClock: tenths under 20s, hours over 1h, negatives clamp', () => {
    expect(formatClock(0)).toBe('0:00.0');
    expect(formatClock(-5_000)).toBe('0:00.0');
    expect(formatClock(9_400)).toBe('0:09.4');
    expect(formatClock(19_999)).toBe('0:19.9');
    expect(formatClock(20_000)).toBe('0:20');
    expect(formatClock(65_000)).toBe('1:05');
    expect(formatClock(300_000)).toBe('5:00');
    expect(formatClock(3_723_000)).toBe('1:02:03');
  });

  it('classifyTimeControl boundaries (initial + 40×increment)', () => {
    expect(classifyTimeControl(179_999, 0)).toBe('bullet');
    expect(classifyTimeControl(180_000, 0)).toBe('blitz');
    expect(classifyTimeControl(60_000, 3_000)).toBe('blitz'); // 1+3 estimates 3min
    expect(classifyTimeControl(599_999, 0)).toBe('blitz');
    expect(classifyTimeControl(600_000, 0)).toBe('rapid');
    expect(classifyTimeControl(3_599_999, 0)).toBe('rapid');
    expect(classifyTimeControl(3_600_000, 0)).toBe('classical');
    expect(TIME_CONTROL_PRESETS['1+0']?.category).toBe('bullet');
    expect(TIME_CONTROL_PRESETS['5+3']?.category).toBe('blitz');
    expect(TIME_CONTROL_PRESETS['10+0']?.category).toBe('rapid');
  });

  it('isValidTimeControl rejects nonsense', () => {
    expect(isValidTimeControl(makeTimeControl(5, 3))).toBe(true);
    expect(isValidTimeControl({ initialMs: 0, incrementMs: 0, category: 'bullet' })).toBe(false);
    expect(isValidTimeControl({ initialMs: 60_000, incrementMs: -1, category: 'bullet' })).toBe(false);
    expect(isValidTimeControl({ initialMs: NaN, incrementMs: 0, category: 'bullet' })).toBe(false);
    expect(
      isValidTimeControl({ initialMs: 60_000, incrementMs: 0, category: 'hyper' as never }),
    ).toBe(false);
    expect(isValidTimeControl(null as never)).toBe(false);
  });
});

describe('timeout race: the exact flag moment', () => {
  // Defined behaviour: a move must arrive with time remaining (> 0). At the
  // exact millisecond the clock reaches zero the flag has fallen.
  const oneMinute = () => newGame({ timeControl: makeTimeControl(1, 0) });

  it('1ms before the flag the move counts', () => {
    const result = applyMove(oneMinute(), WHITE.id, { from: 'e2', to: 'e4' }, T0 + 59_999);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.clock.whiteMs).toBe(1);
    expect(result.state.status).toBe('active');
    expect(getClock(result.state, T0 + 59_999).flagged).toBeNull();
  });

  it('exactly at the flag moment the move is too late', () => {
    const game = oneMinute();
    expect(getClock(game, T0 + 60_000)).toMatchObject({ whiteMs: 0, flagged: 'white' });
    const result = applyMove(game, WHITE.id, { from: 'e2', to: 'e4' }, T0 + 60_000);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('timeout');
    // Documented exception: the returned state is the finished game.
    expect(result.state.status).toBe('finished');
    expect(result.state.result).toMatchObject({ winner: 'black', reason: 'timeout' });
    expect(result.state.moves).toHaveLength(0);
    expect(result.state.clock.whiteMs).toBe(0);
    // The input state itself is still untouched.
    expect(game.status).toBe('active');
  });

  it('claimTimeout succeeds exactly at expiry, not 1ms before', () => {
    const game = oneMinute();
    expectRejectedUnchanged(game, () => claimTimeout(game, T0 + 59_999, BLACK.id), 'not_timed_out');
    const claimed = claimTimeout(game, T0 + 60_000, BLACK.id);
    expect(claimed.ok && claimed.state.result?.reason).toBe('timeout');
  });

  it('flag check beats move legality', () => {
    const result = applyMove(oneMinute(), WHITE.id, { from: 'e2', to: 'e5' }, T0 + 61_000);
    expect(!result.ok && result.error).toBe('timeout');
  });

  it('the flagged player claiming their own flag still loses (server alarm)', () => {
    const claimed = claimTimeout(oneMinute(), T0 + 61_000, WHITE.id);
    expect(claimed.ok && claimed.state.result?.winner).toBe('black');
  });

  it('claimTimeout by a stranger / in waiting / finished games is rejected', () => {
    const game = oneMinute();
    expectRejectedUnchanged(game, () => claimTimeout(game, T0 + 61_000, STRANGER.id), 'not_a_player');
    const waiting = newGame({ black: null });
    expectRejectedUnchanged(waiting, () => claimTimeout(waiting, T0 + 999_000), 'game_not_active');
    const finished = play(newGame(), ['f2f3', 'e7e5', 'g2g4', 'd8h4']);
    expectRejectedUnchanged(finished, () => claimTimeout(finished, T0 + 999_000), 'game_already_finished');
  });
});

describe('timeout vs insufficient mating material', () => {
  const flagWhite = (fen: string) =>
    claimTimeout(fenGame(fen, { timeControl: makeTimeControl(1, 0) }), T0 + 61_000);

  it('K+B and K+N cannot win on time', () => {
    for (const fen of [
      '4k3/8/8/8/8/8/5b2/4K2Q w - - 0 1', // black K+B
      '4k3/8/8/8/8/8/5n2/4K2Q w - - 0 1', // black K+N
      '4k3/8/8/8/8/8/8/4K2Q w - - 0 1', // black bare K
    ]) {
      const claimed = flagWhite(fen);
      expect(claimed.ok && claimed.state.result).toMatchObject({
        winner: null,
        reason: 'timeout_vs_insufficient_material',
        scoreWhite: 0.5,
        scoreBlack: 0.5,
      });
    }
  });

  it('K+B+B, K+N+N, K+P and K+R can win on time', () => {
    for (const fen of [
      '4k3/8/8/8/8/8/5bb1/4K2Q w - - 0 1',
      '4k3/8/8/8/8/8/5nn1/4K2Q w - - 0 1',
      '4k3/8/8/8/8/8/5p2/4K2Q w - - 0 1',
      '4k3/8/8/8/8/8/5r2/4K2Q w - - 0 1',
    ]) {
      const claimed = flagWhite(fen);
      expect(claimed.ok && claimed.state.result).toMatchObject({ winner: 'black', reason: 'timeout' });
    }
  });

  it('symmetric: black flags against white K+B is a draw', () => {
    const game = fenGame('4k2q/8/8/8/8/8/5B2/4K3 b - - 0 1', {
      timeControl: makeTimeControl(1, 0),
    });
    const claimed = claimTimeout(game, T0 + 61_000);
    expect(claimed.ok && claimed.state.result).toMatchObject({
      winner: null,
      reason: 'timeout_vs_insufficient_material',
    });
  });
});

describe('invalid moves leave the state unchanged', () => {
  it('stranger, wrong turn, opponent piece, empty square, same square', () => {
    const game = newGame();
    expectRejectedUnchanged(game, () => applyMove(game, STRANGER.id, { from: 'e2', to: 'e4' }, T0 + 1), 'not_a_player');
    expectRejectedUnchanged(game, () => applyMove(game, BLACK.id, { from: 'e7', to: 'e5' }, T0 + 1), 'not_your_turn');
    expectRejectedUnchanged(game, () => applyMove(game, WHITE.id, { from: 'e7', to: 'e5' }, T0 + 1), 'illegal_move');
    expectRejectedUnchanged(game, () => applyMove(game, WHITE.id, { from: 'e3', to: 'e4' }, T0 + 1), 'illegal_move');
    expectRejectedUnchanged(game, () => applyMove(game, WHITE.id, { from: 'e2', to: 'e2' }, T0 + 1), 'illegal_move');
  });

  it('malformed squares and missing move objects are format errors, not throws', () => {
    const game = newGame();
    for (const move of [
      { from: 'E2', to: 'e4' },
      { from: 'e0', to: 'e4' },
      { from: 'e9', to: 'e4' },
      { from: 'ee', to: 'e4' },
      { from: 'e22', to: 'e4' },
      { from: '', to: 'e4' },
      { from: 'e2', to: 'i4' },
    ]) {
      expectRejectedUnchanged(game, () => applyMove(game, WHITE.id, move, T0 + 1), 'invalid_move_format');
    }
    expectRejectedUnchanged(
      game,
      () => applyMove(game, WHITE.id, null as never, T0 + 1),
      'invalid_move_format',
    );
    expectRejectedUnchanged(
      game,
      () => applyMove(game, WHITE.id, { from: 42 as never, to: 'e4' }, T0 + 1),
      'invalid_move_format',
    );
  });

  it('a successful move does not mutate the input state', () => {
    const game = newGame();
    const snapshot = structuredClone(game);
    applyMove(game, WHITE.id, { from: 'e2', to: 'e4' }, T0 + 1000);
    expect(game).toEqual(snapshot);
  });
});

describe('joinGame invalid transitions', () => {
  it('joining a finished game, a full game, twice, or with bogus info', () => {
    const finished = play(newGame(), ['f2f3', 'e7e5', 'g2g4', 'd8h4']);
    expectRejectedUnchanged(finished, () => joinGame(finished, STRANGER, T0), 'game_already_finished');

    const full = newGame();
    expectRejectedUnchanged(full, () => joinGame(full, STRANGER, T0), 'game_full');

    const waiting = newGame({ black: null });
    expectRejectedUnchanged(
      waiting,
      () => joinGame(waiting, { id: WHITE.id, displayName: 'اسم آخر' }, T0),
      'already_joined',
    );
    expectRejectedUnchanged(waiting, () => joinGame(waiting, null as never, T0), 'not_a_player');
    expectRejectedUnchanged(
      waiting,
      () => joinGame(waiting, { id: '', displayName: 'x' }, T0),
      'not_a_player',
    );
  });

  it('preferred colour taken → takes the free seat instead', () => {
    const waiting = newGame({ black: null }); // white taken
    const joined = joinGame(waiting, BLACK, T0, 'white');
    expect(joined.ok && joined.state.players.black?.id).toBe(BLACK.id);
    expect(joined.ok && joined.state.status).toBe('active');
  });

  it('joining a black-only waiting game seats white and starts white clock', () => {
    const waiting = newGame({ white: null });
    const joined = joinGame(waiting, WHITE, T0 + 10_000);
    expect(joined.ok && joined.state.players.white?.id).toBe(WHITE.id);
    expect(joined.ok && joined.state.clock.running).toBe('white');
    expect(joined.ok && getClock(joined.state, T0 + 15_000).whiteMs).toBe(295_000);
  });

  it('custom FEN with black to move: black clock runs once both seated', () => {
    const waiting = fenGame('4k3/8/8/8/8/8/8/4K2R b - - 0 1', { black: null });
    const joined = joinGame(waiting, BLACK, T0 + 10_000);
    expect(joined.ok && joined.state.turn).toBe('black');
    expect(joined.ok && joined.state.clock.running).toBe('black');
  });
});

describe('draw offer state machine', () => {
  it('offer in waiting/finished games and by strangers is rejected unchanged', () => {
    const waiting = newGame({ black: null });
    expectRejectedUnchanged(waiting, () => offerDraw(waiting, WHITE.id, T0), 'game_not_active');
    const finished = play(newGame(), ['f2f3', 'e7e5', 'g2g4', 'd8h4']);
    expectRejectedUnchanged(finished, () => offerDraw(finished, WHITE.id, T0), 'game_not_active');
    expectRejectedUnchanged(finished, () => acceptDraw(finished, WHITE.id, T0), 'game_not_active');
    const game = newGame();
    expectRejectedUnchanged(game, () => offerDraw(game, STRANGER.id, T0), 'not_a_player');
    expectRejectedUnchanged(game, () => acceptDraw(game, STRANGER.id, T0), 'not_a_player');
    expectRejectedUnchanged(game, () => declineDraw(game, STRANGER.id), 'not_a_player');
  });

  it('double offer and accepting your own offer are rejected unchanged', () => {
    const offered = offerDraw(newGame(), WHITE.id, T0 + 1000);
    if (!offered.ok) throw new Error('offer failed');
    expectRejectedUnchanged(offered.state, () => offerDraw(offered.state, WHITE.id, T0 + 2000), 'draw_already_offered');
    expectRejectedUnchanged(offered.state, () => acceptDraw(offered.state, WHITE.id, T0 + 2000), 'cannot_accept_own_draw_offer');
  });

  it('accepting after the offer lapsed by moving is rejected', () => {
    // White offers, Black moves (implicit decline), White moves: no offer.
    const offered = offerDraw(newGame(), WHITE.id, T0 + 1000);
    if (!offered.ok) throw new Error('offer failed');
    let game = play(offered.state, ['e2e4'], T0 + 1000); // offerer's own move: offer stands
    expect(game.drawOfferBy).toBe('white');
    game = play(game, ['e7e5'], T0 + 2000); // opponent moves: offer lapses
    expect(game.drawOfferBy).toBeNull();
    expectRejectedUnchanged(game, () => acceptDraw(game, BLACK.id, T0 + 3000), 'no_draw_offer');
    expectRejectedUnchanged(game, () => declineDraw(game, BLACK.id), 'no_draw_offer');
  });

  it('the offerer may withdraw their own offer via declineDraw', () => {
    const offered = offerDraw(newGame(), WHITE.id, T0 + 1000);
    if (!offered.ok) throw new Error('offer failed');
    const withdrawn = declineDraw(offered.state, WHITE.id);
    expect(withdrawn.ok && withdrawn.state.drawOfferBy).toBeNull();
    expect(withdrawn.ok && withdrawn.state.status).toBe('active');
  });

  it('an outstanding offer does not pause the clock', () => {
    const offered = offerDraw(newGame(), WHITE.id, T0 + 10_000);
    if (!offered.ok) throw new Error('offer failed');
    expect(getClock(offered.state, T0 + 40_000).whiteMs).toBe(260_000);
  });

  it('offering after your flag fell settles the timeout instead', () => {
    const game = newGame({ timeControl: makeTimeControl(1, 0) });
    const result = offerDraw(game, WHITE.id, T0 + 61_000);
    expect(!result.ok && result.error).toBe('timeout');
    expect(result.state.status).toBe('finished');
    expect(result.state.result).toMatchObject({ winner: 'black', reason: 'timeout' });
  });

  it('accepting after your flag fell loses on time, not a draw', () => {
    // e4 played at T0+1s; black to move with 60s. White offers; black
    // accepts after their flag fell.
    let game = newGame({ timeControl: makeTimeControl(1, 0) });
    game = play(game, ['e2e4']);
    const offered = offerDraw(game, WHITE.id, T0 + 2000);
    if (!offered.ok) throw new Error('offer failed');
    const result = acceptDraw(offered.state, BLACK.id, T0 + 62_000);
    expect(!result.ok && result.error).toBe('timeout');
    expect(result.state.result).toMatchObject({ winner: 'white', reason: 'timeout' });
  });
});

describe('resign invalid transitions', () => {
  it('resigning a finished game or as a stranger is rejected unchanged', () => {
    const finished = play(newGame(), ['f2f3', 'e7e5', 'g2g4', 'd8h4']);
    expectRejectedUnchanged(finished, () => resign(finished, WHITE.id, T0), 'game_already_finished');
    const game = newGame();
    expectRejectedUnchanged(game, () => resign(game, STRANGER.id, T0), 'not_a_player');
    const waiting = newGame({ black: null });
    expectRejectedUnchanged(waiting, () => resign(waiting, STRANGER.id, T0), 'not_a_player');
    expect(waiting.status).toBe('waiting'); // stranger cannot abort it
  });

  it('resigning after your own flag fell records a timeout, not resignation', () => {
    const game = newGame({ timeControl: makeTimeControl(1, 0) });
    const result = resign(game, WHITE.id, T0 + 61_000);
    expect(result.ok && result.state.result).toMatchObject({ winner: 'black', reason: 'timeout' });
  });

  it('resigning after the opponent flagged records your timeout win', () => {
    const game = newGame({ timeControl: makeTimeControl(1, 0) });
    const result = resign(game, BLACK.id, T0 + 61_000); // white flagged
    expect(result.ok && result.state.result).toMatchObject({ winner: 'black', reason: 'timeout' });
  });

  it('resignation clears any outstanding draw offer', () => {
    const offered = offerDraw(newGame(), WHITE.id, T0 + 1000);
    if (!offered.ok) throw new Error('offer failed');
    const result = resign(offered.state, BLACK.id, T0 + 2000);
    expect(result.ok && result.state.drawOfferBy).toBeNull();
    expect(result.ok && result.state.result?.reason).toBe('resignation');
  });
});

describe('rematch invalid transitions', () => {
  const finishedGame = () => play(newGame(), ['f2f3', 'e7e5', 'g2g4', 'd8h4']);

  it('rematch of waiting/active games is rejected unchanged', () => {
    const waiting = newGame({ black: null });
    expectRejectedUnchanged(waiting, () => rematch(waiting, { id: 'g2', nowMs: T0 }), 'game_not_active');
    const active = newGame();
    expectRejectedUnchanged(active, () => rematch(active, { id: 'g2', nowMs: T0 }), 'game_not_active');
  });

  it('rematch of an aborted one-player game is rejected', () => {
    const aborted = resign(newGame({ black: null }), WHITE.id, T0);
    if (!aborted.ok) throw new Error('abort failed');
    expect(aborted.state.result?.reason).toBe('aborted');
    expectRejectedUnchanged(aborted.state, () => rematch(aborted.state, { id: 'g2', nowMs: T0 }), 'game_not_active');
  });

  it('offer/accept/decline rematch in the wrong phase or by strangers', () => {
    const active = newGame();
    expectRejectedUnchanged(active, () => offerRematch(active, WHITE.id), 'game_not_active');
    expectRejectedUnchanged(active, () => acceptRematch(active, WHITE.id, { id: 'g2', nowMs: T0 }), 'game_not_active');

    const finished = finishedGame();
    expectRejectedUnchanged(finished, () => offerRematch(finished, STRANGER.id), 'not_a_player');
    expectRejectedUnchanged(finished, () => acceptRematch(finished, BLACK.id, { id: 'g2', nowMs: T0 }), 'no_rematch_offer');
    expectRejectedUnchanged(finished, () => declineRematch(finished, BLACK.id), 'no_rematch_offer');
    expectRejectedUnchanged(finished, () => declineRematch(finished, STRANGER.id), 'not_a_player');

    const offered = offerRematch(finished, WHITE.id);
    if (!offered.ok) throw new Error('offer failed');
    expectRejectedUnchanged(offered.state, () => acceptRematch(offered.state, WHITE.id, { id: 'g2', nowMs: T0 }), 'cannot_accept_own_rematch_offer');
    expectRejectedUnchanged(offered.state, () => acceptRematch(offered.state, STRANGER.id, { id: 'g2', nowMs: T0 }), 'not_a_player');

    // Declined offer can no longer be accepted.
    const declined = declineRematch(offered.state, BLACK.id);
    if (!declined.ok) throw new Error('decline failed');
    expect(declined.state.rematchOfferBy).toBeNull();
    expectRejectedUnchanged(declined.state, () => acceptRematch(declined.state, BLACK.id, { id: 'g2', nowMs: T0 }), 'no_rematch_offer');
  });

  it('re-offering a rematch as the same player is idempotent', () => {
    const finished = finishedGame();
    const once = offerRematch(finished, WHITE.id);
    if (!once.ok) throw new Error('offer failed');
    const twice = offerRematch(once.state, WHITE.id);
    expect(twice.ok && twice.state.rematchOfferBy).toBe('white');
    expect(twice.ok && twice.state.status).toBe('finished');
  });

  it('rematch chain: colours swap back, gameNumber increments, rated preserved', () => {
    const finished = play(newGame({ rated: false }), ['f2f3', 'e7e5', 'g2g4', 'd8h4']);
    const second = rematch(finished, { id: 'g2', nowMs: T0 + 100_000 });
    if (!second.ok) throw new Error('rematch failed');
    expect(second.state.rated).toBe(false);
    expect(second.state.players.white?.id).toBe(BLACK.id);

    // Black (now White) resigns game 2; rematch again restores colours.
    const resigned = resign(second.state, BLACK.id, T0 + 101_000);
    if (!resigned.ok) throw new Error('resign failed');
    const third = rematch(resigned.state, { id: 'g3', nowMs: T0 + 102_000 });
    if (!third.ok) throw new Error('rematch 2 failed');
    expect(third.state.gameNumber).toBe(3);
    expect(third.state.rematchOf).toBe('g2');
    expect(third.state.players.white?.id).toBe(WHITE.id);
    expect(third.state.players.black?.id).toBe(BLACK.id);
  });
});
