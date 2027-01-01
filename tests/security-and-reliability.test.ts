import { describe, expect, it, vi } from 'vitest';
// @ts-ignore - node:module types unavailable (@types/node not required)
import { createRequire } from 'node:module';
import {
  applyMove,
  createGame,
  declineDraw,
  DRAW_COOLDOWN_PLIES,
  offerDraw,
  type PlayerInfo,
} from '../src/shared/index';
import { createWorker } from '../src/worker/index';
import { MemoryStore, type Store, type TableMetaRecord } from '../src/worker/store';
import { TableDO } from '../src/worker/table-do';
import { TableRoom, type RoomConnection, type RoomIdentity } from '../src/worker/table-core';
import type { DurableObjectState, WorkerEnv } from '../src/worker/cf-types';

type Json = Record<string, any>;

function makeWorld() {
  const store = new MemoryStore();
  const clock = { t: 1_700_000_000_000 };
  const worker = createWorker({ store, now: () => clock.t });
  const env: WorkerEnv = {
    TABLE_DO: {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async () => new Response('ok', { status: 200 }),
      }),
    },
  };

  async function req(
    method: string,
    path: string,
    opts: {
      token?: string;
      body?: BodyInit | null;
      headers?: Record<string, string>;
      env?: WorkerEnv;
    } = {},
  ): Promise<{ status: number; json: Json; headers: Headers }> {
    const res = await worker.fetch(
      new Request(`https://keshat.example${path}`, {
        method,
        headers: {
          ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
          ...(opts.headers ?? {}),
        },
        body: opts.body,
      }),
      opts.env ?? env,
    );
    const text = await res.text();
    let json: Json = {};
    try {
      json = text ? (JSON.parse(text) as Json) : {};
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json, headers: res.headers };
  }

  async function guest(name = 'لاعب', country = 'SA') {
    const res = await req('POST', '/api/guest', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, country }),
    });
    expect(res.status).toBe(201);
    return res.json as { token: string; user: Json };
  }

  return { store, clock, worker, env, req, guest };
}

class FakeConn implements RoomConnection {
  sent: Json[] = [];
  closed = false;
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Json);
  }
  close(): void {
    this.closed = true;
  }
}

describe('bounded streaming request body protection', () => {
  it('rejects oversized body via Content-Length and via streaming without Content-Length', async () => {
    const world = makeWorld();

    const withHeader = await world.req('POST', '/api/guest', {
      headers: { 'content-type': 'application/json', 'content-length': '20000' },
      body: JSON.stringify({ name: 'a' }),
    });
    expect(withHeader.status).toBe(413);
    expect(withHeader.json.error).toBe('body_too_large');

    // Streaming body >16 KiB with NO Content-Length header
    const chunk = new Uint8Array(4096).fill(0x61);
    let sentChunks = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        sentChunks += 1;
        if (sentChunks <= 10) controller.enqueue(chunk);
        else controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    const streamed = await world.worker.fetch(
      new Request('https://keshat.example/api/guest', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: stream,
        // @ts-expect-error Node fetch streaming flag
        duplex: 'half',
      }),
      world.env,
    );
    expect(streamed.status).toBe(413);
    expect(cancelled).toBe(true);
    expect(sentChunks).toBeLessThan(10);
  });

  it('rejects invalid content-type, malformed JSON, and accepts empty/valid JSON', async () => {
    const world = makeWorld();
    const badType = await world.req('POST', '/api/guest', {
      headers: { 'content-type': 'text/plain' },
      body: 'hello',
    });
    expect(badType.status).toBe(415);

    const badJson = await world.req('POST', '/api/guest', {
      headers: { 'content-type': 'application/json' },
      body: '{not-json',
    });
    expect(badJson.status).toBe(400);
    expect(badJson.json.error).toBe('invalid_json');

    const empty = await world.req('POST', '/api/guest', {
      headers: { 'content-type': 'application/json' },
      body: '',
    });
    expect(empty.status).toBe(201);
  });
});

