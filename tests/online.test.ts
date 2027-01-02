/**
 * Phase 2 online backend tests: Worker HTTP API + TableRoom protocol,
 * simulated in Node with fake connections (no Cloudflare, no network —
 * Google JWKS is stubbed with a locally generated RSA key).
 */
import { describe, expect, it } from 'vitest';
// @ts-ignore - node:module types unavailable (@types/node not a dependency)
import { createRequire } from 'node:module';
import { createWorker } from '../src/worker/index';
import { apiBaseForHost } from '../src/client/online';
import { MemoryStore } from '../src/worker/store';
import { TableRoom, type RoomConnection, type RoomIdentity } from '../src/worker/table-core';
import type { WorkerEnv } from '../src/worker/cf-types';

/* ------------------------------------------------------------------ */
/* Test harness                                                        */
/* ------------------------------------------------------------------ */

type Json = Record<string, any>;

class FakeConn implements RoomConnection {
  sent: Json[] = [];
  raw: string[] = [];
  closeCode: number | null = null;
  closeReason = '';
  send(data: string): void {
    this.raw.push(data);
    this.sent.push(JSON.parse(data) as Json);
  }
  close(code?: number, reason?: string): void {
    this.closeCode = code ?? 1000;
    this.closeReason = reason ?? '';
  }
  ofType(type: string): Json[] {
    return this.sent.filter((m) => m.type === type);
  }
  last(type: string): Json | undefined {
    return this.ofType(type).at(-1);
  }
  clear(): void {
    this.sent = [];
    this.raw = [];
  }
}

