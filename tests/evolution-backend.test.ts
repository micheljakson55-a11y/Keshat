/**
 * Stage 3 backend: experience-seeded unified rating + automatic country.
 *
 * Covers: initial ratings per level (overall primary, categories seeded
 * the same), provisional big-swing calibration, unified update across
 * time controls (payload / seat / lobby / game record all overall),
 * request.cf.country derivation with client country ignored, and guest
 * claim preserving rating/experience/history. No network: Google JWKS is
 * stubbed with a locally generated RSA key, D1 is node:sqlite.
 */
import { describe, expect, it } from 'vitest';
// @ts-ignore - node:module types unavailable (@types/node not a dependency)
import { createRequire } from 'node:module';
import {
  EXPERIENCE_INITIAL_RATING,
  isProvisional,
  ratingForExperience,
  updateAfterGame,
} from '../src/shared/rating';
import { countryFromCf } from '../src/worker/auth';
import type { D1Database, D1PreparedStatement, WorkerEnv } from '../src/worker/cf-types';
import { createWorker } from '../src/worker/index';
import { D1Store, MemoryStore } from '../src/worker/store';
import { TableRoom, type RoomConnection, type RoomIdentity } from '../src/worker/table-core';

type Json = Record<string, any>;
const req = createRequire(import.meta.url);
const fs = req('node:fs') as { readFileSync: (p: string, enc: string) => string };

class FakeConn implements RoomConnection {
  sent: Json[] = [];
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Json);
  }
  close(): void { /* noop */ }
  last(type: string): Json | undefined {
    return this.sent.filter((m) => m.type === type).at(-1);
  }
}

