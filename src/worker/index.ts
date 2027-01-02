/**
 * كشات — Workers API entry point (Phase 2 backend).
 *
 * Routes (agreed contract with the client):
 *   POST  /api/guest                 -> 201 {token, user}
 *     body {name?, experience?} — experience: 'beginner'|'intermediate'|
 *     'advanced' seeds the initial unified rating 100/600/1200 (RD 350);
 *     omitted = legacy 1500 seed; invalid = 400 invalid_experience.
 *     Any client-sent `country` is IGNORED: the flag is derived
 *     server-side from request.cf.country on guest create, Google auth,
 *     GET /api/me and PATCH /api/me (valid ISO, not XX/T1; otherwise the
 *     stored value is kept).
 *   GET   /api/me          (Bearer)  -> {user}   (refreshes cf country)
 *   PATCH /api/me          (Bearer)  -> {user}   (name only; country and
 *     experience in the body are ignored — country is automatic and the
 *     experience seed never resets an existing account)
 *   POST  /api/tables      (Bearer)  -> 201 {code, table}
 *   GET   /api/tables                -> {tables:[...]}   (public lobby)
 *   GET   /api/tables/:code          -> {table} | 404
 *   POST  /api/quickmatch  (Bearer)  -> {code, matched, seat, table}
 *   POST  /api/auth/google           -> {token, user, claimed} | 501
 *     body {credential, experience?} — experience seeds ONLY a brand-new
 *     Google account; claiming a guest / returning user preserves rating,
 *     experience and history exactly.
 *   GET   /api/tables/:code/ws?token=&seat=&v=1   (WebSocket upgrade -> DO)
 *   GET   /api/health
 *
 * Storage: D1 when env.DB is bound, otherwise a process-local MemoryStore
 * (local dev / tests). Session tokens are opaque; only SHA-256 hashes are
 * stored. CORS is same-origin only (plus an exact env.ALLOWED_ORIGIN).
 *
 * Rate limiting here is best-effort in-memory per isolate (guest/table
 * creation per IP): a determined abuser across isolates can exceed it, so
 * production should also enable Cloudflare rate-limiting rules. The DO
 * enforces the per-table limits (chat/move/voice/frame) authoritatively.
 */
import {
  classifyTimeControl,
  isExperienceLevel,
  type ExperienceLevel,
} from '../shared/index';
import {
  generateTableCode,
  countryFromCf,
  generateToken,
  hashToken,
  randomSeat,
  sanitizeName,
  verifyGoogleIdToken,
} from './auth';
import type { CfRequest, WorkerEnv } from './cf-types';
import {
  D1Store,
  MemoryStore,
  type SeatColor,
  type Store,
  type TableCategory,
  type TableDetailRecord,
  type TableMetaRecord,
  type UserRecord,
  type Visibility,
} from './store';
import { TableDO } from './table-do';

export { TableDO };

const MAX_BODY_BYTES = 16 * 1024;
const GOOGLE_SESSION_MS = 90 * 24 * 60 * 60_000;
const WS_TICKET_TTL_MS = 30_000;
const REPORT_CATEGORIES = new Set(['cheating', 'abuse', 'spam', 'other']);
const MAX_REPORT_DETAIL_CHARS = 500;

export interface WorkerOptions {
  /** Fixed store (tests/local). Default: D1 if bound, else memory singleton. */
  store?: Store;
  now?: () => number;
  /** Injectable fetch for Google JWKS (tests). */
  googleFetch?: typeof fetch;
}

interface RateBucket {
  times: number[];
}