function makeWorld(googleFetch?: typeof fetch) {
  const store = new MemoryStore();
  const clock = { t: 1_700_000_000_000 };
  const worker = createWorker({ store, now: () => clock.t, googleFetch });

  async function api(
    method: string,
    path: string,
    opts: {
      token?: string; body?: unknown; headers?: Record<string, string>;
      env?: WorkerEnv; cfCountry?: string;
    } = {},
  ): Promise<{ status: number; json: Json; headers: Headers }> {
    const request = new Request(`https://keshat.example${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.headers ?? {}),
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    });
    // Country is automatic: only request.cf.country counts, body is ignored.
    if (opts.cfCountry !== undefined) {
      Object.defineProperty(request, 'cf', { value: { country: opts.cfCountry } });
    }
    const response = await worker.fetch(request, opts.env ?? {});
    const text = await response.text();
    return {
      status: response.status,
      json: (() => { try { return text ? (JSON.parse(text) as Json) : {}; } catch { return { raw: text }; } })(),
      headers: response.headers,
    };
  }

  // Second arg is the connection country (request.cf), never a body field.
  async function guest(name?: string, cfCountry?: string): Promise<{ token: string; user: Json }> {
    const { status, json } = await api('POST', '/api/guest', { body: { name }, cfCountry });
    expect(status).toBe(201);
    return json as { token: string; user: Json };
  }

  async function roomFor(code: string): Promise<TableRoom> {
    const meta = await store.getRoomMeta(code);
    expect(meta).not.toBeNull();
    return new TableRoom({ meta: meta!, store, now: () => clock.t });
  }

  return { store, clock, worker, api, guest, roomFor };
}

type World = ReturnType<typeof makeWorld>;

function identity(user: Json, rating = 1500): RoomIdentity {
  return {
    id: user.id,
    name: user.name,
    country: user.country,
    rating,
    isGuest: user.isGuest,
    authenticated: true,
  };
}

async function send(room: TableRoom, conn: FakeConn, type: string, data: Json = {}, id?: string) {
  await room.handleMessage(conn, JSON.stringify({ type, ...(id ? { id } : {}), data }));
}

async function move(room: TableRoom, conn: FakeConn, from: string, to: string, id: string) {
  await send(room, conn, 'move', { from, to }, id);
}

/** Create a table via API, boot its room, seat both players, ready up. */
async function startedGame(
  world: World,
  opts: { initialMs?: number; incrementMs?: number; rated?: boolean } = {},
) {
  const a = await world.guest('أحمد', 'SA');
  const b = await world.guest('Sara', 'EG');
  const created = await world.api('POST', '/api/tables', {
    token: a.token,
    body: {
      initialMs: opts.initialMs ?? 600_000,
      incrementMs: opts.incrementMs ?? 5_000,
      rated: opts.rated ?? true,
      visibility: 'public',
      seat: 'white',
    },
  });
  expect(created.status).toBe(201);
  const code = created.json.code as string;
  const room = await world.roomFor(code);
  const connA = new FakeConn();
  const connB = new FakeConn();
  await room.connect(connA, identity(a.user), 'white');
  await room.connect(connB, identity(b.user), 'black');
  await send(room, connA, 'ready');
  await send(room, connB, 'ready');
  expect(connA.last('game_started')).toBeTruthy();
  return { a, b, code, room, connA, connB };
}

/* ------------------------------------------------------------------ */
/* HTTP API: guests, profile, tables, lobby, quickmatch                */
/* ------------------------------------------------------------------ */

describe('guest auth + profile', () => {
  it('creates a guest, serves /me, rejects bad tokens, patches profile', async () => {
    const world = makeWorld();
    const { token, user } = await world.guest('أبو فهد', 'sa');
    expect(token).toMatch(/^ksh_/);
    expect(user).toMatchObject({ name: 'أبو فهد', country: 'SA', isGuest: true });
    expect(user.ratings).toEqual({ bullet: 1500, blitz: 1500, rapid: 1500, classical: 1500, overall: 1500 });

    const me = await world.api('GET', '/api/me', { token });
    expect(me.status).toBe(200);
    expect(me.json.user.id).toBe(user.id);

    expect((await world.api('GET', '/api/me', { token: 'ksh_nope' })).status).toBe(401);
    expect((await world.api('GET', '/api/me')).status).toBe(401);

    // PATCH applies the name; the flag follows cf, body country is ignored.
    const patched = await world.api('PATCH', '/api/me', {
      token,
      body: { name: '  أبو\u0007 فهد الشطرنجي الطويل جداً جداً جداً جداً  ', country: 'KW' },
      cfCountry: 'EG',
    });
    expect(patched.status).toBe(200);
    expect(patched.json.user.country).toBe('EG');
    expect(patched.json.user.name).not.toContain('\u0007');
    expect([...patched.json.user.name].length).toBeLessThanOrEqual(40);

    // No cf: stored flag is kept; a body country cannot clear or set it,
    // and an invalid body country is ignored rather than an error.
    const kept = await world.api('PATCH', '/api/me', { token, body: { country: '' } });
    expect(kept.json.user.country).toBe('EG');
    const ignored = await world.api('PATCH', '/api/me', { token, body: { country: 'SAU' } });
    expect(ignored.status).toBe(200);
    expect(ignored.json.user.country).toBe('EG');
    expect(
      (await world.api('PATCH', '/api/me', { token, body: { name: '   ' } })).status,
    ).toBe(400);
    // Default guest name is Arabic.
    const anon = await world.guest();
    expect(anon.user.name).toContain('ضيف');
  });
});

describe('tables + lobby', () => {
  it('validates time controls, lists public tables only, 404s unknown codes', async () => {
    const world = makeWorld();
    const host = await world.guest('Host', 'SA');

    expect(
      (await world.api('POST', '/api/tables', {
        token: host.token,
        body: { initialMs: 30_000, incrementMs: 0, rated: true, visibility: 'public', seat: 'white' },
      })).status,
    ).toBe(400);
    expect(
      (await world.api('POST', '/api/tables', {
        token: host.token,
        body: { initialMs: 600_000, incrementMs: 61_000, rated: true, visibility: 'public', seat: 'white' },
      })).status,
    ).toBe(400);
    expect(
      (await world.api('POST', '/api/tables', {
        token: host.token,
        body: { initialMs: null, incrementMs: 0, rated: true, visibility: 'public', seat: 'white' },
      })).json.error,
    ).toBe('rated_requires_timed');

    const untimed = await world.api('POST', '/api/tables', {
      token: host.token,
      body: { initialMs: null, incrementMs: 0, rated: false, visibility: 'private', seat: 'black' },
    });
    expect(untimed.status).toBe(201);
    expect(untimed.json.table.timeControl).toEqual({
      initialMs: null, incrementMs: 0, category: 'casual',
    });
    expect(untimed.json.table.seat).toBe('black');
    expect(untimed.json.code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);

    const pub = await world.api('POST', '/api/tables', {
      token: host.token,
      body: { initialMs: 300_000, incrementMs: 3_000, rated: true, visibility: 'public', seat: 'white' },
    });
    expect(pub.status).toBe(201);

    const lobby = await world.api('GET', '/api/tables');
    expect(lobby.json.tables).toHaveLength(1);
    expect(lobby.json.tables[0]).toMatchObject({
      code: pub.json.code,
      state: 'waiting',
      rated: true,
      visibility: 'public',
      seats: { white: true, black: false },
      spectators: 0,
    });
    expect(lobby.json.tables[0].host).toMatchObject({ name: 'Host', country: 'SA', rating: 1500 });
    expect(lobby.json.tables[0].timeControl.category).toBe('blitz');

    const detail = await world.api('GET', `/api/tables/${pub.json.code.toLowerCase()}`);
    expect(detail.status).toBe(200);
    expect((await world.api('GET', '/api/tables/ZZZZZZ')).status).toBe(404);
    expect((await world.api('POST', '/api/tables', { body: {} })).status).toBe(401);
  });

  it('CORS is same-origin only', async () => {
    const world = makeWorld();
    const same = await world.api('OPTIONS', '/api/tables', {
      headers: { Origin: 'https://keshat.example' },
    });
    expect(same.status).toBe(204);
    expect(same.headers.get('access-control-allow-origin')).toBe('https://keshat.example');

    const evil = await world.api('OPTIONS', '/api/tables', {
      headers: { Origin: 'https://evil.example' },
    });
    expect(evil.status).toBe(403);
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();

    const get = await world.api('GET', '/api/tables', {
      headers: { Origin: 'https://evil.example' },
    });
    expect(get.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('quickmatch', () => {
  it('pairs the second caller, third gets a fresh table, TC must match', async () => {
    const world = makeWorld();
    const a = await world.guest('A');
    const b = await world.guest('B');
    const c = await world.guest('C');
    const body = { initialMs: 300_000, incrementMs: 0, rated: true };

    const first = await world.api('POST', '/api/quickmatch', { token: a.token, body });
    expect(first.json.matched).toBe(false);

    const second = await world.api('POST', '/api/quickmatch', { token: b.token, body });
    expect(second.json.matched).toBe(true);
    expect(second.json.code).toBe(first.json.code);
    expect(second.json.seat).not.toBe(first.json.seat);

    const third = await world.api('POST', '/api/quickmatch', { token: c.token, body });
    expect(third.json.matched).toBe(false);
    expect(third.json.code).not.toBe(first.json.code);

    const otherTc = await world.api('POST', '/api/quickmatch', {
      token: c.token,
      body: { initialMs: 600_000, incrementMs: 0, rated: true },
    });
    expect(otherTc.json.matched).toBe(false);

    // The matched room auto-readies both seats: game starts on 2nd connect.
    const room = await world.roomFor(first.json.code);
    const connA = new FakeConn();
    const connB = new FakeConn();
    const seatA = first.json.seat as 'white' | 'black';
    const seatB = second.json.seat as 'white' | 'black';
    await room.connect(connA, identity(a.user), seatA);
    expect(connA.last('game_started')).toBeUndefined();
    await room.connect(connB, identity(b.user), seatB);
    expect(connA.last('game_started')).toBeTruthy();
    expect(connB.last('game_started')).toBeTruthy();
  });
});

/* ------------------------------------------------------------------ */
/* Full two-client game                                                */
/* ------------------------------------------------------------------ */

describe('table lifecycle: full game, chat, draw, resign, ratings, rematch', () => {
  it('plays a complete rated game between two simulated clients', async () => {
    const world = makeWorld();
    const a = await world.guest('أحمد', 'SA');
    const b = await world.guest('Sara', 'EG');
    const created = await world.api('POST', '/api/tables', {
      token: a.token,
      body: { initialMs: 600_000, incrementMs: 5_000, rated: true, visibility: 'public', seat: 'white' },
    });
    const code = created.json.code as string;
    const room = await world.roomFor(code);
    const connA = new FakeConn();
    const connB = new FakeConn();

    await room.connect(connA, identity(a.user), 'white');
    const snapA = connA.last('snapshot')!;
    expect(snapA.data.game).toBeNull();
    expect(snapA.data.you.seat).toBe('white');
    expect(snapA.data.table.seats.white).toMatchObject({ name: 'أحمد', connected: true });
    expect(snapA.data.table.seats.black).toBeNull();

    await room.connect(connB, identity(b.user), 'black');
    expect(connB.last('snapshot')!.data.you.seat).toBe('black');
    expect(connA.last('presence')!.data.seat).toBe('black');

    await send(room, connA, 'ready');
    expect(connA.last('game_started')).toBeUndefined();
    await send(room, connB, 'ready');
    const started = connA.last('game_started')!;
    expect(started.data.game.players.white.displayName).toBe('أحمد');
    expect(started.data.game.players.black.displayName).toBe('Sara');
    expect(started.data.table.state).toBe('playing');

    // Out-of-turn and illegal moves are rejected, state unchanged.
    await move(room, connB, 'e7', 'e5', 'b-early');
    expect(connB.last('error')!.data).toMatchObject({ code: 'not_your_turn', refId: 'b-early' });
    await move(room, connA, 'e2', 'e5', 'a-illegal');
    expect(connA.last('error')!.data.code).toBe('illegal_move');

    await move(room, connA, 'e2', 'e4', 'a1');
    const applied = connB.last('move_applied')!;
    expect(applied.data.move.san).toBe('e4');
    expect(applied.data.clientMoveId).toBe('a1');
    expect(applied.data.clocks.whiteMs).toBeGreaterThan(600_000); // increment credited

    // Idempotent retry: same client id replays the original frame, no 2nd move.
    const bCount = connB.ofType('move_applied').length;
    await move(room, connA, 'e2', 'e4', 'a1');
    expect(connA.last('move_applied')!.seq).toBe(applied.seq);
    expect(connB.ofType('move_applied')).toHaveLength(bCount);

    await move(room, connB, 'e7', 'e5', 'b1');
    await send(room, connA, 'chat', { text: 'أهلاً وسهلاً!' });
    expect(connB.last('chat')!.data).toMatchObject({
      text: 'أهلاً وسهلاً!',
      seat: 'white',
      from: { id: a.user.id, name: 'أحمد', country: 'SA' },
    });

    // Draw offer + decline.
    await send(room, connB, 'draw_offer');
    expect(connA.last('draw_offered')!.data.by).toBe('black');
    await send(room, connA, 'draw_decline');
    expect(connB.last('draw_declined')!.data.by).toBe('white');

    await move(room, connA, 'g1', 'f3', 'a2');
    await move(room, connB, 'b8', 'c6', 'b2');
    await send(room, connA, 'resign');

    const over = connB.last('game_over')!;
    expect(over.data.result).toBe('0-1');
    expect(over.data.reason).toBe('resignation');
    expect(over.data.pgn).toContain('e4');
    expect(over.data.ratings.white.before).toBe(1500);
    expect(over.data.ratings.white.after).toBeLessThan(1500);
    expect(over.data.ratings.black.after).toBeGreaterThan(1500);
    expect(over.data.table.state).toBe('finished');

    // Persisted: ratings moved in the store, game row written once.
    const ratingsA = await world.store.getRatings(a.user.id);
    const ratingsB = await world.store.getRatings(b.user.id);
    expect(ratingsA.rapid.rating).toBeLessThan(1500);
    expect(ratingsB.rapid.rating).toBeGreaterThan(1500);
    expect(world.store.games.size).toBe(1);
    const [gameRow] = [...world.store.games.values()];
    expect(gameRow).toMatchObject({ result: '0-1', rated: true, plyCount: 4, tableCode: code });

    // Rematch: both agree, colours swap, seq keeps increasing.
    await send(room, connA, 'rematch');
    expect(connB.last('rematch_offered')!.data.by).toBe('white');
    await send(room, connB, 'rematch');
    const restarted = connA.last('game_started')!;
    expect(restarted.seq).toBeGreaterThan(over.seq);
    expect(restarted.data.table.seats.white.id).toBe(b.user.id);
    expect(restarted.data.table.seats.black.id).toBe(a.user.id);
    expect(restarted.data.game.players.white.id).toBe(b.user.id);
    expect(restarted.data.game.moves).toHaveLength(0);

    // Sara is White now and moves first.
    await move(room, connB, 'd2', 'd4', 'b-rematch-1');
    expect(connA.last('move_applied')!.data.move.san).toBe('d4');
    await move(room, connA, 'd7', 'd5', 'a-rematch-1');
    expect(connB.last('move_applied')!.data.move.san).toBe('d5');

    const transcript = [
      ...connA.sent.map((m) => `A <- ${m.type}${m.seq ? ` #${m.seq}` : ''}`),
      ...connB.sent.map((m) => `B <- ${m.type}${m.seq ? ` #${m.seq}` : ''}`),
    ];
    console.log(`\n--- two-client transcript (table ${code}) ---\n${transcript.join('\n')}\n`);
  });

  it('draw accept ends the game as a rated draw', async () => {
    const world = makeWorld();
    const { room, connA, connB } = await startedGame(world);
    await move(room, connA, 'e2', 'e4', 'a1');
    await move(room, connB, 'e7', 'e5', 'b1');
    await send(room, connA, 'draw_offer');
    await send(room, connB, 'draw_accept');
    const over = connA.last('game_over')!;
    expect(over.data.result).toBe('1/2-1/2');
    expect(over.data.reason).toBe('draw_agreed');
    expect(over.data.ratings).not.toBeNull();
  });

  it('instant resign (ply<2) records the result but does not move ratings', async () => {
    const world = makeWorld();
    const { a, room, connA } = await startedGame(world);
    await send(room, connA, 'resign');
    const over = connA.last('game_over')!;
    expect(over.data.result).toBe('0-1');
    expect(over.data.ratings).toBeNull();
    expect(over.data.rated).toBe(false);
    expect((await world.store.getRatings(a.user.id)).rapid.rating).toBe(1500);
    const [row] = [...world.store.games.values()];
    expect(row!.rated).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* Reconnect, clocks, abandon                                          */
/* ------------------------------------------------------------------ */

describe('reconnect + resync', () => {
  it('replays missed events with lastSeenSeq, snapshots without it', async () => {
    const world = makeWorld();
    const { b, room, connA, connB } = await startedGame(world);
    await move(room, connA, 'e2', 'e4', 'a1');
    await move(room, connB, 'e7', 'e5', 'b1');
    const lastSeenSeq = Math.max(...connB.sent.map((m) => m.seq ?? 0));

    await room.disconnect(connB);
    expect(connA.last('presence')!.data).toMatchObject({ seat: 'black', connected: false });
    await move(room, connA, 'g1', 'f3', 'a2');
    await send(room, connA, 'chat', { text: 'وينك؟' });

    const connB2 = new FakeConn();
    await room.connect(connB2, identity(b.user), 'black', { lastSeenSeq });
    expect(connB2.ofType('snapshot')).toHaveLength(0);
    expect(connB2.ofType('move_applied')).toHaveLength(1);
    expect(connB2.ofType('chat')).toHaveLength(1);
    expect(connB2.last('clock_sync')).toBeTruthy();
    expect(connA.last('presence')!.data).toMatchObject({ seat: 'black', connected: true });

    // Without lastSeenSeq: full snapshot with position + chat history.
    await room.disconnect(connB2);
    const connB3 = new FakeConn();
    await room.connect(connB3, identity(b.user), 'black');
    const snap = connB3.last('snapshot')!;
    expect(snap.data.game.moves).toHaveLength(3);
    expect(snap.data.chat.at(-1).text).toBe('وينك؟');
    expect(snap.data.you.seat).toBe('black');
  });

  it('same identity second connection replaces the first (close 4000)', async () => {
    const world = makeWorld();
    const { a, room, connA } = await startedGame(world);
    const connA2 = new FakeConn();
    await room.connect(connA2, identity(a.user), 'white');
    expect(connA.closeCode).toBe(4000);
    expect(connA2.last('snapshot')!.data.you.seat).toBe('white');
  });
});

describe('clocks + abandon', () => {
  it('flag-fall adjudicated by checkTimeout with injected time', async () => {
    const world = makeWorld();
    const { room, connA, connB } = await startedGame(world, { initialMs: 60_000, incrementMs: 0 });
    await move(room, connA, 'e2', 'e4', 'a1');
    await move(room, connB, 'e7', 'e5', 'b1');
    expect(await room.checkTimeout(world.clock.t + 30_000)).toBe(false);
    world.clock.t += 61_000;
    expect(await room.checkTimeout(world.clock.t)).toBe(true);
    const over = connB.last('game_over')!;
    expect(over.data.result).toBe('0-1');
    expect(over.data.reason).toBe('timeout');
    expect(over.data.ratings.white.after).toBeLessThan(1500);
  });

  it('claim_abandon needs 60s away, then wins with reason abandoned', async () => {
    const world = makeWorld();
    const { room, connA, connB } = await startedGame(world);
    await move(room, connA, 'e2', 'e4', 'a1');
    await move(room, connB, 'e7', 'e5', 'b1');
    await room.disconnect(connB);
    world.clock.t += 30_000;
    await send(room, connA, 'claim_abandon');
    expect(connA.last('error')!.data.code).toBe('abandon_not_available');
    world.clock.t += 31_000;
    await send(room, connA, 'claim_abandon');
    const over = connA.last('game_over')!;
    expect(over.data.result).toBe('1-0');
    expect(over.data.reason).toBe('abandoned');
    expect(over.data.ratings.white.after).toBeGreaterThan(1500);
  });
});

/* ------------------------------------------------------------------ */
/* Chat + voice + frame abuse                                          */
/* ------------------------------------------------------------------ */

describe('chat + voice + abuse limits', () => {
  it('chat: length cap, profanity mask, 5/10s rate limit, anon cannot chat', async () => {
    const world = makeWorld();
    const { room, connA, connB } = await startedGame(world);

    await send(room, connA, 'chat', { text: 'x'.repeat(501) });
    expect(connA.last('error')!.data.code).toBe('chat_too_long');

    await send(room, connA, 'chat', { text: 'what the fuck was that' });
    expect(connB.last('chat')!.data.text).toBe('what the **** was that');

    for (let i = 0; i < 4; i += 1) await send(room, connA, 'chat', { text: `msg ${i}` });
    await send(room, connA, 'chat', { text: 'one too many' });
    expect(connA.last('error')!.data.code).toBe('rate_limited');

    const anon = new FakeConn();
    await room.connect(
      anon,
      { id: 'anon:test', name: 'مشاهد', country: null, rating: 1500, isGuest: true, authenticated: false },
      'spectator',
    );
    await send(room, anon, 'chat', { text: 'hello' });
    expect(anon.last('error')!.data.code).toBe('unauthorized');
    // Anon also cannot take a seat via join_table.
    await send(room, anon, 'join_table', { seat: 'white' });
    expect(anon.last('error')!.data.code).toBe('unauthorized');
  });

  it('voice_signal relays only to the other seated player', async () => {
    const world = makeWorld();
    const { room, connA, connB } = await startedGame(world);
    const spectatorUser = await world.guest('Watcher');
    const spectator = new FakeConn();
    await room.connect(spectator, identity(spectatorUser.user), 'spectator');
    spectator.clear();
    connB.clear();

    await send(room, connA, 'voice_signal', { kind: 'offer', payload: { sdp: 'v=0...' } });
    expect(connB.last('voice_signal')!.data).toMatchObject({
      from: 'white', kind: 'offer', payload: { sdp: 'v=0...' },
    });
    expect(spectator.ofType('voice_signal')).toHaveLength(0);

    await send(room, spectator, 'voice_signal', { kind: 'offer', payload: {} });
    expect(spectator.last('error')!.data.code).toBe('not_seated');

    await send(room, connA, 'voice_signal', { kind: 'ice', payload: 'x'.repeat(9_000) });
    expect(connA.last('error')!.data.code).toBe('payload_too_large');
  });

  it('bad frames: 3 strikes closes 4002; unknown type errors but stays open', async () => {
    const world = makeWorld();
    const { room, connA } = await startedGame(world);
    await send(room, connA, 'nonsense_type');
    expect(connA.last('error')!.data.code).toBe('unknown_type');
    expect(connA.closeCode).toBeNull();

    await room.handleMessage(connA, 'not json');
    await room.handleMessage(connA, '{"type":123}');
    expect(connA.closeCode).toBeNull();
    await room.handleMessage(connA, 'x'.repeat(17_000));
    expect(connA.closeCode).toBe(4002);
  });
});

/* ------------------------------------------------------------------ */
/* Room serialization (DO hibernation)                                 */
/* ------------------------------------------------------------------ */

describe('room serialize/restore', () => {
  it('restores position, seq and seats after a simulated DO eviction', async () => {
    const world = makeWorld();
    const { b, room, connA, connB } = await startedGame(world);
    await move(room, connA, 'e2', 'e4', 'a1');
    await move(room, connB, 'e7', 'e5', 'b1');
    const seqBefore = room.currentSeq;

    const restored = TableRoom.restore(room.serialize(), {
      store: world.store,
      now: () => world.clock.t,
    });
    expect(restored.currentSeq).toBe(seqBefore);
    const connB2 = new FakeConn();
    await restored.connect(connB2, identity(b.user), 'black');
    const snap = connB2.last('snapshot')!;
    expect(snap.data.game.moves).toHaveLength(2);
    expect(snap.data.table.state).toBe('playing');
    expect(snap.data.you.seat).toBe('black');
  });
});

/* ------------------------------------------------------------------ */
/* WebSocket forwarding through the Worker                             */
/* ------------------------------------------------------------------ */

describe('worker websocket forwarding', () => {
  it('verifies token/seat/visibility before forwarding to the DO', async () => {
    const world = makeWorld();
    const host = await world.guest('Host');
    const pub = await world.api('POST', '/api/tables', {
      token: host.token,
      body: { initialMs: 300_000, incrementMs: 0, rated: true, visibility: 'public', seat: 'white' },
    });
    const priv = await world.api('POST', '/api/tables', {
      token: host.token,
      body: { initialMs: 300_000, incrementMs: 0, rated: true, visibility: 'private', seat: 'white' },
    });

    const forwarded: Request[] = [];
    const env: WorkerEnv = {
      TABLE_DO: {
        idFromName: (name: string) => name,
        get: () => ({
          fetch: async (request: Request) => {
            forwarded.push(request);
            return new Response('upgraded', { status: 200 });
          },
        }),
      },
    };
    const ws = (path: string) =>
      world.api('GET', path, { headers: { Upgrade: 'websocket' }, env });

    const ticketRes = await world.api('POST', `/api/tables/${pub.json.code}/ws-ticket`, {
      token: host.token,
      body: { seat: 'white' },
      env,
    });
    expect(ticketRes.status).toBe(201);
    const seated = await ws(`/api/tables/${pub.json.code}/ws?ticket=${ticketRes.json.ticket}&seat=white&v=1`);
    expect(seated.status).toBe(200);
    const headers = forwarded.at(-1)!.headers;
    expect(headers.get('X-Keshat-User-Id')).toBe(host.user.id);
    expect(headers.get('X-Keshat-Seat')).toBe('white');
    expect(headers.get('X-Keshat-Authenticated')).toBe('1');
    expect(headers.get('Authorization')).toBeNull();
    expect(JSON.parse(decodeURIComponent(headers.get('X-Keshat-Table-Meta')!)).code).toBe(pub.json.code);

    expect((await ws(`/api/tables/${pub.json.code}/ws?seat=white&v=1`)).status).toBe(401);
    expect((await ws(`/api/tables/${pub.json.code}/ws?token=${host.token}&seat=white&v=1`)).status).toBe(400);
    expect((await ws(`/api/tables/${pub.json.code}/ws?ticket=bad&seat=spectator&v=1`)).status).toBe(401);
    expect((await ws(`/api/tables/${priv.json.code}/ws?seat=spectator&v=1`)).status).toBe(403);
    expect((await ws(`/api/tables/${pub.json.code}/ws?seat=spectator&v=2`)).status).toBe(400);
    const anonSpec = await ws(`/api/tables/${pub.json.code}/ws?seat=spectator&v=1`);
    expect(anonSpec.status).toBe(200);
    expect(forwarded.at(-1)!.headers.get('X-Keshat-Authenticated')).toBe('0');

    // No DO binding: honest 501, never a fake upgrade.
    const noDo = await world.api('GET', `/api/tables/${pub.json.code}/ws?seat=spectator&v=1`, {
      headers: { Upgrade: 'websocket' },
      env: {},
    });
    expect(noDo.status).toBe(501);
    expect(noDo.json.error).toBe('table_do_not_configured');
  });
});

/* ------------------------------------------------------------------ */
/* Google auth                                                         */
/* ------------------------------------------------------------------ */

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function makeGoogleCredential(clock: { t: number }, sub: string) {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const jwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey & { kid: string };
  jwk.kid = 'test-kid';
  jwk.alg = 'RS256';
  jwk.use = 'sig';
  const header = base64Url(new TextEncoder().encode(JSON.stringify({ alg: 'RS256', kid: 'test-kid', typ: 'JWT' })));
  const nowSec = Math.floor(clock.t / 1000);
  const payload = base64Url(
    new TextEncoder().encode(
      JSON.stringify({
        iss: 'https://accounts.google.com',
        aud: 'test-client-id',
        exp: nowSec + 3600,
        iat: nowSec,
        sub,
        email: 'ahmad@example.com',
        name: 'أحمد جوجل',
        picture: 'https://example.com/p.png',
      }),
    ),
  );
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    pair.privateKey,
    new TextEncoder().encode(`${header}.${payload}`) as BufferSource,
  );
  return {
    credential: `${header}.${payload}.${base64Url(new Uint8Array(signature))}`,
    jwksFetch: (async () =>
      new Response(JSON.stringify({ keys: [jwk] }), {
        headers: { 'content-type': 'application/json', 'cache-control': 'max-age=3600' },
      })) as typeof fetch,
  };
}

describe('google auth', () => {
  it('501 when GOOGLE_CLIENT_ID is unset', async () => {
    const world = makeWorld();
    const res = await world.api('POST', '/api/auth/google', { body: { credential: 'x.y.z' } });
    expect(res.status).toBe(501);
    expect(res.json.error).toBe('google_not_configured');
  });

  it('verifies RS256 against JWKS and claims the guest row in place', async () => {
    const clock = { t: 1_700_000_000_000 };
    const { credential, jwksFetch } = await makeGoogleCredential(clock, 'google-sub-1');
    const world = makeWorld(jwksFetch);
    world.clock.t = clock.t;
    const env: WorkerEnv = { GOOGLE_CLIENT_ID: 'test-client-id' };

    const guest = await world.guest('ضيف قديم', 'SA');
    // Give the guest a rating history that must survive the claim.
    world.store.ratings.get(guest.user.id)!.blitz.rating = 1700;

    const bad = await world.api('POST', '/api/auth/google', {
      body: { credential: 'aaa.bbb.ccc' },
      env,
    });
    expect(bad.status).toBe(401);

    const res = await world.api('POST', '/api/auth/google', {
      token: guest.token,
      body: { credential },
      env,
    });
    expect(res.status).toBe(200);
    expect(res.json.claimed).toBe(true);
    expect(res.json.user.id).toBe(guest.user.id);
    expect(res.json.user.isGuest).toBe(false);
    expect(res.json.user.name).toBe('أحمد جوجل');
    expect(res.json.user.country).toBe('SA');
    expect(res.json.user.ratings.blitz).toBe(1700);
    expect(res.json.token).toMatch(/^ksh_/);

    // Signing in again from a different guest returns the existing account
    // (documented merge limitation: the second guest row is left untouched).
    const otherGuest = await world.guest('ضيف ثاني');
    const again = await world.api('POST', '/api/auth/google', {
      token: otherGuest.token,
      body: { credential },
      env,
    });
    expect(again.status).toBe(200);
    expect(again.json.claimed).toBe(false);
    expect(again.json.user.id).toBe(guest.user.id);
    expect((await world.store.getUserById(otherGuest.user.id))!.isGuest).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* D1Store against real SQLite (node:sqlite) + db/schema.sql           */
/* ------------------------------------------------------------------ */

describe('D1Store SQL', () => {
  it('runs the full store contract against the real schema', async () => {
    // createRequire bypasses Vite's transform (it predates node:sqlite).
    const require = createRequire(import.meta.url);
    const { DatabaseSync } = require('node:sqlite');
    const fs = require('node:fs');
    const cwd = (globalThis as any).process.cwd() as string;
    const schema = fs.readFileSync(`${cwd}/db/schema.sql`, 'utf8') as string;

    const db = new DatabaseSync(':memory:');
    db.exec(schema);
    const adapter = {
      prepare(sql: string) {
        const stmt = {
          values: [] as unknown[],
          bind(...values: unknown[]) {
            stmt.values = values;
            return stmt;
          },
          async first() {
            return db.prepare(sql).get(...(stmt.values as any[])) ?? null;
          },
          async all() {
            return { results: db.prepare(sql).all(...(stmt.values as any[])) };
          },
          async run() {
            const result = db.prepare(sql).run(...(stmt.values as any[]));
            return { success: true, meta: { changes: Number(result.changes) } };
          },
        };
        return stmt;
      },
      async batch(statements: Array<{ run(): Promise<unknown> }>) {
        db.exec('BEGIN');
        try {
          const out = [];
          for (const statement of statements) out.push(await statement.run());
          db.exec('COMMIT');
          return out;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
    };

    const { D1Store } = await import('../src/worker/store');
    const store = new D1Store(adapter as never);
    const now = 1_700_000_000_000;
    const mkUser = (id: string, name: string) => ({
      id, name, country: 'SA', isGuest: true, email: null,
      googleSub: null, avatarUrl: null, createdAt: now,
    });
    await store.createUser(mkUser('u1', 'أحمد'));
    await store.createUser(mkUser('u2', 'Sara'));
    await store.createSession('u1', 'guest', 'hash1', null);
    expect((await store.getUserByTokenHash('hash1', now))!.id).toBe('u1');
    expect(await store.getUserByTokenHash('nope', now)).toBeNull();
    expect((await store.getRatings('u1')).blitz.rating).toBe(1500);

    const meta = {
      code: 'ABC234', creatorId: 'u1', hostSeat: 'white' as const,
      visibility: 'public' as const, state: 'waiting' as const, rated: true,
      initialMs: 300_000, incrementMs: 0, category: 'blitz' as const,
      isQuick: true, whiteId: 'u1', blackId: null, spectators: 0,
      createdAt: now, closedAt: null,
    };
    expect(await store.createTable(meta)).toBe(true);
    expect(await store.createTable(meta)).toBe(false); // code collision
    const detail = await store.getTableDetail('ABC234');
    expect(detail!.host).toMatchObject({ id: 'u1', name: 'أحمد', rating: 1500 });
    expect((await store.listPublicTables(10))).toHaveLength(1);

    const match = await store.findQuickMatch({
      initialMs: 300_000, incrementMs: 0, rated: true, excludeUserId: 'u2',
    });
    expect(match!.code).toBe('ABC234');
    expect(await store.claimTableSeat('ABC234', 'u2', 'black')).toBe(true);
    expect(await store.claimTableSeat('ABC234', 'u2', 'black')).toBe(false);
    const roomMeta = await store.getRoomMeta('ABC234');
    expect(roomMeta!.white!.id).toBe('u1');
    expect(roomMeta!.black!.id).toBe('u2');

    await store.updateTableMeta('ABC234', { state: 'playing', spectators: 3 });
    expect((await store.getTable('ABC234'))!.spectators).toBe(3);

    const game = {
      id: 'g1', tableCode: 'ABC234', whiteId: 'u1', blackId: 'u2',
      category: 'blitz' as const, initialMs: 300_000, incrementMs: 0,
      rated: true, result: '1-0' as const, reason: 'resignation',
      pgn: '1. e4 e5 1-0', finalFen: null, plyCount: 2,
      whiteRatingBefore: 1500, whiteRatingAfter: 1600,
      blackRatingBefore: 1500, blackRatingAfter: 1400,
      startedAt: now, endedAt: now + 1000,
    };
    const detail1600 = {
      rating: 1600, rd: 300, volatility: 0.06, games: 1, wins: 1, draws: 0, losses: 0,
    };
    const detail1400 = { ...detail1600, rating: 1400, wins: 0, losses: 1 };
    await store.applyGameResult(game, detail1600, detail1400);
    expect((await store.getRatings('u1')).blitz.rating).toBe(1600);
    expect((await store.getGame('g1'))!.pgn).toContain('e4');
    // Duplicate game id throws (batch rolls back) — ratings cannot double-apply.
    await expect(store.applyGameResult(game, detail1600, detail1400)).rejects.toThrow();

    const claimed = await store.claimGuest('u1', {
      googleSub: 'sub-1', email: 'a@example.com', name: 'أحمد جوجل', avatarUrl: null,
    });
    expect(claimed!.isGuest).toBe(false);
    expect((await store.getUserByGoogleSub('sub-1'))!.id).toBe('u1');
    expect((await store.getRatings('u1')).blitz.rating).toBe(1600);
  });
});


describe('public front door API base', () => {
  it('routes keshat.pages.dev to the Worker origin, same-origin elsewhere', () => {
    expect(apiBaseForHost('keshat.pages.dev')).toBe('https://keshat.a4lynx.workers.dev');
    expect(apiBaseForHost('keshat.a4lynx.workers.dev')).toBe('');
    expect(apiBaseForHost('localhost')).toBe('');
  });
});