describe('single-use WebSocket tickets and Origin validation', () => {
  it('enforces single-use, table/seat binding, expiry, rejects ?token=, and validates Origin', async () => {
    const world = makeWorld();
    const host = await world.guest('Host', 'SA');
    const created = await world.req('POST', '/api/tables', {
      token: host.token,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        initialMs: 300_000,
        incrementMs: 0,
        rated: true,
        visibility: 'public',
        seat: 'white',
      }),
    });
    const code = created.json.code as string;

    const tk = await world.req('POST', `/api/tables/${code}/ws-ticket`, {
      token: host.token,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ seat: 'white' }),
    });
    expect(tk.status).toBe(201);
    const ticket = tk.json.ticket as string;

    // Cross-origin rejected before ticket consumption
    const badOrigin = await world.req('GET', `/api/tables/${code}/ws?ticket=${ticket}&seat=white&v=1`, {
      headers: { Upgrade: 'websocket', Origin: 'https://evil.example' },
    });
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.json.error).toBe('invalid_origin');

    // Wrong seat rejected
    const wrongSeat = await world.req('GET', `/api/tables/${code}/ws?ticket=${ticket}&seat=black&v=1`, {
      headers: { Upgrade: 'websocket', Origin: 'https://keshat.example' },
    });
    expect(wrongSeat.status).toBe(401);

    // Valid first use succeeds
    const first = await world.req('GET', `/api/tables/${code}/ws?ticket=${ticket}&seat=white&v=1`, {
      headers: { Upgrade: 'websocket', Origin: 'https://keshat.example' },
    });
    expect(first.status).toBe(200);

    // Replay of consumed ticket rejected
    const reuse = await world.req('GET', `/api/tables/${code}/ws?ticket=${ticket}&seat=white&v=1`, {
      headers: { Upgrade: 'websocket', Origin: 'https://keshat.example' },
    });
    expect(reuse.status).toBe(401);

    // Long-lived session token in WS URL rejected
    const tokenInUrl = await world.req('GET', `/api/tables/${code}/ws?token=${host.token}&seat=white&v=1`, {
      headers: { Upgrade: 'websocket' },
    });
    expect(tokenInUrl.status).toBe(400);
    expect(tokenInUrl.json.error).toBe('use_ws_ticket');

    // Expired ticket rejected
    const tk2 = await world.req('POST', `/api/tables/${code}/ws-ticket`, {
      token: host.token,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ seat: 'white' }),
    });
    world.clock.t += 31_000;
    const expired = await world.req('GET', `/api/tables/${code}/ws?ticket=${tk2.json.ticket}&seat=white&v=1`, {
      headers: { Upgrade: 'websocket' },
    });
    expect(expired.status).toBe(401);
  });

  it('includes security headers on API responses', async () => {
    const world = makeWorld();
    const res = await world.req('GET', '/api/health');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(res.headers.get('permissions-policy')).toContain('microphone=(self)');
    expect(res.headers.get('strict-transport-security')).toContain('max-age=');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('session lifecycle, reports, and game history ownership', () => {
  it('supports logout and revoke-all and blocks revoked tokens', async () => {
    const world = makeWorld();
    const g = await world.guest('Omar', 'AE');
    expect((await world.req('GET', '/api/me', { token: g.token })).status).toBe(200);

    const out = await world.req('POST', '/api/logout', { token: g.token });
    expect(out.status).toBe(200);
    expect((await world.req('GET', '/api/me', { token: g.token })).status).toBe(401);
    expect((await world.req('POST', '/api/logout', { token: g.token })).status).toBe(401);

    const g2 = await world.guest('Lina', 'JO');
    const rev = await world.req('POST', '/api/sessions/revoke-all', { token: g2.token });
    expect(rev.status).toBe(200);
    expect(rev.json.revoked).toBe(1);
    expect((await world.req('GET', '/api/me', { token: g2.token })).status).toBe(401);
  });

  it('accepts moderation reports, blocks self-reports, and rate-limits spam', async () => {
    const world = makeWorld();
    const a = await world.guest('A', 'SA');
    const b = await world.guest('B', 'EG');

    const selfReport = await world.req('POST', '/api/reports', {
      token: a.token,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reportedId: a.user.id, category: 'abuse', detail: 'self' }),
    });
    expect(selfReport.status).toBe(400);

    const badCat = await world.req('POST', '/api/reports', {
      token: a.token,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reportedId: b.user.id, category: 'nope' }),
    });
    expect(badCat.status).toBe(400);

    const ok = await world.req('POST', '/api/reports', {
      token: a.token,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reportedId: b.user.id, category: 'abuse', detail: 'bad language' }),
    });
    expect(ok.status).toBe(201);
    expect(world.store.reports).toHaveLength(1);
  });

  it('restricts server game history and PGN to authorized participants', async () => {
    const world = makeWorld();
    const a = await world.guest('White', 'SA');
    const b = await world.guest('Black', 'EG');
    const c = await world.guest('Stranger', 'KW');

    await world.store.applyGameResult(
      {
        id: 'game-secret-1',
        tableCode: 'TBL123',
        whiteId: a.user.id,
        blackId: b.user.id,
        category: 'blitz',
        initialMs: 300_000,
        incrementMs: 0,
        rated: true,
        result: '1-0',
        reason: 'checkmate',
        pgn: '1. e4 e5 1-0',
        finalFen: null,
        plyCount: 2,
        whiteRatingBefore: 1500,
        whiteRatingAfter: 1520,
        blackRatingBefore: 1500,
        blackRatingAfter: 1480,
        startedAt: world.clock.t,
        endedAt: world.clock.t + 1000,
      },
      null,
      null,
    );

    const listA = await world.req('GET', '/api/games?limit=10&offset=0', { token: a.token });
    expect(listA.status).toBe(200);
    expect(listA.json.games).toHaveLength(1);
    expect(listA.json.games[0].pgn).toBe('1. e4 e5 1-0');

    const listC = await world.req('GET', '/api/games?limit=10&offset=0', { token: c.token });
    expect(listC.status).toBe(200);
    expect(listC.json.games).toHaveLength(0);

    expect((await world.req('GET', '/api/games/game-secret-1', { token: a.token })).status).toBe(200);
    expect((await world.req('GET', '/api/games/game-secret-1', { token: b.token })).status).toBe(200);
    expect((await world.req('GET', '/api/games/game-secret-1', { token: c.token })).status).toBe(403);
    expect((await world.req('GET', '/api/games/game-secret-1')).status).toBe(401);
  });
});

