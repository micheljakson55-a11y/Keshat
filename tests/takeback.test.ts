/**
 * Takeback (تراجع): consent-based undo in the shared core
 * (offerTakeback/acceptTakeback/declineTakeback/expireTakebackOffer)
 * and over the table protocol (takeback_offer/accept/decline →
 * takeback_offered/accepted/declined/expired broadcasts).
 */
import { describe, expect, it } from 'vitest';
import {
  acceptTakeback,
  applyMove,
  createGame,
  declineTakeback,
  deserializeGame,
  expireTakebackOffer,
  getClock,
  makeTimeControl,
  offerDraw,
  offerTakeback,
  resign,
  serializeGame,
  TAKEBACK_COOLDOWN_MS,
  TAKEBACK_MAX_REQUESTS,
  TAKEBACK_OFFER_TTL_MS,
  type GameState,
} from '../src/shared/index.js';
import { TableRoom, type RoomConnection, type RoomIdentity } from '../src/worker/table-core';
import type { RoomMetaRecord } from '../src/worker/store';
import { BLACK, expectRejectedUnchanged, newGame, play, STRANGER, T0, WHITE } from './helpers.js';

/* ------------------------------------------------------------------ */
/* Shared core                                                         */
/* ------------------------------------------------------------------ */

describe('takeback: shared core rewind', () => {
  it('accept rewinds one ply when the opponent has not replied', () => {
    const game = play(newGame(), ['e2e4', 'e7e5', 'g1f3']); // White just moved
    const fenAfterE5 = game.moves[1]!.fenAfter;
    const offered = offerTakeback(game, WHITE.id, T0 + 4_000);
    expect(offered.ok && offered.state.takebackOfferBy).toBe('white');
    expect(offered.ok && offered.state.takebackRequests.white).toBe(1);

    const accepted = acceptTakeback(offered.ok ? offered.state : game, BLACK.id, T0 + 5_000);
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    expect(accepted.rewoundPlies).toBe(1);
    expect(accepted.takebackBy).toBe('white');
    expect(accepted.state.moves).toHaveLength(2);
    expect(accepted.state.fen).toBe(fenAfterE5);
    expect(accepted.state.turn).toBe('white');
    expect(accepted.state.takebackOfferBy).toBeNull();
    expect(accepted.state.status).toBe('active');
    // The requester can immediately play a different move, ply numbering intact.
    const replayed = applyMove(accepted.state, WHITE.id, { from: 'd2', to: 'd4' }, T0 + 6_000);
    expect(replayed.ok && replayed.move.ply).toBe(3);
    expect(replayed.ok && replayed.move.san).toBe('d4');
  });

  it('accept rewinds a full round when the opponent already replied', () => {
    const game = play(newGame(), ['e2e4', 'e7e5', 'g1f3', 'b8c6']); // White to move
    const offered = offerTakeback(game, WHITE.id, T0 + 5_000);
    const accepted = acceptTakeback(offered.ok ? offered.state : game, BLACK.id, T0 + 6_000);
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    expect(accepted.rewoundPlies).toBe(2);
    expect(accepted.state.moves.map((m) => m.san)).toEqual(['e4', 'e5']);
    expect(accepted.state.turn).toBe('white');
  });

  it('works for Black as requester, one ply and full round', () => {
    const onePly = play(newGame(), ['e2e4', 'e7e5']); // Black just moved
    const offered1 = offerTakeback(onePly, BLACK.id, T0 + 3_000);
    const accepted1 = acceptTakeback(offered1.ok ? offered1.state : onePly, WHITE.id, T0 + 4_000);
    expect(accepted1.ok && accepted1.rewoundPlies).toBe(1);
    expect(accepted1.ok && accepted1.state.turn).toBe('black');
    expect(accepted1.ok && accepted1.state.moves).toHaveLength(1);

    const fullRound = play(newGame(), ['e2e4', 'e7e5', 'g1f3']); // Black to move
    const offered2 = offerTakeback(fullRound, BLACK.id, T0 + 4_000);
    const accepted2 = acceptTakeback(offered2.ok ? offered2.state : fullRound, WHITE.id, T0 + 5_000);
    expect(accepted2.ok && accepted2.rewoundPlies).toBe(2);
    expect(accepted2.ok && accepted2.state.moves.map((m) => m.san)).toEqual(['e4']);
    expect(accepted2.ok && accepted2.state.turn).toBe('black');
  });

  it('restores both clocks to the snapshot from the start of the rewound turn', () => {
    // 5+3. Distinct think times so every clock value is identifiable.
    let game = newGame();
    const move = (id: string, from: string, to: string, atMs: number) => {
      const result = applyMove(game, id, { from, to }, atMs);
      if (!result.ok) throw new Error(result.error);
      game = result.state;
    };
    move(WHITE.id, 'e2', 'e4', T0 + 10_000); // White: 300-10+3 = 293s
    move(BLACK.id, 'e7', 'e5', T0 + 25_000); // Black: 300-15+3 = 288s
    move(WHITE.id, 'g1', 'f3', T0 + 60_000); // White: 293-35+3 = 261s (the mistake)
    move(BLACK.id, 'b8', 'c6', T0 + 70_000); // Black: 288-10+3 = 281s

    const offered = offerTakeback(game, WHITE.id, T0 + 75_000);
    const accepted = acceptTakeback(offered.ok ? offered.state : game, BLACK.id, T0 + 80_000);
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    // Snapshot from before Nf3: White 293s, Black 288s; White's clock
    // restarts at the moment of acceptance, negotiation time uncharged.
    expect(accepted.state.clock).toEqual({
      whiteMs: 293_000,
      blackMs: 288_000,
      lastMoveAtMs: T0 + 80_000,
      running: 'white',
    });
    expect(getClock(accepted.state, T0 + 85_000).whiteMs).toBe(288_000);
    expect(getClock(accepted.state, T0 + 85_000).blackMs).toBe(288_000);
  });

  it('rewinding to before the first move restores the initial clocks', () => {
    const game = play(newGame(), ['e2e4']);
    const offered = offerTakeback(game, WHITE.id, T0 + 2_000);
    const accepted = acceptTakeback(offered.ok ? offered.state : game, BLACK.id, T0 + 3_000);
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    expect(accepted.state.moves).toHaveLength(0);
    expect(accepted.state.clock.whiteMs).toBe(300_000);
    expect(accepted.state.clock.blackMs).toBe(300_000);
    expect(accepted.state.turn).toBe('white');
  });

  it('accepting clears an outstanding draw offer', () => {
    const game = play(newGame(), ['e2e4']);
    const draw = offerDraw(game, BLACK.id, T0 + 2_000);
    const offered = offerTakeback(draw.ok ? draw.state : game, WHITE.id, T0 + 3_000);
    const accepted = acceptTakeback(offered.ok ? offered.state : game, BLACK.id, T0 + 4_000);
    expect(accepted.ok && accepted.state.drawOfferBy).toBeNull();
  });
});

