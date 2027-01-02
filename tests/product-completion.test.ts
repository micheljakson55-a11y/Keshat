import { describe, expect, it } from 'vitest';
// @ts-ignore - node:module/fs types unavailable (@types/node not required)
import { createRequire } from 'node:module';
import { createWorker } from '../src/worker/index';
import { D1Store, MemoryStore, type RatingDetail, type UserRecord } from '../src/worker/store';
import type { D1Database, D1PreparedStatement, WorkerEnv } from '../src/worker/cf-types';
import { encodeQrMatrix, qrCodeSvg } from '../src/client/qr';
import {
  _resetSoundStateForTests,
  getSoundVolume,
  isSoundEnabled,
  playSound,
  setSoundEnabled,
  setSoundVolume,
  type SoundKind,
} from '../src/client/sound';
import { inviteShareText } from '../src/client/online';

const req = createRequire(import.meta.url);
const fs = req('node:fs') as { readFileSync: (p: string, enc: string) => string };
const path = req('node:path') as { resolve: (...parts: string[]) => string; dirname: (p: string) => string };
const { fileURLToPath } = req('node:url') as { fileURLToPath: (u: string) => string };
const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeD1FromSqlite(): D1Database {
  const { DatabaseSync } = req('node:sqlite') as {
    DatabaseSync: new (file: string) => {
      exec: (sql: string) => void;
      prepare: (sql: string) => {
        run: (...params: unknown[]) => { changes: number; lastInsertRowid: number | bigint };
        get: (...params: unknown[]) => Record<string, unknown> | undefined;
        all: (...params: unknown[]) => Record<string, unknown>[];
      };
    };
  };
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  const schema = fs.readFileSync(path.resolve(ROOT_DIR, 'db/schema.sql'), 'utf8');
  db.exec(schema);

  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement => ({
    bind: (...next: unknown[]) => makeStmt(sql, next),
    async first<T = unknown>() {
      const row = db.prepare(sql).get(...params);
      return (row as T | undefined) ?? null;
    },
    async all<T = unknown>() {
      const rows = db.prepare(sql).all(...params) as T[];
      return { results: rows };
    },
    async run() {
      const res = db.prepare(sql).run(...params);
      return { success: true, meta: { changes: res.changes } };
    },
  });

  return {
    prepare: (sql: string) => makeStmt(sql),
    async batch(stmts: D1PreparedStatement[]) {
      const out: { results?: unknown[]; success?: boolean; meta?: { changes?: number } }[] = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

function makeFakeEnv(): WorkerEnv {
  return {
    TABLE_DO: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async () => new Response('ok', { status: 200 }) }),
    },
  };
}

function b64url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!);
  const b64 = btoa(binary);
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function makeSignedGoogleFixture() {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const pubJwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as Record<string, unknown>;
  const jwks = { keys: [{ ...pubJwk, kid: 'test-kid-1', alg: 'RS256', use: 'sig' }] };

  const signIdToken = async (claims: Record<string, unknown>): Promise<string> => {
    const header = b64url(new TextEncoder().encode(JSON.stringify({ alg: 'RS256', kid: 'test-kid-1', typ: 'JWT' })));
    const payload = b64url(new TextEncoder().encode(JSON.stringify(claims)));
    const signingInput = `${header}.${payload}`;
    const sig = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      pair.privateKey,
      new TextEncoder().encode(signingInput),
    );
    return `${signingInput}.${b64url(new Uint8Array(sig))}`;
  };

  const googleFetch: typeof fetch = async () =>
    new Response(JSON.stringify(jwks), {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'max-age=3600' },
    });

  return { signIdToken, googleFetch };
}

function detail(rating: number, games: number, wins: number, draws: number, losses: number): RatingDetail {
  return { rating, rd: 280, volatility: 0.06, games, wins, draws, losses };
}