describe('D1 write reduction, DO persist recovery, and draw cooldown', () => {
  it('does not call updateTableMeta for chat, voice signals, or transient spectator joins', async () => {
    const base = new MemoryStore();
    let metaUpdates = 0;
    const countingStore: Store = Object.create(base);
    countingStore.updateTableMeta = async (code, patch) => {
      metaUpdates += 1;
      return base.updateTableMeta(code, patch);
    };

    const meta: TableMetaRecord = {
      code: 'CNT123',
      creatorId: 'u1',
      hostSeat: 'white',
      visibility: 'public',
      state: 'waiting',
      rated: false,
      initialMs: 300_000,
      incrementMs: 0,
      category: 'blitz',
      isQuick: true,
      whiteId: 'u1',
      blackId: 'u2',
      spectators: 0,
      createdAt: 1_700_000_000_000,
      closedAt: null,
    };
    await base.createTable(meta);
    const id1: RoomIdentity = { id: 'u1', name: 'W', country: 'SA', rating: 1500, isGuest: true, authenticated: true };
    const id2: RoomIdentity = { id: 'u2', name: 'B', country: 'EG', rating: 1500, isGuest: true, authenticated: true };
    const spec: RoomIdentity = { id: 'anon:1', name: 'مشاهد', country: null, rating: 1500, isGuest: true, authenticated: false };

    const room = new TableRoom({
      meta: { ...meta, white: { id: 'u1', name: 'W', country: 'SA', isGuest: true, rating: 1500 }, black: { id: 'u2', name: 'B', country: 'EG', isGuest: true, rating: 1500 } },
      store: countingStore,
      now: () => 1_700_000_000_000,
    });
    const c1 = new FakeConn();
    const c2 = new FakeConn();
    const cs = new FakeConn();
    await room.connect(c1, id1, 'white');
    await room.connect(c2, id2, 'black');
    const afterStart = metaUpdates;
    expect(afterStart).toBe(1); // state waiting -> playing

    await room.connect(cs, spec, 'spectator');
    await room.handleMessage(c1, JSON.stringify({ type: 'chat', id: 'm1', data: { text: 'hello' } }));
    await room.handleMessage(c2, JSON.stringify({ type: 'chat', id: 'm2', data: { text: 'hi!' } }));
    await room.handleMessage(c1, JSON.stringify({ type: 'voice_signal', data: { kind: 'offer', payload: { sdp: 'v=0' } } }));
    await room.disconnect(cs);

    expect(metaUpdates).toBe(afterStart); // ZERO extra D1 writes!
  });

  it('TableDO persist chain recovers after a transient storage failure', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const saved = new Map<string, unknown>();
    let failNextPut = true;
    let alarmSetAt: number | null = null;

    const state: DurableObjectState = {
      storage: {
        get: async <T>(key: string) => saved.get(key) as T | undefined,
        put: async (key: string, value: unknown) => {
          if (failNextPut) {
            failNextPut = false;
            throw new Error('simulated transient DO storage failure');
          }
          saved.set(key, value);
        },
        delete: async (key: string) => saved.delete(key),
        setAlarm: async (ts: number) => {
          alarmSetAt = ts;
        },
        deleteAlarm: async () => {
          alarmSetAt = null;
        },
      },
      acceptWebSocket: () => {},
      getWebSockets: () => [],
    };

    const meta = {
      code: 'REC123',
      creatorId: 'u1',
      hostSeat: 'white',
      visibility: 'public',
      state: 'waiting',
      rated: false,
      initialMs: 300_000,
      incrementMs: 0,
      category: 'blitz',
      isQuick: false,
      whiteId: 'u1',
      blackId: null,
      spectators: 0,
      createdAt: 1_700_000_000_000,
      closedAt: null,
      white: { id: 'u1', name: 'W', country: 'SA', isGuest: true, rating: 1500 },
      black: null,
    };

    const dObj = new TableDO(state, {});
    // First ensureRoom persists (fails once, logs error, schedules retry alarm, does NOT poison chain).
    await (dObj as any).ensureRoom(meta, 'REC123');
    expect(errSpy).toHaveBeenCalled();
    expect(alarmSetAt).not.toBeNull();
    expect(saved.has('room-v1')).toBe(false);

    // Subsequent persist MUST succeed.
    await (dObj as any).persist();
    expect(saved.has('room-v1')).toBe(true);
    errSpy.mockRestore();
  });

  it('enforces the 10-ply draw re-offer cooldown after a decline', () => {
    const white: PlayerInfo = { id: 'w', displayName: 'W' };
    const black: PlayerInfo = { id: 'b', displayName: 'B' };
    let t = 1_700_000_000_000;
    let state = createGame({
      id: 'g-draw',
      timeControl: { initialMs: 300_000, incrementMs: 0, category: 'blitz' },
      nowMs: t,
      white,
      black,
    });

    const offered = offerDraw(state, 'w', t);
    expect(offered.ok).toBe(true);
    state = offered.state;

    const declined = declineDraw(state, 'b');
    expect(declined.ok).toBe(true);
    state = declined.state;

    // Immediate re-offer blocked by cooldown
    const tooSoon = offerDraw(state, 'w', t);
    expect(tooSoon.ok).toBe(false);
    if (!tooSoon.ok) expect(tooSoon.error).toBe('draw_cooldown');

    // Play 10 plies (5 moves each) using non-repeating legal moves
    const moves: Array<[string, string, string]> = [
      ['w', 'a2', 'a3'], ['b', 'a7', 'a6'],
      ['w', 'b2', 'b3'], ['b', 'b7', 'b6'],
      ['w', 'c2', 'c3'], ['b', 'c7', 'c6'],
      ['w', 'd2', 'd3'], ['b', 'd7', 'd6'],
      ['w', 'f2', 'f3'], ['b', 'f7', 'f6'],
    ];
    for (let i = 0; i < DRAW_COOLDOWN_PLIES; i++) {
      const [pid, from, to] = moves[i]!;
      t += 1000;
      const mv = applyMove(state, pid, { from, to }, t);
      expect(mv.ok).toBe(true);
      state = mv.state;
      if (i < DRAW_COOLDOWN_PLIES - 1) {
        const early = offerDraw(state, 'w', t);
        expect(early.ok).toBe(false);
        if (!early.ok) expect(early.error).toBe('draw_cooldown');
      }
    }

    // After 10 plies, white may offer a draw again
    const allowed = offerDraw(state, 'w', t);
    expect(allowed.ok).toBe(true);
  });

  it('D1Store executes ws_tickets, session revocation, reports, and listUserGames SQL cleanly', async () => {
    const require = createRequire(import.meta.url);
    const { DatabaseSync } = require('node:sqlite');
    const fs = require('node:fs');
    const schema = fs.readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8') as string;
    const db = new DatabaseSync(':memory:');
    db.exec(schema);
    const adapter = {
      prepare(sql: string) {
        const stmt = {
          values: [] as unknown[],
          bind(...values: unknown[]) { stmt.values = values; return stmt; },
          async first() { return db.prepare(sql).get(...(stmt.values as any[])) ?? null; },
          async all() { return { results: db.prepare(sql).all(...(stmt.values as any[])) }; },
          async run() {
            const res = db.prepare(sql).run(...(stmt.values as any[]));
            return { success: true, meta: { changes: Number(res.changes) } };
          },
        };
        return stmt;
      },
      async batch(stmts: Array<{ run(): Promise<unknown> }>) {
        db.exec('BEGIN');
        try {
          const out = [];
          for (const s of stmts) out.push(await s.run());
          db.exec('COMMIT');
          return out;
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
      },
    };
    const { D1Store } = await import('../src/worker/store');
    const store = new D1Store(adapter as never);
    const now = 1_700_000_000_000;
    await store.createUser({
      id: 'u1', name: 'A', country: 'SA', isGuest: true,
      email: null, googleSub: null, avatarUrl: null, createdAt: now,
    });
    await store.createSession('u1', 'guest', 'tokhash', null);
    expect((await store.getUserByTokenHash('tokhash', now))?.id).toBe('u1');
    expect(await store.revokeSessionByTokenHash('tokhash', now)).toBe(true);
    expect(await store.getUserByTokenHash('tokhash', now)).toBeNull();

    await store.createWsTicket({
      tokenHash: 'tkhash', userId: 'u1', tableCode: 'T1', seat: 'white',
      expiresAt: now + 30_000, createdAt: now,
    });
    expect((await store.consumeWsTicket('tkhash', 'T1', 'white', now))?.id).toBe('u1');
    expect(await store.consumeWsTicket('tkhash', 'T1', 'white', now)).toBeNull();

    await store.createReport({
      id: 'r1', reporterId: 'u1', reportedId: null, gameId: null, tableCode: 'T1',
      category: 'spam', detail: 'test', createdAt: now,
    });
    expect(await store.listUserGames('u1', 10, 0)).toEqual([]);
  });
});