function makeWorld(googleFetch?: typeof fetch) {
  const store = new MemoryStore();
  const clock = { t: 1_700_000_000_000 };
  const worker = createWorker({ store, now: () => clock.t, googleFetch });

  async function api(
    method: string,
    path: string,
    opts: { token?: string; body?: unknown; cfCountry?: string; env?: WorkerEnv } = {},
  ): Promise<{ status: number; json: Json }> {
    const request = new Request(`https://keshat.example${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    });
    if (opts.cfCountry !== undefined) {
      Object.defineProperty(request, 'cf', { value: { country: opts.cfCountry } });
    }
    const response = await worker.fetch(request, opts.env ?? {});
    const text = await response.text();
    return { status: response.status, json: text ? (JSON.parse(text) as Json) : {} };
  }

  async function guest(body: Json, cfCountry?: string): Promise<{ token: string; user: Json }> {
    const { status, json } = await api('POST', '/api/guest', { body, cfCountry });
    expect(status).toBe(201);
    return json as { token: string; user: Json };
  }

  return { store, clock, worker, api, guest };
}

type World = ReturnType<typeof makeWorld>;

async function send(room: TableRoom, conn: FakeConn, type: string, data: Json = {}, id?: string) {
  await room.handleMessage(conn, JSON.stringify({ type, ...(id ? { id } : {}), data }));
}

/**
 * Create a rated table via the API, boot its room from store meta (so seat
 * identities come from the store, as in production), play e4/e5, resign.
 */
async function playResignGame(
  world: World,
  white: { token: string; user: Json },
  black: { token: string; user: Json },
  initialMs: number,
  incrementMs: number,
  resigner: 'white' | 'black',
) {
  const created = await world.api('POST', '/api/tables', {
    token: white.token,
    body: { initialMs, incrementMs, rated: true, visibility: 'public', seat: 'white' },
  });
  expect(created.status).toBe(201);
  const code = created.json.code as string;
  const meta = await world.store.getRoomMeta(code);
  expect(meta).not.toBeNull();
  const room = new TableRoom({ meta: meta!, store: world.store, now: () => world.clock.t });
  const connW = new FakeConn();
  const connB = new FakeConn();
  const idW: RoomIdentity = { ...meta!.white!, authenticated: true };
  const idB: RoomIdentity = {
    id: black.user.id, name: black.user.name, country: black.user.country,
    rating: Math.round((await world.store.getOverallRating(black.user.id)).rating),
    isGuest: true, authenticated: true,
  };
  await room.connect(connW, idW, 'white');
  await room.connect(connB, idB, 'black');
  await send(room, connW, 'ready');
  await send(room, connB, 'ready');
  expect(connW.last('game_started')).toBeTruthy();
  await send(room, connW, 'move', { from: 'e2', to: 'e4' }, 'm1');
  await send(room, connB, 'move', { from: 'e7', to: 'e5' }, 'm2');
  await send(room, resigner === 'white' ? connW : connB, 'resign');
  const over = connW.last('game_over')!;
  expect(over).toBeTruthy();
  return { code, room, connW, connB, over, meta: meta! };
}

/* ------------------------------------------------------------------ */
/* Experience levels: seeding                                          */
/* ------------------------------------------------------------------ */

describe('experience levels seed the unified rating', () => {
  it('beginner=100, intermediate=600, advanced=1200, RD 350 provisional', async () => {
    const world = makeWorld();
    for (const level of ['beginner', 'intermediate', 'advanced'] as const) {
      const { user } = await world.guest({ name: level, experience: level });
      const seed = EXPERIENCE_INITIAL_RATING[level];
      expect(user.experience).toBe(level);
      expect(user.rating).toBe(seed);
      expect(user.ratings).toEqual({
        bullet: seed, blitz: seed, rapid: seed, classical: seed, overall: seed,
      });
      expect(user.overallGames).toBe(0);
      const overall = await world.store.getOverallRating(user.id);
      expect(overall).toMatchObject({ rating: seed, rd: 350, games: 0 });
      expect(isProvisional(overall)).toBe(true);
    }
  });

  it('omitted experience keeps the legacy 1500 seed; invalid is rejected', async () => {
    const world = makeWorld();
    const { user } = await world.guest({ name: 'legacy' });
    expect(user.experience).toBeNull();
    expect(user.ratings.overall).toBe(1500);

    for (const bad of ['expert', 'Beginner', 600, true, {}]) {
      const res = await world.api('POST', '/api/guest', { body: { experience: bad } });
      expect(res.status).toBe(400);
      expect(res.json.error).toBe('invalid_experience');
    }
  });

  it('PATCH experience never resets an existing account', async () => {
    const world = makeWorld();
    const { token, user } = await world.guest({ name: 'ثابت', experience: 'beginner' });
    const patched = await world.api('PATCH', '/api/me', {
      token,
      body: { experience: 'advanced' },
    });
    expect(patched.status).toBe(200);
    expect(patched.json.user.experience).toBe('beginner');
    expect(patched.json.user.ratings.overall).toBe(100);
    expect((await world.store.getUserById(user.id))!.experience).toBe('beginner');
  });
});

describe('provisional calibration: mis-seeded players correct fast', () => {
  it('beginner-selected strong player rises a lot by beating a 1200', () => {
    const [beginner, advanced] = updateAfterGame(
      ratingForExperience('beginner'),
      ratingForExperience('advanced'),
      1,
    );
    // One game moves both by hundreds of points (observed ±454).
    expect(beginner.rating).toBeGreaterThan(100 + 300);
    expect(advanced.rating).toBeLessThan(1200 - 300);
    expect(isProvisional(beginner)).toBe(true);
  });

  it('advanced-selected weak player falls a lot by losing to a 100', () => {
    const [advanced] = updateAfterGame(
      ratingForExperience('advanced'),
      ratingForExperience('beginner'),
      0,
    );
    expect(advanced.rating).toBeLessThan(1200 - 300);
  });

  it('the same upset barely moves established (low-RD) ratings', () => {
    const established = { ...ratingForExperience('beginner'), rd: 60, games: 100 };
    const [after] = updateAfterGame(
      established,
      { ...ratingForExperience('advanced'), rd: 60, games: 100 },
      1,
    );
    expect(after.rating).toBeLessThan(100 + 50);
  });
});

/* ------------------------------------------------------------------ */
/* Unified overall across categories                                   */
/* ------------------------------------------------------------------ */

describe('unified overall rating is primary everywhere', () => {
  it('payload, seats, lobby host and game record reflect overall across categories', async () => {
    const world = makeWorld();
    const beginner = await world.guest({ name: 'مبتدئ', experience: 'beginner' }, 'SA');
    const advanced = await world.guest({ name: 'متقدم', experience: 'advanced' }, 'EG');

    // Game 1 (rapid): beginner-seeded white beats advanced-seeded black.
    const g1 = await playResignGame(world, beginner, advanced, 600_000, 5_000, 'black');
    const r1 = g1.over.data.ratings;
    expect(g1.meta.white!.rating).toBe(100); // seat identity = overall seed
    expect(g1.meta.white!.country).toBe('SA');
    expect(r1.white.before).toBe(100);
    expect(r1.white.after).toBeGreaterThan(400);
    expect(r1.black.before).toBe(1200);
    expect(r1.black.after).toBeLessThan(900);
    expect(r1.overall).toEqual({ white: r1.white, black: r1.black });
    expect(r1.category.category).toBe('rapid');
    // Seat rating in the game_over table shape follows overall.
    expect(g1.over.data.table.seats.white.rating).toBe(r1.white.after);
    expect(g1.over.data.table.seats.black.rating).toBe(r1.black.after);
    // Game record before/after = overall.
    const [row1] = [...world.store.games.values()];
    expect(Math.round(row1!.whiteRatingBefore!)).toBe(100);
    expect(Math.round(row1!.whiteRatingAfter!)).toBe(r1.white.after);
    expect(Math.round(row1!.blackRatingBefore!)).toBe(1200);
    expect(Math.round(row1!.blackRatingAfter!)).toBe(r1.black.after);

    // Lobby host rating = overall (not the new table's category).
    const hosted = await world.api('POST', '/api/tables', {
      token: beginner.token,
      body: { initialMs: 60_000, incrementMs: 0, rated: true, visibility: 'public', seat: 'white' },
    });
    expect(hosted.status).toBe(201);
    expect(hosted.json.table.host.rating).toBe(r1.white.after);
    const lobby = await world.api('GET', '/api/tables');
    const listed = (lobby.json.tables as Json[]).find((t) => t.code === hosted.json.code);
    expect(listed!.host.rating).toBe(r1.white.after);
    expect(listed!.host.country).toBe('SA');

    // Game 2 (bullet, different category): the SAME overall continues,
    // while the untouched bullet category still starts from its seed.
    const g2 = await playResignGame(world, beginner, advanced, 60_000, 0, 'black');
    const r2 = g2.over.data.ratings;
    expect(r2.category.category).toBe('bullet');
    expect(r2.white.before).toBe(r1.white.after); // overall carried over
    expect(r2.category.white.before).toBe(100); // bullet seed untouched
    expect(r2.white.after).toBeGreaterThan(r2.white.before);

    const overall = await world.store.getOverallRating(beginner.user.id);
    expect(overall.games).toBe(2);
    expect(overall.wins).toBe(2);
    expect(Math.round(overall.rating)).toBe(r2.white.after);
    const me = await world.api('GET', '/api/me', { token: beginner.token });
    expect(me.json.user.rating).toBe(r2.white.after);
    expect(me.json.user.ratings.overall).toBe(r2.white.after);
    expect(me.json.user.overallGames).toBe(2);
  });
});

/* ------------------------------------------------------------------ */
/* Automatic country                                                   */
/* ------------------------------------------------------------------ */

describe('automatic country from request.cf', () => {
  it('countryFromCf validates ISO and rejects XX/T1/absent', () => {
    expect(countryFromCf({ country: 'SA' })).toBe('SA');
    expect(countryFromCf({ country: 'sa' })).toBe('SA');
    expect(countryFromCf({ country: 'XX' })).toBeNull();
    expect(countryFromCf({ country: 'T1' })).toBeNull();
    expect(countryFromCf({ country: 'SAU' })).toBeNull();
    expect(countryFromCf({ country: 42 })).toBeNull();
    expect(countryFromCf({})).toBeNull();
    expect(countryFromCf(undefined)).toBeNull();
    expect(countryFromCf(null)).toBeNull();
  });

  it('guest create uses cf and ignores client-sent country', async () => {
    const world = makeWorld();
    const withCf = await world.guest({ name: 'أ', country: 'EG' }, 'SA');
    expect(withCf.user.country).toBe('SA');

    const noCf = await world.guest({ name: 'ب', country: 'SA' });
    expect(noCf.user.country).toBeNull();

    const unknown = await world.guest({ name: 'ج', country: 'SA' }, 'XX');
    expect(unknown.user.country).toBeNull();

    const tor = await world.guest({ name: 'د', country: 'SA' }, 'T1');
    expect(tor.user.country).toBeNull();

    const lower = await world.guest({ name: 'هـ' }, 'kw');
    expect(lower.user.country).toBe('KW');
  });

  it('GET /api/me and PATCH refresh from cf; body country is ignored', async () => {
    const world = makeWorld();
    const { token, user } = await world.guest({ name: 'مسافر' }, 'SA');
    expect(user.country).toBe('SA');

    // No cf: stored value kept.
    const plain = await world.api('GET', '/api/me', { token });
    expect(plain.json.user.country).toBe('SA');

    // Travelled: cf wins on GET.
    const moved = await world.api('GET', '/api/me', { token, cfCountry: 'EG' });
    expect(moved.json.user.country).toBe('EG');
    expect((await world.store.getUserById(user.id))!.country).toBe('EG');

    // PATCH: name applies, body country ignored, cf country applied.
    const patched = await world.api('PATCH', '/api/me', {
      token,
      body: { name: 'اسم جديد', country: 'KW' },
      cfCountry: 'AE',
    });
    expect(patched.status).toBe(200);
    expect(patched.json.user.name).toBe('اسم جديد');
    expect(patched.json.user.country).toBe('AE');

    // Invalid body country is not an error anymore — it is ignored.
    const ignored = await world.api('PATCH', '/api/me', {
      token,
      body: { country: 'SAU' },
    });
    expect(ignored.status).toBe(200);
    expect(ignored.json.user.country).toBe('AE');
  });
});

/* ------------------------------------------------------------------ */
/* Google: new-user seeding + claim preservation                       */
/* ------------------------------------------------------------------ */

function b64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function makeGoogleFixture(now: number) {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const pubJwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as Record<string, unknown>;
  const jwks = { keys: [{ ...pubJwk, kid: 'evo-kid', alg: 'RS256', use: 'sig' }] };
  const sign = async (sub: string, name: string): Promise<string> => {
    const header = b64url(new TextEncoder().encode(JSON.stringify({ alg: 'RS256', kid: 'evo-kid', typ: 'JWT' })));
    const payload = b64url(new TextEncoder().encode(JSON.stringify({
      iss: 'https://accounts.google.com',
      aud: 'test-client-id',
      exp: Math.floor(now / 1000) + 3600,
      iat: Math.floor(now / 1000),
      sub,
      email: `${sub}@example.com`,
      name,
    })));
    const sig = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5', pair.privateKey,
      new TextEncoder().encode(`${header}.${payload}`),
    );
    return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
  };
  const googleFetch: typeof fetch = async () =>
    new Response(JSON.stringify(jwks), {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'max-age=3600' },
    });
  return { sign, googleFetch };
}

describe('Google auth: seeding and claim preservation', () => {
  it('claim preserves rating, experience and history; new Google user seeds', async () => {
    const now = 1_700_000_000_000;
    const { sign, googleFetch } = await makeGoogleFixture(now);
    const world = makeWorld(googleFetch);
    const env: WorkerEnv = { GOOGLE_CLIENT_ID: 'test-client-id' };

    // Guest with progress: overall 777 after 5 games + a history row.
    const guest = await world.guest({ name: 'ضيف', experience: 'beginner' }, 'SA');
    const rows = world.store.ratings.get(guest.user.id)!;
    rows.overall = { rating: 777, rd: 180, volatility: 0.06, games: 5, wins: 3, draws: 1, losses: 1 };
    await world.store.applyGameResult({
      id: 'hist-1', tableCode: 'HIST01', whiteId: guest.user.id, blackId: null,
      category: 'casual', initialMs: null, incrementMs: 0, rated: false,
      result: '1-0', reason: 'resignation', pgn: '1. e4', finalFen: null,
      plyCount: 2, whiteRatingBefore: null, whiteRatingAfter: null,
      blackRatingBefore: null, blackRatingAfter: null,
      startedAt: now, endedAt: now,
    }, null, null);

    // Claim with a DIFFERENT experience in the body: must not reset.
    const claim = await world.api('POST', '/api/auth/google', {
      token: guest.token,
      body: { credential: await sign('sub-claim', 'صاحب الحساب'), experience: 'advanced' },
      cfCountry: 'EG',
      env,
    });
    expect(claim.status).toBe(200);
    expect(claim.json.claimed).toBe(true);
    expect(claim.json.user.id).toBe(guest.user.id);
    expect(claim.json.user.isGuest).toBe(false);
    expect(claim.json.user.experience).toBe('beginner');
    expect(claim.json.user.ratings.overall).toBe(777);
    expect(claim.json.user.overallGames).toBe(5);
    expect(claim.json.user.country).toBe('EG'); // automatic flag refreshed
    expect(await world.store.listUserGames(guest.user.id, 10, 0)).toHaveLength(1);

    // Brand-new Google account seeds from experience + cf country.
    const fresh = await world.api('POST', '/api/auth/google', {
      body: { credential: await sign('sub-new', 'جديد'), experience: 'advanced', country: 'SA' },
      cfCountry: 'KW',
      env,
    });
    expect(fresh.status).toBe(200);
    expect(fresh.json.claimed).toBe(false);
    expect(fresh.json.user.experience).toBe('advanced');
    expect(fresh.json.user.ratings.overall).toBe(1200);
    expect(fresh.json.user.country).toBe('KW');

    // Returning Google user sending another level: never re-seeded.
    const again = await world.api('POST', '/api/auth/google', {
      body: { credential: await sign('sub-new', 'جديد'), experience: 'beginner' },
      env,
    });
    expect(again.status).toBe(200);
    expect(again.json.user.experience).toBe('advanced');
    expect(again.json.user.ratings.overall).toBe(1200);

    // Invalid experience is rejected even on the Google path.
    const bad = await world.api('POST', '/api/auth/google', {
      body: { credential: await sign('sub-bad', 'سيئ'), experience: 'grandmaster' },
      env,
    });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toBe('invalid_experience');
  });
});

/* ------------------------------------------------------------------ */
/* D1 / schema                                                         */
/* ------------------------------------------------------------------ */

function makeD1FromSchema(): { d1: D1Database; exec: (sql: string) => void } {
  const { DatabaseSync } = req('node:sqlite') as {
    DatabaseSync: new (file: string) => {
      exec: (sql: string) => void;
      prepare: (sql: string) => {
        run: (...params: unknown[]) => { changes: number };
        get: (...params: unknown[]) => Record<string, unknown> | undefined;
        all: (...params: unknown[]) => Record<string, unknown>[];
      };
    };
  };
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(fs.readFileSync(new URL('../db/schema.sql', import.meta.url).pathname, 'utf8'));
  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement => ({
    bind: (...next: unknown[]) => makeStmt(sql, next),
    async first<T = unknown>() {
      return (db.prepare(sql).get(...params) as T | undefined) ?? null;
    },
    async all<T = unknown>() {
      return { results: db.prepare(sql).all(...params) as T[] };
    },
    async run() {
      return { success: true, meta: { changes: db.prepare(sql).run(...params).changes } };
    },
  });
  return {
    d1: {
      prepare: (sql: string) => makeStmt(sql),
      async batch(stmts: D1PreparedStatement[]) {
        // Mirror D1: batch is transactional.
        db.exec('BEGIN');
        try {
          const out = [];
          for (const s of stmts) out.push(await s.run());
          db.exec('COMMIT');
          return out;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
    },
    exec: (sql: string) => db.exec(sql),
  };
}

describe('D1 store + schema', () => {
  it('persists experience, seeds all rating rows, identity is overall', async () => {
    const { d1, exec } = makeD1FromSchema();
    const store = new D1Store(d1);
    await store.createUser({
      id: 'u-beginner', name: 'مبتدئ', country: 'SA', experience: 'beginner',
      isGuest: true, email: null, googleSub: null, avatarUrl: null, createdAt: 1000,
    });
    const user = await store.getUserById('u-beginner');
    expect(user).toMatchObject({ country: 'SA', experience: 'beginner' });
    expect(await store.getOverallRating('u-beginner')).toMatchObject({ rating: 100, rd: 350, games: 0 });
    const categories = await store.getRatings('u-beginner');
    expect(categories.blitz.rating).toBe(100);
    expect(categories.rapid.rating).toBe(100);

    // Diverge category vs overall: lobby/seat identity must show overall.
    exec(`UPDATE ratings SET rating = 999 WHERE user_id = 'u-beginner' AND category = 'rapid'`);
    exec(`UPDATE ratings SET rating = 555 WHERE user_id = 'u-beginner' AND category = 'overall'`);
    await store.createTable({
      code: 'EVO001', creatorId: 'u-beginner', hostSeat: 'white', visibility: 'public',
      state: 'waiting', rated: true, initialMs: 600_000, incrementMs: 0,
      category: 'rapid', isQuick: false, whiteId: 'u-beginner', blackId: null,
      spectators: 0, createdAt: 2000, closedAt: null,
    });
    const detail = await store.getTableDetail('EVO001');
    expect(detail!.host).toMatchObject({ rating: 555, country: 'SA' });
    const roomMeta = await store.getRoomMeta('EVO001');
    expect(roomMeta!.white!.rating).toBe(555);

    // Claim preserves experience + ratings in D1 too.
    const claimed = await store.claimGuest('u-beginner', {
      googleSub: 'sub-d1', email: 'a@example.com', name: 'مبتدئ', avatarUrl: null,
    });
    expect(claimed).toMatchObject({ isGuest: false, experience: 'beginner' });
    expect((await store.getOverallRating('u-beginner')).rating).toBe(555);
  });

  it('createUser still works on a pre-migration DB without the column', async () => {
    const { d1, exec } = makeD1FromSchema();
    // Simulate the live DB before the ALTER: rebuild users without experience.
    exec('ALTER TABLE users DROP COLUMN experience;');
    const store = new D1Store(d1);
    await store.createUser({
      id: 'u-pre', name: 'قبل', country: 'SA', experience: 'advanced',
      isGuest: true, email: null, googleSub: null, avatarUrl: null, createdAt: 1000,
    });
    // Rating seeding applied even though the label column is missing.
    expect((await store.getOverallRating('u-pre')).rating).toBe(1200);
    expect((await store.getUserById('u-pre'))!.experience).toBeNull();
  });
});