describe('unified overall online rating', () => {
  it('initializes overall rating to 1500 on guest creation and exposes it via API', async () => {
    const store = new MemoryStore();
    const worker = createWorker({ store, now: () => 1_700_000_000_000 });
    const res = await worker.fetch(
      new Request('https://keshat.example/api/guest', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'سالم', country: 'SA' }),
      }),
      makeFakeEnv(),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      token: string;
      user: {
        ratings: Record<string, number>;
        overallGames: number;
        overallWins: number;
        overallDraws: number;
        overallLosses: number;
      };
    };
    expect(body.user.ratings.overall).toBe(1500);
    expect(body.user.overallGames).toBe(0);
    expect(body.user.overallWins).toBe(0);
    expect(body.user.overallDraws).toBe(0);
    expect(body.user.overallLosses).toBe(0);
  });

  it('updates overall rating across bullet and rapid games, skips casual, and rejects duplicate game id (D1Store + SQLite)', async () => {
    const d1 = makeD1FromSqlite();
    const store = new D1Store(d1);
    const now = 1_700_000_000_000;

    const w: UserRecord = {
      id: 'u-w', name: 'White', country: 'SA', isGuest: true,
      email: null, googleSub: null, avatarUrl: null, createdAt: now,
    };
    const b: UserRecord = {
      id: 'u-b', name: 'Black', country: 'AE', isGuest: true,
      email: null, googleSub: null, avatarUrl: null, createdAt: now,
    };
    await store.createUser(w);
    await store.createUser(b);
    expect((await store.getOverallRating(w.id)).rating).toBe(1500);
    expect((await store.getOverallRating(b.id)).rating).toBe(1500);

    await store.createTable({
      code: 'CODE1',
      creatorId: w.id,
      hostSeat: 'white',
      visibility: 'public',
      state: 'playing',
      rated: true,
      initialMs: 60_000,
      incrementMs: 0,
      category: 'bullet',
      isQuick: false,
      whiteId: w.id,
      blackId: b.id,
      spectators: 0,
      createdAt: now,
      closedAt: null,
    });

    const gameBullet = {
      id: 'g-bullet-1',
      tableCode: 'CODE1',
      whiteId: w.id,
      blackId: b.id,
      category: 'bullet' as const,
      initialMs: 60_000,
      incrementMs: 0,
      rated: true,
      result: '1-0' as const,
      reason: 'checkmate',
      pgn: '1. e4 e5',
      finalFen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
      plyCount: 2,
      whiteRatingBefore: 1500,
      whiteRatingAfter: 1516,
      blackRatingBefore: 1500,
      blackRatingAfter: 1484,
      startedAt: now,
      endedAt: now + 10_000,
    };

    await store.applyGameResult(
      gameBullet,
      detail(1516, 1, 1, 0, 0),
      detail(1484, 1, 0, 0, 1),
      { white: detail(1516, 1, 1, 0, 0), black: detail(1484, 1, 0, 0, 1) },
    );
    expect((await store.getOverallRating(w.id)).rating).toBe(1516);
    expect((await store.getOverallRating(w.id)).wins).toBe(1);
    expect((await store.getOverallRating(b.id)).rating).toBe(1484);
    expect((await store.getOverallRating(b.id)).losses).toBe(1);

    // Duplicate game.id must throw so a retry can never double-apply ratings
    await expect(store.applyGameResult(
      gameBullet,
      detail(1550, 2, 2, 0, 0),
      detail(1450, 2, 0, 0, 2),
      { white: detail(1550, 2, 2, 0, 0), black: detail(1450, 2, 0, 0, 2) },
    )).rejects.toThrow();
    expect((await store.getOverallRating(w.id)).rating).toBe(1516);
    expect((await store.getOverallRating(w.id)).games).toBe(1);

    // Casual game must NOT move overall rating
    await store.applyGameResult(
      {
        ...gameBullet,
        id: 'g-casual-1',
        category: 'casual',
        rated: false,
        whiteRatingBefore: null,
        whiteRatingAfter: null,
        blackRatingBefore: null,
        blackRatingAfter: null,
      },
      null,
      null,
      { white: detail(1600, 9, 9, 0, 0), black: null },
    );
    expect((await store.getOverallRating(w.id)).rating).toBe(1516);

    // Rated rapid game continues moving the SAME overall rating
    await store.applyGameResult(
      {
        ...gameBullet,
        id: 'g-rapid-1',
        category: 'rapid',
        initialMs: 600_000,
        whiteRatingBefore: 1500,
        whiteRatingAfter: 1512,
        blackRatingBefore: 1500,
        blackRatingAfter: 1488,
      },
      detail(1512, 1, 1, 0, 0),
      detail(1488, 1, 0, 0, 1),
      { white: detail(1530, 2, 2, 0, 0), black: detail(1470, 2, 0, 0, 2) },
    );
    const overallW = await store.getOverallRating(w.id);
    expect(overallW.rating).toBe(1530);
    expect(overallW.games).toBe(2);
    expect(overallW.wins).toBe(2);
    // Per-category history preserved independently
    expect((await store.getRatings(w.id)).bullet.rating).toBe(1516);
    expect((await store.getRatings(w.id)).rapid.rating).toBe(1512);
  });
});