describe('takeback: shared core rules', () => {
  it('decline clears the request and starts the requester cooldown', () => {
    const game = play(newGame(), ['e2e4', 'e7e5']);
    const offered = offerTakeback(game, WHITE.id, T0 + 3_000);
    const declined = declineTakeback(offered.ok ? offered.state : game, BLACK.id, T0 + 4_000);
    expect(declined.ok).toBe(true);
    if (!declined.ok) return;
    expect(declined.offeredBy).toBe('white');
    expect(declined.withdrawn).toBe(false);
    expect(declined.state.takebackOfferBy).toBeNull();
    expect(declined.state.takebackLastDeclinedAtMs.white).toBe(T0 + 4_000);

    expectRejectedUnchanged(declined.state, () =>
      offerTakeback(declined.state, WHITE.id, T0 + 4_000 + TAKEBACK_COOLDOWN_MS - 1),
    'takeback_cooldown');
    // The opponent is not cooled down, and the requester may ask again
    // once the cooldown has elapsed.
    expect(offerTakeback(declined.state, BLACK.id, T0 + 5_000).ok).toBe(true);
    expect(
      offerTakeback(declined.state, WHITE.id, T0 + 4_000 + TAKEBACK_COOLDOWN_MS).ok,
    ).toBe(true);
  });

  it('requester declining their own request withdraws it, no cooldown', () => {
    const game = play(newGame(), ['e2e4']);
    const offered = offerTakeback(game, WHITE.id, T0 + 2_000);
    const withdrawn = declineTakeback(offered.ok ? offered.state : game, WHITE.id, T0 + 3_000);
    expect(withdrawn.ok && withdrawn.withdrawn).toBe(true);
    expect(withdrawn.ok && withdrawn.state.takebackLastDeclinedAtMs.white).toBeNull();
    expect(withdrawn.ok && offerTakeback(withdrawn.state, WHITE.id, T0 + 3_001).ok).toBe(true);
  });

  it(`caps requests at ${TAKEBACK_MAX_REQUESTS} per player per game`, () => {
    let game = play(newGame({ timeControl: makeTimeControl(30, 0) }), ['e2e4', 'e7e5']);
    let now = T0 + 3_000;
    for (let i = 0; i < TAKEBACK_MAX_REQUESTS; i++) {
      const offered = offerTakeback(game, WHITE.id, now);
      expect(offered.ok).toBe(true);
      const declined = declineTakeback(offered.ok ? offered.state : game, BLACK.id, now + 1_000);
      expect(declined.ok).toBe(true);
      if (declined.ok) game = declined.state;
      now += TAKEBACK_COOLDOWN_MS + 2_000;
    }
    expect(game.takebackRequests.white).toBe(TAKEBACK_MAX_REQUESTS);
    expectRejectedUnchanged(game, () => offerTakeback(game, WHITE.id, now), 'takeback_limit_reached');
    // Black's allowance is untouched.
    expect(offerTakeback(game, BLACK.id, now).ok).toBe(true);
  });

  it('expires unanswered after the TTL; expiry has no cooldown', () => {
    const game = play(newGame(), ['e2e4']);
    const offered = offerTakeback(game, WHITE.id, T0 + 2_000);
    const pending = offered.ok ? offered.state : game;

    const early = expireTakebackOffer(pending, T0 + 2_000 + TAKEBACK_OFFER_TTL_MS - 1);
    expect(early.ok && early.expiredBy).toBeNull();
    expect(early.ok && early.state.takebackOfferBy).toBe('white');

    const expired = expireTakebackOffer(pending, T0 + 2_000 + TAKEBACK_OFFER_TTL_MS);
    expect(expired.ok && expired.expiredBy).toBe('white');
    expect(expired.ok && expired.state.takebackOfferBy).toBeNull();
    // Immediately re-asking is allowed (the expired request still counted).
    const again = expired.ok && offerTakeback(expired.state, WHITE.id, T0 + 32_001);
    expect(again && again.ok && again.state.takebackRequests.white).toBe(2);
  });

  it('accept/decline after expiry fail with takeback_expired and a cleared state', () => {
    const game = play(newGame(), ['e2e4']);
    const offered = offerTakeback(game, WHITE.id, T0 + 2_000);
    const pending = offered.ok ? offered.state : game;
    const late = T0 + 2_000 + TAKEBACK_OFFER_TTL_MS;

    const accepted = acceptTakeback(pending, BLACK.id, late);
    expect(accepted.ok).toBe(false);
    if (!accepted.ok) expect(accepted.error).toBe('takeback_expired');
    expect(accepted.state.takebackOfferBy).toBeNull();
    expect(accepted.state.moves).toHaveLength(1); // nothing rewound

    const declined = declineTakeback(pending, BLACK.id, late);
    expect(declined.ok).toBe(false);
    if (!declined.ok) expect(declined.error).toBe('takeback_expired');
    expect(declined.state.takebackOfferBy).toBeNull();
    expect(declined.state.takebackLastDeclinedAtMs.white).toBeNull(); // no cooldown
  });

  it('any move cancels a pending request, whoever moves', () => {
    // Opponent moves instead of answering.
    const game = play(newGame(), ['e2e4']);
    const offered = offerTakeback(game, WHITE.id, T0 + 2_000);
    const replied = applyMove(
      offered.ok ? offered.state : game, BLACK.id, { from: 'e7', to: 'e5' }, T0 + 3_000,
    );
    expect(replied.ok && replied.state.takebackOfferBy).toBeNull();

    // Requester moves instead of waiting.
    const game2 = play(newGame(), ['e2e4', 'e7e5']);
    const offered2 = offerTakeback(game2, WHITE.id, T0 + 3_000);
    const moved = applyMove(
      offered2.ok ? offered2.state : game2, WHITE.id, { from: 'g1', to: 'f3' }, T0 + 4_000,
    );
    expect(moved.ok && moved.state.takebackOfferBy).toBeNull();
  });

  it('rejects when the game is over, not started, or the requester has not moved', () => {
    const fresh = newGame();
    expectRejectedUnchanged(fresh, () => offerTakeback(fresh, WHITE.id, T0 + 1_000), 'takeback_no_moves');
    const afterE4 = play(newGame(), ['e2e4']);
    expectRejectedUnchanged(afterE4, () => offerTakeback(afterE4, BLACK.id, T0 + 2_000), 'takeback_no_moves');

    const resigned = resign(afterE4, BLACK.id, T0 + 2_000);
    const finished = resigned.ok ? resigned.state : afterE4;
    expectRejectedUnchanged(finished, () => offerTakeback(finished, WHITE.id, T0 + 3_000), 'game_already_finished');
    expectRejectedUnchanged(finished, () => acceptTakeback(finished, BLACK.id, T0 + 3_000), 'game_already_finished');
    expectRejectedUnchanged(finished, () => declineTakeback(finished, BLACK.id, T0 + 3_000), 'game_already_finished');

    const waiting = createGame({
      id: 'waiting-1', timeControl: makeTimeControl(5, 3), nowMs: T0, white: WHITE,
    });
    expectRejectedUnchanged(waiting, () => offerTakeback(waiting, WHITE.id, T0 + 1_000), 'game_not_active');
  });

  it('rejects double offers, offering over a pending request, own accept, strangers', () => {
    const game = play(newGame(), ['e2e4', 'e7e5']);
    expectRejectedUnchanged(game, () => acceptTakeback(game, BLACK.id, T0 + 3_000), 'no_takeback_offer');
    expectRejectedUnchanged(game, () => declineTakeback(game, BLACK.id, T0 + 3_000), 'no_takeback_offer');
    expectRejectedUnchanged(game, () => offerTakeback(game, STRANGER.id, T0 + 3_000), 'not_a_player');

    const offered = offerTakeback(game, WHITE.id, T0 + 3_000);
    const pending = offered.ok ? offered.state : game;
    expectRejectedUnchanged(pending, () => offerTakeback(pending, WHITE.id, T0 + 4_000), 'takeback_already_offered');
    expectRejectedUnchanged(pending, () => offerTakeback(pending, BLACK.id, T0 + 4_000), 'takeback_already_offered');
    expectRejectedUnchanged(pending, () => acceptTakeback(pending, WHITE.id, T0 + 4_000), 'cannot_accept_own_takeback_offer');
  });

  it('a flag that falls during negotiation stands; takeback cannot rescue it', () => {
    const bullet = { initialMs: 10_000, incrementMs: 0, category: 'bullet' as const };
    let game = newGame({ timeControl: bullet });
    const e4 = applyMove(game, WHITE.id, { from: 'e2', to: 'e4' }, T0 + 1_000);
    game = e4.ok ? e4.state : game;
    const e5 = applyMove(game, BLACK.id, { from: 'e7', to: 'e5' }, T0 + 2_000);
    game = e5.ok ? e5.state : game;
    // White to move with 9s left (flags at T0+11_000); asks, Black accepts late.
    const offered = offerTakeback(game, WHITE.id, T0 + 3_000);
    const accepted = acceptTakeback(offered.ok ? offered.state : game, BLACK.id, T0 + 12_000);
    expect(accepted.ok).toBe(false);
    if (!accepted.ok) expect(accepted.error).toBe('timeout');
    expect(accepted.state.status).toBe('finished');
    expect(accepted.state.result?.winner).toBe('black');
    expect(accepted.state.takebackOfferBy).toBeNull();
  });

  it('persists through serialize/deserialize; old stored games get defaults', () => {
    const game = play(newGame(), ['e2e4', 'e7e5']);
    const offered = offerTakeback(game, WHITE.id, T0 + 3_000);
    const pending = offered.ok ? offered.state : game;
    const restored = deserializeGame(serializeGame(pending));
    expect(restored.ok && restored.state.takebackOfferBy).toBe('white');
    expect(restored.ok && restored.state.takebackRequests.white).toBe(1);

    // A game stored before takeback existed: fields absent entirely.
    const legacy = JSON.parse(serializeGame(game)) as Record<string, unknown>;
    delete legacy['takebackOfferBy'];
    delete legacy['takebackOfferedAtMs'];
    delete legacy['takebackRequests'];
    delete legacy['takebackLastDeclinedAtMs'];
    const migrated = deserializeGame(JSON.stringify(legacy));
    expect(migrated.ok).toBe(true);
    expect(migrated.ok && migrated.state.takebackOfferBy).toBeNull();
    expect(migrated.ok && offerTakeback(migrated.state, WHITE.id, T0 + 3_000).ok).toBe(true);

    // Tampered bookkeeping is corrupt, not trusted.
    const tampered = JSON.parse(serializeGame(pending)) as Record<string, any>;
    tampered['takebackRequests'] = { white: 99, black: 0 };
    expect(deserializeGame(JSON.stringify(tampered)).ok).toBe(false);
    const orphan = JSON.parse(serializeGame(pending)) as Record<string, any>;
    orphan['takebackOfferedAtMs'] = null; // offer without a timestamp
    expect(deserializeGame(JSON.stringify(orphan)).ok).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* Table protocol                                                      */
/* ------------------------------------------------------------------ */

type Json = Record<string, any>;

class FakeConn implements RoomConnection {
  sent: Json[] = [];
  closeCode: number | null = null;
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Json);
  }
  close(code?: number): void {
    this.closeCode = code ?? 1000;
  }
  ofType(type: string): Json[] {
    return this.sent.filter((m) => m.type === type);
  }
  last(type: string): Json | undefined {
    return this.ofType(type).at(-1);
  }
}

const T_START = 1_700_000_000_000;

function identity(id: string, name: string): RoomIdentity {
  return { id, name, country: 'SA', rating: 1500, isGuest: true, authenticated: true };
}

/** A started rated 10+5 table with both players connected and ready. */
async function startedRoom() {
  const clock = { t: T_START };
  const meta: RoomMetaRecord = {
    code: 'TAKEBK',
    creatorId: 'u-a',
    hostSeat: 'white',
    visibility: 'public',
    state: 'waiting',
    rated: true,
    initialMs: 600_000,
    incrementMs: 5_000,
    category: 'rapid',
    isQuick: false,
    whiteId: null,
    blackId: null,
    spectators: 0,
    createdAt: T_START,
    closedAt: null,
    white: null,
    black: null,
  };
  const room = new TableRoom({ meta, store: null, now: () => clock.t });
  const connA = new FakeConn();
  const connB = new FakeConn();
  await room.connect(connA, identity('u-a', 'أحمد'), 'white');
  await room.connect(connB, identity('u-b', 'Sara'), 'black');
  const send = async (conn: FakeConn, type: string, data: Json = {}, id?: string) => {
    await room.handleMessage(conn, JSON.stringify({ type, ...(id ? { id } : {}), data }));
  };
  await send(connA, 'ready');
  await send(connB, 'ready');
  expect(connA.last('game_started')).toBeTruthy();
  let moveSeq = 0;
  const move = async (conn: FakeConn, from: string, to: string) => {
    moveSeq += 1;
    await send(conn, 'move', { from, to }, `m-${moveSeq}`);
  };
  return { room, clock, connA, connB, send, move };
}

describe('takeback: table protocol', () => {
  it('offer broadcasts to both; accept after a reply rewinds the full round with snapshot', async () => {
    const { clock, connA, connB, send, move } = await startedRoom();
    clock.t += 10_000;
    await move(connA, 'e2', 'e4'); // White 600-10+5 = 595s
    clock.t += 15_000;
    await move(connB, 'e7', 'e5'); // Black 600-15+5 = 590s
    clock.t += 35_000;
    await move(connA, 'g1', 'f3'); // the mistake
    clock.t += 10_000;
    await move(connB, 'b8', 'c6');
    const fenAfterE5 = connA.last('move_applied')!.data.game.moves[1].fenAfter;

    clock.t += 5_000;
    await send(connA, 'takeback_offer');
    for (const conn of [connA, connB]) {
      const offered = conn.last('takeback_offered')!;
      expect(offered.data.by).toBe('white');
      expect(offered.data.byId).toBe('u-a');
      expect(offered.data.expiresAtMs).toBe(clock.t + TAKEBACK_OFFER_TTL_MS);
      expect(offered.data.table.takebackOfferBy).toBe('white');
      expect(offered.seq).toBeGreaterThan(0);
    }

    clock.t += 5_000;
    await send(connB, 'takeback_accept');
    for (const conn of [connA, connB]) {
      const accepted = conn.last('takeback_accepted')!;
      expect(accepted.data.by).toBe('white');
      expect(accepted.data.byId).toBe('u-a');
      expect(accepted.data.acceptedBy).toBe('black');
      expect(accepted.data.rewoundPlies).toBe(2);
      expect(accepted.data.fen).toBe(fenAfterE5);
      expect(accepted.data.turn).toBe('white');
      expect(accepted.data.moveCount).toBe(2);
      expect(accepted.data.game.moves).toHaveLength(2);
      expect(accepted.data.game.fen).toBe(fenAfterE5);
      expect(accepted.data.table.takebackOfferBy).toBeNull();
      // Clocks restored to the start of White's rewound turn.
      expect(accepted.data.clocks.whiteMs).toBe(595_000);
      expect(accepted.data.clocks.blackMs).toBe(590_000);
      expect(accepted.data.clocks.running).toBe('white');
    }
    // Play continues from the rewound position.
    await move(connA, 'd2', 'd4');
    expect(connB.last('move_applied')!.data.move.san).toBe('d4');
  });

  it('accept before a reply rewinds one ply', async () => {
    const { connA, connB, send, move } = await startedRoom();
    await move(connA, 'e2', 'e4');
    await move(connB, 'e7', 'e5');
    await move(connA, 'g1', 'f3');
    await send(connA, 'takeback_offer');
    await send(connB, 'takeback_accept');
    const accepted = connA.last('takeback_accepted')!;
    expect(accepted.data.rewoundPlies).toBe(1);
    expect(accepted.data.moveCount).toBe(2);
    expect(accepted.data.turn).toBe('white');
  });

  it('decline broadcasts, then re-offer inside the cooldown errors with retryAfterMs', async () => {
    const { clock, connA, connB, send, move } = await startedRoom();
    await move(connA, 'e2', 'e4');
    await move(connB, 'e7', 'e5');
    await send(connA, 'takeback_offer');
    await send(connB, 'takeback_decline');
    const declined = connA.last('takeback_declined')!;
    expect(declined.data.by).toBe('black');
    expect(declined.data.offeredBy).toBe('white');
    expect(declined.data.reason).toBe('declined');
    expect(declined.data.table.takebackOfferBy).toBeNull();

    clock.t += 1_000;
    await send(connA, 'takeback_offer', {}, 'tb-2');
    const error = connA.last('error')!;
    expect(error.data.code).toBe('takeback_cooldown');
    expect(error.data.refId).toBe('tb-2');
    expect(error.data.retryAfterMs).toBe(TAKEBACK_COOLDOWN_MS - 1_000);
    expect(connB.ofType('takeback_offered')).toHaveLength(1); // no new broadcast

    clock.t += TAKEBACK_COOLDOWN_MS;
    await send(connA, 'takeback_offer');
    expect(connB.ofType('takeback_offered')).toHaveLength(2);
  });

  it('unanswered request expires: lazy on next message, and via checkTakebackExpiry/alarm time', async () => {
    const { room, clock, connA, connB, send, move } = await startedRoom();
    await move(connA, 'e2', 'e4');
    await send(connA, 'takeback_offer');
    const offeredAt = clock.t;
    // The DO alarm is armed for the expiry moment (well before flag-fall).
    expect(room.nextAlarmAt()).toBe(offeredAt + TAKEBACK_OFFER_TTL_MS);

    clock.t += TAKEBACK_OFFER_TTL_MS;
    await send(connB, 'ping', { t: 1 }); // any message lazily expires it
    for (const conn of [connA, connB]) {
      const expired = conn.last('takeback_expired')!;
      expect(expired.data.by).toBe('white');
      expect(expired.data.offeredBy).toBe('white');
      expect(expired.data.table.takebackOfferBy).toBeNull();
    }
    // A late accept now finds nothing to accept.
    await send(connB, 'takeback_accept');
    expect(connB.last('error')!.data.code).toBe('no_takeback_offer');

    // Proactive path (DO alarm): offer again, expire via the room method.
    await send(connA, 'takeback_offer');
    expect(connB.ofType('takeback_offered')).toHaveLength(2);
    clock.t += TAKEBACK_OFFER_TTL_MS;
    expect(await room.checkTakebackExpiry(clock.t)).toBe(true);
    expect(connA.ofType('takeback_expired')).toHaveLength(2);
    expect(await room.checkTakebackExpiry(clock.t)).toBe(false);
  });

  it('a move cancels the pending request and move_applied says so', async () => {
    const { connA, connB, send, move } = await startedRoom();
    await move(connA, 'e2', 'e4');
    await send(connA, 'takeback_offer');
    await move(connB, 'e7', 'e5'); // Black plays on instead of answering
    const applied = connA.last('move_applied')!;
    expect(applied.data.takebackCancelled).toBe(true);
    expect(applied.data.takebackOfferBy).toBe('white');
    expect(applied.data.table.takebackOfferBy).toBeNull();
    await send(connB, 'takeback_accept');
    expect(connB.last('error')!.data.code).toBe('no_takeback_offer');
  });

  it('rejects after game over and from spectators; snapshot carries the pending request', async () => {
    const { room, connA, connB, send, move } = await startedRoom();
    await move(connA, 'e2', 'e4');
    await send(connA, 'takeback_offer');

    const spectator = new FakeConn();
    await room.connect(spectator, identity('u-spec', 'مشاهد'), 'spectator');
    const snapshot = spectator.last('snapshot')!;
    expect(snapshot.data.table.takebackOfferBy).toBe('white');
    expect(snapshot.data.game.takebackOfferBy).toBe('white');
    await send(spectator, 'takeback_accept');
    expect(spectator.last('error')!.data.code).toBe('not_seated');

    await send(connB, 'resign');
    expect(connA.last('game_over')).toBeTruthy();
    await send(connA, 'takeback_offer');
    expect(connA.last('error')!.data.code).toBe('game_over_already');
    await send(connB, 'takeback_accept');
    expect(connB.last('error')!.data.code).toBe('game_over_already');
  });

  it('pending request and counts survive room serialize/restore (DO hibernation)', async () => {
    const { room, clock, connA, connB, send, move } = await startedRoom();
    await move(connA, 'e2', 'e4');
    await move(connB, 'e7', 'e5');
    await send(connA, 'takeback_offer');

    const stored = JSON.parse(JSON.stringify(room.serialize())) as ReturnType<TableRoom['serialize']>;
    const restored = TableRoom.restore(stored, { store: null, now: () => clock.t });
    const connA2 = new FakeConn();
    const connB2 = new FakeConn();
    await restored.connect(connA2, identity('u-a', 'أحمد'), 'white');
    await restored.connect(connB2, identity('u-b', 'Sara'), 'black');
    expect(connB2.last('snapshot')!.data.game.takebackOfferBy).toBe('white');
    expect(connB2.last('snapshot')!.data.game.takebackRequests.white).toBe(1);

    await restored.handleMessage(connB2, JSON.stringify({ type: 'takeback_accept', data: {} }));
    const accepted = connA2.last('takeback_accepted')!;
    expect(accepted.data.rewoundPlies).toBe(2);
    expect(accepted.data.moveCount).toBe(0);
    expect(accepted.data.turn).toBe('white');
  });
});