export function createWorker(opts: WorkerOptions = {}) {
  const nowFn = opts.now ?? (() => Date.now());
  const memoryStore = new MemoryStore();
  const rateBuckets = new Map<string, RateBucket>();

  function storeFor(env: WorkerEnv): Store {
    if (opts.store) return opts.store;
    return env.DB ? new D1Store(env.DB) : memoryStore;
  }

  function rateLimited(key: string, now: number, windowMs: number, max: number): number {
    let bucket = rateBuckets.get(key);
    if (!bucket) {
      bucket = { times: [] };
      rateBuckets.set(key, bucket);
    }
    if (rateBuckets.size > 5000) {
      for (const [k, b] of rateBuckets) {
        if (!b.times.length || b.times[b.times.length - 1]! <= now - 3_600_000) {
          rateBuckets.delete(k);
        }
      }
    }
    while (bucket.times.length && bucket.times[0]! <= now - windowMs) bucket.times.shift();
    if (bucket.times.length >= max) return Math.max(1, bucket.times[0]! + windowMs - now);
    bucket.times.push(now);
    return 0;
  }

  function clientIp(request: Request): string {
    return (
      request.headers.get('cf-connecting-ip') ??
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
      'unknown'
    );
  }

  function allowedOrigin(request: Request, env: WorkerEnv): string | null {
    const origin = request.headers.get('Origin');
    if (!origin) return null;
    if (env.ALLOWED_ORIGIN && origin === env.ALLOWED_ORIGIN) return origin;
    try {
      if (new URL(origin).host === new URL(request.url).host) return origin;
    } catch {
      return null;
    }
    return null;
  }

  function json(
    request: Request,
    env: WorkerEnv,
    body: unknown,
    status = 200,
  ): Response {
    const headers: Record<string, string> = {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'permissions-policy': 'microphone=(self), camera=(), geolocation=()',
    };
    try {
      if (new URL(request.url).protocol === 'https:') {
        headers['strict-transport-security'] = 'max-age=31536000; includeSubDomains';
      }
    } catch {
      /* ignore */
    }
    const origin = allowedOrigin(request, env);
    if (origin) {
      headers['access-control-allow-origin'] = origin;
      headers['vary'] = 'Origin';
    }
    return new Response(JSON.stringify(body), { status, headers });
  }

  function error(
    request: Request,
    env: WorkerEnv,
    status: number,
    code: string,
    extra?: Record<string, unknown>,
  ): Response {
    return json(request, env, { error: code, ...(extra ?? {}) }, status);
  }

  async function readBody(
    request: Request,
  ): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; status: number; code: string }> {
    // Early Content-Length rejection (never relied on alone — stream is also bounded).
    const clHeader = request.headers.get('content-length');
    if (clHeader !== null) {
      const cl = Number(clHeader);
      if (Number.isFinite(cl) && cl > MAX_BODY_BYTES) {
        return { ok: false, status: 413, code: 'body_too_large' };
      }
    }
    const contentType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
    if (contentType && contentType !== 'application/json') {
      return { ok: false, status: 415, code: 'unsupported_media_type' };
    }

    let bytes: Uint8Array;
    if (request.body && typeof request.body.getReader === 'function') {
      const reader = request.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          total += value.byteLength;
          if (total > MAX_BODY_BYTES) {
            await reader.cancel().catch(() => { /* ignore */ });
            return { ok: false, status: 413, code: 'body_too_large' };
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
    } else {
      const text = await request.text();
      bytes = new TextEncoder().encode(text);
      if (bytes.byteLength > MAX_BODY_BYTES) {
        return { ok: false, status: 413, code: 'body_too_large' };
      }
    }

    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    if (!text.trim()) return { ok: true, body: {} };
    try {
      const parsed = JSON.parse(text) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, status: 400, code: 'invalid_body' };
      }
      return { ok: true, body: parsed as Record<string, unknown> };
    } catch {
      return { ok: false, status: 400, code: 'invalid_json' };
    }
  }

  /** Automatic flag source: Cloudflare cf.country, never the client body. */
  function cfCountry(request: Request): string | null {
    return countryFromCf((request as CfRequest).cf);
  }

  /**
   * Validate an optional experience field. Omitted/null -> null (legacy
   * 1500 seed for a new account; no-op for an existing one). Anything
   * else must be the exact enum.
   */
  function parseExperience(
    body: Record<string, unknown>,
  ): { ok: true; experience: ExperienceLevel | null } | { ok: false } {
    const raw = body['experience'];
    if (raw === undefined || raw === null) return { ok: true, experience: null };
    if (!isExperienceLevel(raw)) return { ok: false };
    return { ok: true, experience: raw };
  }

  /**
   * Store/update the user's country from cf when Cloudflare reports a
   * valid one that differs. Invalid/absent cf keeps the stored value.
   */
  async function refreshCountry(
    store: Store,
    user: UserRecord,
    request: Request,
  ): Promise<UserRecord> {
    const country = cfCountry(request);
    if (!country || country === user.country) return user;
    return (await store.updateUserProfile(user.id, { country })) ?? { ...user, country };
  }

  async function publicUser(store: Store, user: UserRecord): Promise<Record<string, unknown>> {
    const [ratings, overall] = await Promise.all([
      store.getRatings(user.id),
      store.getOverallRating(user.id),
    ]);
    return {
      id: user.id,
      name: user.name,
      country: user.country,
      experience: user.experience ?? null,
      isGuest: user.isGuest,
      avatarUrl: user.avatarUrl,
      /** Primary unified rating (same value as ratings.overall). */
      rating: Math.round(overall.rating),
      ratings: {
        bullet: Math.round(ratings.bullet.rating),
        blitz: Math.round(ratings.blitz.rating),
        rapid: Math.round(ratings.rapid.rating),
        classical: Math.round(ratings.classical.rating),
        overall: Math.round(overall.rating),
      },
      overallGames: overall.games,
      overallWins: overall.wins,
      overallDraws: overall.draws,
      overallLosses: overall.losses,
    };
  }

  function bearerToken(request: Request): string | null {
    const header = request.headers.get('Authorization');
    if (!header) return null;
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    return match ? match[1]!.trim() : null;
  }

  async function authUser(
    store: Store,
    request: Request,
    now: number,
  ): Promise<UserRecord | null> {
    const token = bearerToken(request);
    if (!token) return null;
    return store.getUserByTokenHash(await hashToken(token), now);
  }

  async function issueToken(
    store: Store,
    userId: string,
    kind: 'guest' | 'refresh',
    now: number,
  ): Promise<string> {
    const token = generateToken();
    await store.createSession(
      userId,
      kind,
      await hashToken(token),
      kind === 'refresh' ? now + GOOGLE_SESSION_MS : null,
    );
    return token;
  }

  function tableShape(detail: TableDetailRecord, callerId?: string | null): Record<string, unknown> {
    const yourSeat = callerId
      ? (detail.whiteId === callerId ? 'white' : detail.blackId === callerId ? 'black' : null)
      : null;
    return {
      code: detail.code,
      state: detail.state,
      rated: detail.rated,
      visibility: detail.visibility,
      timeControl: {
        initialMs: detail.initialMs,
        incrementMs: detail.incrementMs,
        category: detail.category,
      },
      host: detail.host
        ? {
            id: detail.host.id,
            name: detail.host.name,
            country: detail.host.country,
            rating: detail.host.rating,
            isGuest: detail.host.isGuest,
          }
        : null,
      seats: { white: detail.whiteId !== null, black: detail.blackId !== null },
      ...(callerId ? { yourSeat } : {}),
      spectators: detail.spectators,
      createdAt: detail.createdAt,
    };
  }

  type TimeControlInput =
    | { ok: true; initialMs: number | null; incrementMs: number; category: TableCategory }
    | { ok: false; code: string };

  function validateTimeControl(
    body: Record<string, unknown>,
    rated: boolean,
    requireTimed: boolean,
  ): TimeControlInput {
    const initialMs = body['initialMs'];
    const incrementMs = body['incrementMs'] ?? 0;
    if (
      typeof incrementMs !== 'number' ||
      !Number.isInteger(incrementMs) ||
      incrementMs < 0 ||
      incrementMs > 60_000
    ) {
      return { ok: false, code: 'invalid_increment' };
    }
    if (initialMs === null || initialMs === undefined) {
      if (requireTimed) return { ok: false, code: 'invalid_time_control' };
      if (rated) return { ok: false, code: 'rated_requires_timed' };
      return { ok: true, initialMs: null, incrementMs: 0, category: 'casual' };
    }
    if (
      typeof initialMs !== 'number' ||
      !Number.isInteger(initialMs) ||
      initialMs < 60_000 ||
      initialMs > 3_600_000
    ) {
      return { ok: false, code: 'invalid_time_control' };
    }
    return {
      ok: true,
      initialMs,
      incrementMs,
      category: classifyTimeControl(initialMs, incrementMs),
    };
  }

  async function createTableRecord(
    store: Store,
    creator: UserRecord,
    input: {
      initialMs: number | null;
      incrementMs: number;
      category: TableCategory;
      rated: boolean;
      visibility: Visibility;
      seat: SeatColor;
      isQuick: boolean;
    },
    now: number,
  ): Promise<TableMetaRecord | null> {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const meta: TableMetaRecord = {
        code: generateTableCode(6),
        creatorId: creator.id,
        hostSeat: input.seat,
        visibility: input.visibility,
        state: 'waiting',
        rated: input.rated,
        initialMs: input.initialMs,
        incrementMs: input.incrementMs,
        category: input.category,
        isQuick: input.isQuick,
        whiteId: input.seat === 'white' ? creator.id : null,
        blackId: input.seat === 'black' ? creator.id : null,
        spectators: 0,
        createdAt: now,
        closedAt: null,
      };
      if (await store.createTable(meta)) return meta;
    }
    return null;
  }

  async function handleFetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();
    const now = nowFn();
    const store = storeFor(env);

    if (method === 'OPTIONS' && pathname.startsWith('/api/')) {
      const origin = allowedOrigin(request, env);
      if (!origin) return new Response(null, { status: 403 });
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': origin,
          'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS',
          'access-control-allow-headers': 'Authorization, Content-Type',
          'access-control-max-age': '86400',
          vary: 'Origin',
        },
      });
    }

    try {
      /* ---------------- health ---------------- */
      if (pathname === '/api/health' && method === 'GET') {
        return json(request, env, {
          ok: true,
          service: 'keshat',
          phase: 2,
          time: now,
          googleConfigured: Boolean(env.GOOGLE_CLIENT_ID),
          googleClientId: env.GOOGLE_CLIENT_ID || null,
        });
      }

      /* ---------------- guest ---------------- */
      if (pathname === '/api/guest' && method === 'POST') {
        const retryAfterMs = rateLimited(`guest:${clientIp(request)}`, now, 3_600_000, 60);
        if (retryAfterMs > 0) return error(request, env, 429, 'rate_limited', { retryAfterMs });
        const parsed = await readBody(request);
        if (!parsed.ok) return error(request, env, parsed.status, parsed.code);
        let name: string | null = null;
        if (parsed.body['name'] !== undefined) {
          name = sanitizeName(parsed.body['name']);
          if (!name) return error(request, env, 400, 'invalid_name');
        }
        const experience = parseExperience(parsed.body);
        if (!experience.ok) return error(request, env, 400, 'invalid_experience');
        // body.country is deliberately ignored: cf is the only source.
        const user: UserRecord = {
          id: crypto.randomUUID(),
          name: name ?? `ضيف ${generateTableCode(4)}`,
          country: cfCountry(request),
          experience: experience.experience,
          isGuest: true,
          email: null,
          googleSub: null,
          avatarUrl: null,
          createdAt: now,
        };
        await store.createUser(user);
        const token = await issueToken(store, user.id, 'guest', now);
        return json(request, env, { token, user: await publicUser(store, user) }, 201);
      }

      /* ---------------- google auth ---------------- */
      if (pathname === '/api/auth/google' && method === 'POST') {
        if (!env.GOOGLE_CLIENT_ID) {
          return error(request, env, 501, 'google_not_configured');
        }
        const retryAfterMs = rateLimited(`google:${clientIp(request)}`, now, 600_000, 30);
        if (retryAfterMs > 0) return error(request, env, 429, 'rate_limited', { retryAfterMs });
        const parsed = await readBody(request);
        if (!parsed.ok) return error(request, env, parsed.status, parsed.code);
        const credential = parsed.body['credential'];
        if (typeof credential !== 'string' || !credential) {
          return error(request, env, 400, 'missing_credential');
        }
        const experience = parseExperience(parsed.body);
        if (!experience.ok) return error(request, env, 400, 'invalid_experience');
        // Optional guest Bearer: claim that guest row in place (below).
        let guestUser: UserRecord | null = null;
        if (bearerToken(request)) {
          guestUser = await authUser(store, request, now);
          if (!guestUser) return error(request, env, 401, 'unauthorized');
        }
        const profile = await verifyGoogleIdToken(
          credential,
          env.GOOGLE_CLIENT_ID,
          opts.googleFetch ?? globalThis.fetch,
          now,
        );
        if (!profile) return error(request, env, 401, 'invalid_google_token');

        const googleName = sanitizeName(profile.name) ?? 'لاعب';
        let user = await store.getUserByGoogleSub(profile.sub);
        let claimed = false;
        let existingAccountConflict = false;
        let previousGuestRating: number | null = null;
        if (user && guestUser?.isGuest && user.id !== guestUser.id) {
          // Existing Google account already exists: keep the guest row intact
          // (no silent data loss) and report the conflict honestly to the UI.
          existingAccountConflict = true;
          const guestOverall = await store.getOverallRating(guestUser.id);
          previousGuestRating = Math.round(guestOverall.rating);
        }
        try {
        if (!user && guestUser?.isGuest) {
          // Claim in place: same id, ratings and history survive; the guest
          // token keeps working as a session for the upgraded account.
          user = await store.claimGuest(guestUser.id, {
            googleSub: profile.sub,
            email: profile.email,
            name: googleName,
            avatarUrl: profile.picture,
          });
          claimed = user !== null;
        }
        if (!user) {
          // Brand-new Google account: the only Google path that seeds.
          user = {
            id: crypto.randomUUID(),
            name: googleName,
            country: cfCountry(request),
            experience: experience.experience,
            isGuest: false,
            email: profile.email,
            googleSub: profile.sub,
            avatarUrl: profile.picture,
            createdAt: now,
          };
          await store.createUser(user);
        }
        } catch (caught) {
          if (caught instanceof Error && /unique|constraint/i.test(caught.message)) {
            return error(request, env, 409, 'email_in_use');
          }
          throw caught;
        }
        // Automatic flag follows cf on every sign-in; rating/experience/
        // history of a claimed or returning account are never touched.
        user = await refreshCountry(store, user, request);
        const token = await issueToken(store, user.id, 'refresh', now);
        return json(request, env, {
          token,
          user: await publicUser(store, user),
          claimed,
          existingAccountConflict,
          previousGuestRating,
        });
      }

      /* ---------------- me ---------------- */
      if (pathname === '/api/me' && (method === 'GET' || method === 'PATCH')) {
        const user = await authUser(store, request, now);
        if (!user) return error(request, env, 401, 'unauthorized');
        if (method === 'GET') {
          const refreshed = await refreshCountry(store, user, request);
          return json(request, env, { user: await publicUser(store, refreshed) });
        }
        const parsed = await readBody(request);
        if (!parsed.ok) return error(request, env, parsed.status, parsed.code);
        // Name is the only client-editable profile field. body.country
        // and body.experience are ignored (automatic flag; seed is
        // creation-only and never resets an existing account).
        const patch: { name?: string; country?: string | null } = {};
        if (parsed.body['name'] !== undefined) {
          const name = sanitizeName(parsed.body['name']);
          if (!name) return error(request, env, 400, 'invalid_name');
          patch.name = name;
        }
        const country = cfCountry(request);
        if (country && country !== user.country) patch.country = country;
        const updated = (await store.updateUserProfile(user.id, patch)) ?? user;
        return json(request, env, { user: await publicUser(store, updated) });
      }

      /* ---------------- session lifecycle ---------------- */
      if (pathname === '/api/logout' && method === 'POST') {
        const token = bearerToken(request);
        if (!token) return error(request, env, 401, 'unauthorized');
        const revoked = await store.revokeSessionByTokenHash(await hashToken(token), now);
        if (!revoked) return error(request, env, 401, 'unauthorized');
        return json(request, env, { ok: true });
      }

      if (pathname === '/api/sessions/revoke-all' && method === 'POST') {
        const user = await authUser(store, request, now);
        if (!user) return error(request, env, 401, 'unauthorized');
        const revoked = await store.revokeAllUserSessions(user.id, now);
        return json(request, env, { ok: true, revoked });
      }

      /* ---------------- moderation reports ---------------- */
      if (pathname === '/api/reports' && method === 'POST') {
        const user = await authUser(store, request, now);
        if (!user) return error(request, env, 401, 'unauthorized');
        const ipRetry = rateLimited(`report-ip:${clientIp(request)}`, now, 600_000, 20);
        const userRetry = rateLimited(`report-u:${user.id}`, now, 600_000, 10);
        const retryAfterMs = Math.max(ipRetry, userRetry);
        if (retryAfterMs > 0) return error(request, env, 429, 'rate_limited', { retryAfterMs });
        const parsed = await readBody(request);
        if (!parsed.ok) return error(request, env, parsed.status, parsed.code);
        const category = parsed.body['category'];
        if (typeof category !== 'string' || !REPORT_CATEGORIES.has(category)) {
          return error(request, env, 400, 'invalid_category');
        }
        const reportedId = typeof parsed.body['reportedId'] === 'string' && parsed.body['reportedId'].trim()
          ? parsed.body['reportedId'].trim().slice(0, 80)
          : null;
        if (reportedId === user.id) {
          return error(request, env, 400, 'cannot_report_self');
        }
        const tableCode = typeof parsed.body['tableCode'] === 'string' && /^[A-Za-z0-9-]{1,16}$/.test(parsed.body['tableCode'].trim())
          ? parsed.body['tableCode'].trim().toUpperCase()
          : null;
        const gameId = typeof parsed.body['gameId'] === 'string' && parsed.body['gameId'].trim()
          ? parsed.body['gameId'].trim().slice(0, 80)
          : null;
        const rawDetail = parsed.body['detail'];
        let detail: string | null = null;
        if (rawDetail !== undefined && rawDetail !== null) {
          if (typeof rawDetail !== 'string') return error(request, env, 400, 'invalid_detail');
          const cleaned = rawDetail.replace(/[\u0000-\u001F\u007F]/g, '').trim();
          if ([...cleaned].length > MAX_REPORT_DETAIL_CHARS) {
            return error(request, env, 400, 'detail_too_long');
          }
          detail = cleaned || null;
        }
        // FK guard: unknown reported/game ids become null instead of failing
        // the insert on D1 foreign keys (report itself is still recorded).
        const safeReportedId = reportedId && (await store.getUserById(reportedId)) ? reportedId : null;
        const safeGameId = gameId && (await store.getGame(gameId)) ? gameId : null;
        const id = crypto.randomUUID();
        await store.createReport({
          id,
          reporterId: user.id,
          reportedId: safeReportedId,
          gameId: safeGameId,
          tableCode,
          category: category as 'cheating' | 'abuse' | 'spam' | 'other',
          detail,
          createdAt: now,
        });
        return json(request, env, { ok: true, id }, 201);
      }

      /* ---------------- authenticated game history ---------------- */
      if (pathname === '/api/games' && method === 'GET') {
        const user = await authUser(store, request, now);
        if (!user) return error(request, env, 401, 'unauthorized');
        const limitRaw = Number(url.searchParams.get('limit') ?? 20);
        const offsetRaw = Number(url.searchParams.get('offset') ?? 0);
        const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 50) : 20;
        const offset = Number.isInteger(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;
        const games = await store.listUserGames(user.id, limit, offset);
        return json(request, env, { games, limit, offset });
      }

      const gameMatch = /^\/api\/games\/([A-Za-z0-9_-]{1,80})$/.exec(pathname);
      if (gameMatch && method === 'GET') {
        const user = await authUser(store, request, now);
        if (!user) return error(request, env, 401, 'unauthorized');
        const game = await store.getGame(gameMatch[1]!);
        if (!game) return error(request, env, 404, 'game_not_found');
        if (game.whiteId !== user.id && game.blackId !== user.id) {
          return error(request, env, 403, 'forbidden');
        }
        return json(request, env, { game });
      }

      /* ---------------- tables: create / lobby ---------------- */
      if (pathname === '/api/tables' && method === 'POST') {
        const user = await authUser(store, request, now);
        if (!user) return error(request, env, 401, 'unauthorized');
        const ipRetry = rateLimited(`table:${clientIp(request)}`, now, 600_000, 60);
        const userRetry = rateLimited(`table-u:${user.id}`, now, 600_000, 20);
        const retryAfterMs = Math.max(ipRetry, userRetry);
        if (retryAfterMs > 0) return error(request, env, 429, 'rate_limited', { retryAfterMs });
        const parsed = await readBody(request);
        if (!parsed.ok) return error(request, env, parsed.status, parsed.code);
        const body = parsed.body;
        const rated = body['rated'] === undefined ? true : body['rated'];
        const visibility = body['visibility'] === undefined ? 'private' : body['visibility'];
        const seatInput = body['seat'] === undefined ? 'random' : body['seat'];
        if (typeof rated !== 'boolean') return error(request, env, 400, 'invalid_rated');
        if (visibility !== 'public' && visibility !== 'private') {
          return error(request, env, 400, 'invalid_visibility');
        }
        if (seatInput !== 'white' && seatInput !== 'black' && seatInput !== 'random') {
          return error(request, env, 400, 'invalid_seat');
        }
        const tc = validateTimeControl(body, rated, false);
        if (!tc.ok) return error(request, env, 400, tc.code);
        const seat: SeatColor = seatInput === 'random' ? randomSeat() : seatInput;
        const meta = await createTableRecord(
          store,
          user,
          { ...tc, rated, visibility, seat, isQuick: false },
          now,
        );
        if (!meta) return error(request, env, 500, 'code_generation_failed');
        const detail = await store.getTableDetail(meta.code);
        return json(
          request,
          env,
          { code: meta.code, table: { ...tableShape(detail!, user.id), seat } },
          201,
        );
      }

      if (pathname === '/api/tables' && method === 'GET') {
        const tables = await store.listPublicTables(100);
        return json(request, env, { tables: tables.map((t) => tableShape(t)) });
      }

      /* ---------------- quickmatch ---------------- */
      if (pathname === '/api/quickmatch' && method === 'POST') {
        const user = await authUser(store, request, now);
        if (!user) return error(request, env, 401, 'unauthorized');
        const retryAfterMs = rateLimited(`quick:${clientIp(request)}`, now, 600_000, 120);
        if (retryAfterMs > 0) return error(request, env, 429, 'rate_limited', { retryAfterMs });
        const parsed = await readBody(request);
        if (!parsed.ok) return error(request, env, parsed.status, parsed.code);
        const rated = parsed.body['rated'] === undefined ? true : parsed.body['rated'];
        if (typeof rated !== 'boolean') return error(request, env, 400, 'invalid_rated');
        const tc = validateTimeControl(parsed.body, rated, true);
        if (!tc.ok || tc.initialMs === null) return error(request, env, 400, 'invalid_time_control');

        for (let attempt = 0; attempt < 5; attempt += 1) {
          const candidate = await store.findQuickMatch({
            initialMs: tc.initialMs,
            incrementMs: tc.incrementMs,
            rated,
            excludeUserId: user.id,
            // A host who queued >10min ago has probably wandered off;
            // matching into their empty table would strand the claimer.
            createdAfter: now - 10 * 60_000,
          });
          if (!candidate) break;
          const opposite: SeatColor = candidate.hostSeat === 'white' ? 'black' : 'white';
          const seat: SeatColor =
            (opposite === 'white' ? candidate.whiteId : candidate.blackId) === null
              ? opposite
              : candidate.whiteId === null
                ? 'white'
                : 'black';
          if (await store.claimTableSeat(candidate.code, user.id, seat)) {
            const detail = await store.getTableDetail(candidate.code);
            return json(request, env, {
              code: candidate.code,
              matched: true,
              seat,
              table: tableShape(detail!, user.id),
            });
          }
          // Lost the claim race; try the next oldest candidate.
        }

        const seat = randomSeat();
        const meta = await createTableRecord(
          store,
          user,
          { ...tc, rated, visibility: 'public', seat, isQuick: true },
          now,
        );
        if (!meta) return error(request, env, 500, 'code_generation_failed');
        const detail = await store.getTableDetail(meta.code);
        return json(request, env, {
          code: meta.code,
          matched: false,
          seat,
          table: tableShape(detail!, user.id),
        });
      }

      /* ---------------- table detail / ws-ticket / websocket ---------------- */
      const tableMatch = /^\/api\/tables\/([A-Za-z0-9-]+)(\/ws-ticket|\/ws)?$/.exec(pathname);
      if (tableMatch) {
        const code = tableMatch[1]!.toUpperCase();
        const sub = tableMatch[2] ?? '';

        if (!sub && method === 'GET') {
          const detail = await store.getTableDetail(code);
          if (!detail) return error(request, env, 404, 'table_not_found');
          const caller = await authUser(store, request, now);
          return json(request, env, { table: tableShape(detail, caller?.id ?? null) });
        }

        if (sub === '/ws-ticket' && method === 'POST') {
          const user = await authUser(store, request, now);
          if (!user) return error(request, env, 401, 'unauthorized');
          const ipRetry = rateLimited(`wstk-ip:${clientIp(request)}`, now, 60_000, 60);
          const userRetry = rateLimited(`wstk-u:${user.id}`, now, 60_000, 30);
          const retryAfterMs = Math.max(ipRetry, userRetry);
          if (retryAfterMs > 0) return error(request, env, 429, 'rate_limited', { retryAfterMs });
          const parsed = await readBody(request);
          if (!parsed.ok) return error(request, env, parsed.status, parsed.code);
          const seatParam = parsed.body['seat'] ?? 'spectator';
          if (seatParam !== 'white' && seatParam !== 'black' && seatParam !== 'spectator') {
            return error(request, env, 400, 'invalid_seat');
          }
          const table = await store.getTable(code);
          if (!table) return error(request, env, 404, 'table_not_found');
          if (table.state === 'closed') return error(request, env, 410, 'table_closed');
          const ticket = generateToken();
          const expiresAt = now + WS_TICKET_TTL_MS;
          await store.createWsTicket({
            tokenHash: await hashToken(ticket),
            userId: user.id,
            tableCode: code,
            seat: seatParam,
            expiresAt,
            createdAt: now,
          });
          return json(request, env, { ticket, expiresAt }, 201);
        }

        if (sub === '/ws' && method === 'GET') {
          if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
            return error(request, env, 426, 'expected_websocket_upgrade');
          }
          // Reject cross-origin browser WebSocket upgrades.
          if (request.headers.get('Origin') && !allowedOrigin(request, env)) {
            return error(request, env, 403, 'invalid_origin');
          }
          const wsIpRetry = rateLimited(`ws-ip:${clientIp(request)}`, now, 60_000, 60);
          if (wsIpRetry > 0) return error(request, env, 429, 'rate_limited', { retryAfterMs: wsIpRetry });

          const version = url.searchParams.get('v');
          if (version !== null && version !== '1') {
            return error(request, env, 400, 'unsupported_version');
          }
          const seatParam = url.searchParams.get('seat') ?? 'spectator';
          if (seatParam !== 'white' && seatParam !== 'black' && seatParam !== 'spectator') {
            return error(request, env, 400, 'invalid_seat');
          }
          // Reject long-lived session tokens in WebSocket URLs.
          if (url.searchParams.has('token')) {
            return error(request, env, 400, 'use_ws_ticket');
          }
          const roomMeta = await store.getRoomMeta(code);
          if (!roomMeta) return error(request, env, 404, 'table_not_found');
          if (roomMeta.state === 'closed') return error(request, env, 410, 'table_closed');

          const ticket = url.searchParams.get('ticket');
          const bearer = bearerToken(request);
          let user: UserRecord | null = null;
          if (ticket) {
            user = await store.consumeWsTicket(await hashToken(ticket), code, seatParam, now);
            if (!user) return error(request, env, 401, 'invalid_ws_ticket');
          } else if (bearer) {
            user = await store.getUserByTokenHash(await hashToken(bearer), now);
            if (!user) return error(request, env, 401, 'unauthorized');
          }
          if (!user && seatParam !== 'spectator') {
            return error(request, env, 401, 'unauthorized');
          }
          if (!user && roomMeta.visibility !== 'public') {
            return error(request, env, 403, 'unauthorized');
          }
          if (!env.TABLE_DO) {
            return error(request, env, 501, 'table_do_not_configured');
          }

          // Seat identity rating is the unified overall rating,
          // server-authoritative, whatever the table's time control.
          let rating = 1500;
          if (user) {
            rating = Math.round((await store.getOverallRating(user.id)).rating);
          }

          const headers = new Headers(request.headers);
          headers.delete('Authorization');
          headers.delete('Cookie');
          headers.set('X-Keshat-Table-Code', code);
          headers.set(
            'X-Keshat-Table-Meta',
            encodeURIComponent(JSON.stringify(roomMeta)),
          );
          headers.set('X-Keshat-User-Id', user?.id ?? `anon:${crypto.randomUUID()}`);
          headers.set('X-Keshat-User-Name', encodeURIComponent(user?.name ?? 'مشاهد'));
          headers.set('X-Keshat-User-Country', user?.country ?? '');
          headers.set('X-Keshat-User-Avatar', encodeURIComponent(user?.avatarUrl ?? ''));
          headers.set('X-Keshat-User-Rating', String(rating));
          headers.set('X-Keshat-Is-Guest', user ? (user.isGuest ? '1' : '0') : '1');
          headers.set('X-Keshat-Authenticated', user ? '1' : '0');
          headers.set('X-Keshat-Seat', seatParam);
          const lastSeenSeq = url.searchParams.get('lastSeenSeq');
          if (lastSeenSeq && /^\d+$/.test(lastSeenSeq)) {
            headers.set('X-Keshat-Last-Seen-Seq', lastSeenSeq);
          }
          const forwarded = new Request(request.url, { method: 'GET', headers });
          const stub = env.TABLE_DO.get(env.TABLE_DO.idFromName(code));
          return stub.fetch(forwarded);
        }
      }

      if (pathname.startsWith('/api/')) {
        return error(request, env, 404, 'not_found');
      }
      // Non-API: static PWA via Workers Static Assets (one-origin deploy,
      // see wrangler.toml + docs/DEPLOY.md). Without the binding (tests,
      // API-only dev) this is an honest 404.
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return error(request, env, 404, 'not_found');
    } catch (caught) {
      console.error('keshat worker error', caught);
      return error(request, env, 500, 'server_error');
    }
  }

  return { fetch: handleFetch };
}

export default createWorker();