describe('Google auth config & safe guest claiming', () => {
  it('reports googleConfigured accurately from /api/health', async () => {
    const store = new MemoryStore();
    const worker = createWorker({ store });

    const off = await worker.fetch(new Request('https://keshat.example/api/health'), makeFakeEnv());
    const offJson = (await off.json()) as { googleConfigured: boolean; googleClientId: string | null };
    expect(offJson.googleConfigured).toBe(false);
    expect(offJson.googleClientId).toBeNull();

    const on = await worker.fetch(new Request('https://keshat.example/api/health'), {
      ...makeFakeEnv(),
      GOOGLE_CLIENT_ID: '123-abc.apps.googleusercontent.com',
    });
    const onJson = (await on.json()) as { googleConfigured: boolean; googleClientId: string | null };
    expect(onJson.googleConfigured).toBe(true);
    expect(onJson.googleClientId).toBe('123-abc.apps.googleusercontent.com');
  });

  it('claims a guest in place and handles existing-account conflict without deleting guest progress', async () => {
    const store = new MemoryStore();
    const now = 1_700_000_000_000;
    const nowSec = Math.floor(now / 1000);
    const { signIdToken, googleFetch } = await makeSignedGoogleFixture();
    const worker = createWorker({ store, now: () => now, googleFetch });
    const env: WorkerEnv = { ...makeFakeEnv(), GOOGLE_CLIENT_ID: 'cid.apps.googleusercontent.com' };

    // 1) Guest claims a brand new Google account in place
    const g1Res = await worker.fetch(
      new Request('https://keshat.example/api/guest', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'طارق ضيف', country: 'SA' }),
      }),
      env,
    );
    const g1 = (await g1Res.json()) as { token: string; user: { id: string } };
    const oppRes = await worker.fetch(
      new Request('https://keshat.example/api/guest', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'منافس', country: 'KW' }),
      }),
      env,
    );
    const opp = (await oppRes.json()) as { token: string; user: { id: string } };
    await store.applyGameResult(
      {
        id: 'g-claim-1', tableCode: 'CLAIM1', whiteId: g1.user.id, blackId: opp.user.id,
        category: 'blitz', initialMs: 300_000, incrementMs: 0, rated: true,
        result: '1-0', reason: 'checkmate', pgn: '1. e4 e5', finalFen: null, plyCount: 2,
        whiteRatingBefore: 1500, whiteRatingAfter: 1622, blackRatingBefore: 1500, blackRatingAfter: 1378,
        startedAt: now, endedAt: now + 5000,
      },
      detail(1622, 1, 1, 0, 0),
      detail(1378, 1, 0, 0, 1),
      { white: detail(1622, 1, 1, 0, 0), black: detail(1378, 1, 0, 0, 1) },
    );

    const tokNew = await signIdToken({
      iss: 'https://accounts.google.com',
      aud: 'cid.apps.googleusercontent.com',
      sub: 'sub-new',
      name: 'طارق',
      email: 'tariq@example.com',
      email_verified: true,
      iat: nowSec - 10,
      exp: nowSec + 3600,
    });
    const claimRes = await worker.fetch(
      new Request('https://keshat.example/api/auth/google', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: `Bearer ${g1.token}` },
        body: JSON.stringify({ credential: tokNew }),
      }),
      env,
    );
    expect(claimRes.status).toBe(200);
    const claimJson = (await claimRes.json()) as {
      claimed: boolean;
      existingAccountConflict: boolean;
      user: { id: string; isGuest: boolean; ratings: { overall: number } };
    };
    expect(claimJson.claimed).toBe(true);
    expect(claimJson.existingAccountConflict).toBe(false);
    expect(claimJson.user.id).toBe(g1.user.id);
    expect(claimJson.user.isGuest).toBe(false);
    expect(claimJson.user.ratings.overall).toBe(1622);

    // 2) Existing Google account conflict keeps the second guest intact
    await store.createUser({
      id: 'u-existing', name: 'خالد', country: 'JO', isGuest: false,
      email: 'khaled@example.com', googleSub: 'sub-existing', avatarUrl: null, createdAt: now,
    });
    const g2Res = await worker.fetch(
      new Request('https://keshat.example/api/guest', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'ضيف آخر', country: 'EG' }),
      }),
      env,
    );
    const g2 = (await g2Res.json()) as { token: string; user: { id: string } };
    await store.applyGameResult(
      {
        id: 'g-conflict-1', tableCode: 'CONF1', whiteId: g2.user.id, blackId: opp.user.id,
        category: 'rapid', initialMs: 600_000, incrementMs: 0, rated: true,
        result: '1-0', reason: 'checkmate', pgn: '1. d4 d5', finalFen: null, plyCount: 2,
        whiteRatingBefore: 1500, whiteRatingAfter: 1588, blackRatingBefore: 1378, blackRatingAfter: 1350,
        startedAt: now, endedAt: now + 5000,
      },
      detail(1588, 1, 1, 0, 0),
      detail(1350, 2, 0, 0, 2),
      { white: detail(1588, 1, 1, 0, 0), black: detail(1350, 2, 0, 0, 2) },
    );

    const tokExisting = await signIdToken({
      iss: 'https://accounts.google.com',
      aud: 'cid.apps.googleusercontent.com',
      sub: 'sub-existing',
      name: 'خالد',
      email: 'khaled@example.com',
      email_verified: true,
      iat: nowSec - 10,
      exp: nowSec + 3600,
    });
    const conflictRes = await worker.fetch(
      new Request('https://keshat.example/api/auth/google', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: `Bearer ${g2.token}` },
        body: JSON.stringify({ credential: tokExisting }),
      }),
      env,
    );
    expect(conflictRes.status).toBe(200);
    const conflictJson = (await conflictRes.json()) as {
      claimed: boolean;
      existingAccountConflict: boolean;
      previousGuestRating: number | null;
      user: { id: string };
    };
    expect(conflictJson.claimed).toBe(false);
    expect(conflictJson.existingAccountConflict).toBe(true);
    expect(conflictJson.previousGuestRating).toBe(1588);
    expect(conflictJson.user.id).toBe('u-existing');
    // Verify guest row was NOT deleted or overwritten
    expect(await store.getUserById(g2.user.id)).not.toBeNull();
    expect((await store.getOverallRating(g2.user.id)).rating).toBe(1588);
  });
});

describe('zero-dependency QR code generator & friend invite copy', () => {
  it('encodes short and longer invite URLs with valid finder patterns and white quiet zone', () => {
    const shortUrl = 'https://keshat.pages.dev/?table=ABCDEF';
    const matrix = encodeQrMatrix(shortUrl);
    expect(matrix).not.toBeNull();
    const m = matrix!;
    expect(m.length).toBeGreaterThanOrEqual(25);
    expect(m[0][0]).toBe(true);
    expect(m[0][6]).toBe(true);
    expect(m[6][0]).toBe(true);
    expect(m[3][3]).toBe(true);
    expect(m[1][1]).toBe(false);

    const svg = qrCodeSvg(shortUrl, { size: 152, label: 'Scan to join' });
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('fill="#ffffff"');
    expect(svg).toContain('aria-label="Scan to join"');
    expect(svg).toContain('<path d="M');

    const longUrl = 'https://ais-dev-example-1234567890.us-west2.run.app/?table=Z9X8Y7';
    expect(qrCodeSvg(longUrl)).toContain('<svg');

    // Beyond V6-L (134 bytes) degrades cleanly
    expect(encodeQrMatrix('a'.repeat(160))).toBeNull();
    expect(qrCodeSvg('a'.repeat(160))).toBe('');
  });

  it('uses the natural Arabic friend invitation text with the table link', () => {
    const origWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = { location: { origin: 'https://keshat.pages.dev' } };
    try {
      const msg = inviteShareText('ROOM42');
      expect(msg).toContain('يلا نلعب شطرنج؟ جهزت لك طاولة، ادخل من الرابط ونبدأ.');
      expect(msg).toContain('https://keshat.pages.dev/?table=ROOM42');
    } finally {
      (globalThis as { window?: unknown }).window = origWindow;
    }
  });
});

describe('upgraded sound system', () => {
  it('supports all sound kinds, volume clamping, enable toggle, and safe non-browser execution', () => {
    _resetSoundStateForTests();
    expect(getSoundVolume()).toBe(0.75);
    expect(isSoundEnabled()).toBe(true);

    setSoundVolume(1.5);
    expect(getSoundVolume()).toBe(1);
    setSoundVolume(-0.4);
    expect(getSoundVolume()).toBe(0);
    setSoundVolume(Number.NaN);
    expect(getSoundVolume()).toBe(0);
    setSoundVolume(0.6);
    expect(getSoundVolume()).toBe(0.6);

    setSoundEnabled(false);
    expect(isSoundEnabled()).toBe(false);
    setSoundEnabled(true);

    const kinds: SoundKind[] = [
      'select', 'move', 'capture', 'castle', 'promotion',
      'check', 'checkmate', 'victory', 'defeat', 'draw', 'end', 'illegal', 'notify',
    ];
    for (const k of kinds) {
      expect(() => playSound(k)).not.toThrow();
    }
  });
});
