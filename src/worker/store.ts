/**
 * Persistence layer for the Keshat backend.
 *
 * Two implementations of one interface:
 *  - {@link MemoryStore}: tests + local dev (Worker uses it when no D1
 *    binding exists). Process-local; data dies with the isolate.
 *  - {@link D1Store}: production SQL against db/schema.sql.
 *
 * Live per-table state is NOT here — that lives in the TableRoom / DO
 * storage. This store holds users, sessions (token HASHES only), ratings,
 * the tables_meta lobby directory, and finished games (written once).
 */
import {
  createCategoryRatings,
  ensureCategoryRatings,
  initialRatingForExperience,
  isExperienceLevel,
  type CategoryRatings,
  type ExperienceLevel,
  type Rating,
  type TimeControlCategory,
} from '../shared/index';
import type { D1Database } from './cf-types';

export type TableState = 'waiting' | 'playing' | 'finished' | 'closed';
export type Visibility = 'public' | 'private';
export type SeatColor = 'white' | 'black';
/** Lobby category: shared rating categories plus untimed casual. */
export type TableCategory = TimeControlCategory | 'casual';
/** Stored rating key: time-control category or unified online rating. */
export type RatingKey = TimeControlCategory | 'overall';

export interface UserRecord {
  id: string;
  name: string;
  /** Automatic flag: derived server-side from request.cf.country only. */
  country: string | null;
  /**
   * Self-declared level chosen at creation; seeds the initial rating.
   * Null for legacy accounts created before levels existed. Optional in
   * the type for older callers/fixtures; stores always normalize to null.
   * Never changed after creation (claiming a guest preserves it).
   */
  experience?: ExperienceLevel | null;
  isGuest: boolean;
  email: string | null;
  googleSub: string | null;
  avatarUrl: string | null;
  createdAt: number;
}

/** A rating row plus win/draw/loss tallies (D1 ratings table). */
export interface RatingDetail extends Rating {
  wins: number;
  draws: number;
  losses: number;
}

export interface TableMetaRecord {
  code: string;
  creatorId: string | null;
  hostSeat: SeatColor;
  visibility: Visibility;
  state: TableState;
  rated: boolean;
  /** null = untimed casual. */
  initialMs: number | null;
  incrementMs: number;
  category: TableCategory;
  isQuick: boolean;
  whiteId: string | null;
  blackId: string | null;
  spectators: number;
  createdAt: number;
  closedAt: number | null;
}

/** Public identity of a seat/host as the lobby and room need it. */
export interface IdentityRecord {
  id: string;
  name: string;
  country: string | null;
  isGuest: boolean;
  /** Rounded UNIFIED overall rating (the primary displayed rating). */
  rating: number;
}

/** Table meta enriched for lobby listing / GET /api/tables/:code. */
export interface TableDetailRecord extends TableMetaRecord {
  host: IdentityRecord | null;
}

/** Table meta enriched with seat identities — what a TableRoom boots from. */
export interface RoomMetaRecord extends TableMetaRecord {
  white: IdentityRecord | null;
  black: IdentityRecord | null;
}

export interface GameRecord {
  id: string;
  tableCode: string;
  whiteId: string | null;
  blackId: string | null;
  category: TableCategory;
  initialMs: number | null;
  incrementMs: number;
  /** Effective rated flag (false when ply<2 suppressed rating, see room). */
  rated: boolean;
  result: '1-0' | '0-1' | '1/2-1/2' | '*';
  reason: string;
  pgn: string;
  finalFen: string | null;
  plyCount: number;
  whiteRatingBefore: number | null;
  whiteRatingAfter: number | null;
  blackRatingBefore: number | null;
  blackRatingAfter: number | null;
  startedAt: number;
  endedAt: number;
}

export interface QuickMatchQuery {
  initialMs: number;
  incrementMs: number;
  rated: boolean;
  excludeUserId: string;
  /** Only match tables created at/after this time (stale-host guard). */
  createdAfter?: number;
}

export interface WsTicketRecord {
  tokenHash: string;
  userId: string;
  tableCode: string;
  seat: SeatColor | 'spectator';
  expiresAt: number;
  createdAt: number;
}

export interface ReportRecord {
  id: string;
  reporterId: string;
  reportedId: string | null;
  gameId: string | null;
  tableCode: string | null;
  category: 'cheating' | 'abuse' | 'spam' | 'other';
  detail: string | null;
  createdAt: number;
}

export interface Store {
  createUser(user: UserRecord): Promise<void>;
  getUserById(id: string): Promise<UserRecord | null>;
  getUserByGoogleSub(sub: string): Promise<UserRecord | null>;
  updateUserProfile(
    id: string,
    patch: { name?: string; country?: string | null },
  ): Promise<UserRecord | null>;
  /**
   * Claim a guest row in place for a Google identity. Same id; experience,
   * ratings and game history are untouched (never re-seeded/reset).
   */
  claimGuest(
    id: string,
    google: { googleSub: string; email: string | null; name: string; avatarUrl: string | null },
  ): Promise<UserRecord | null>;

  createSession(
    userId: string,
    kind: 'guest' | 'refresh',
    tokenHash: string,
    expiresAt: number | null,
  ): Promise<void>;
  /** Resolve a session token hash to its user; null if unknown/expired/revoked. */
  getUserByTokenHash(tokenHash: string, nowMs: number): Promise<UserRecord | null>;
  revokeSessionByTokenHash(tokenHash: string, nowMs: number): Promise<boolean>;
  revokeAllUserSessions(userId: string, nowMs: number): Promise<number>;

  createWsTicket(ticket: WsTicketRecord): Promise<void>;
  /**
   * Atomically consume a single-use WS ticket bound to tableCode and seat.
   * Returns the owning user if valid and unconsumed, otherwise null.
   */
  consumeWsTicket(
    tokenHash: string,
    tableCode: string,
    seat: SeatColor | 'spectator',
    nowMs: number,
  ): Promise<UserRecord | null>;

  createReport(report: ReportRecord): Promise<void>;

  getRatings(userId: string): Promise<CategoryRatings>;
  getRatingDetail(userId: string, category: RatingKey): Promise<RatingDetail>;
  getOverallRating(userId: string): Promise<RatingDetail>;

  /** Insert table meta; returns false on join-code collision (retry). */
  createTable(meta: TableMetaRecord): Promise<boolean>;
  getTable(code: string): Promise<TableMetaRecord | null>;
  getTableDetail(code: string): Promise<TableDetailRecord | null>;
  getRoomMeta(code: string): Promise<RoomMetaRecord | null>;
  listPublicTables(limit: number): Promise<TableDetailRecord[]>;
  /** Oldest public waiting quick table with a free seat not held by caller. */
  findQuickMatch(query: QuickMatchQuery): Promise<TableMetaRecord | null>;
  /**
   * Atomically reserve a free seat (quickmatch claim). False if the seat was
   * taken / table no longer waiting — caller tries the next candidate.
   */
  claimTableSeat(code: string, userId: string, seat: SeatColor): Promise<boolean>;
  updateTableMeta(
    code: string,
    patch: Partial<Pick<TableMetaRecord, 'state' | 'whiteId' | 'blackId' | 'spectators' | 'closedAt'>>,
  ): Promise<void>;

  /**
   * Persist a finished game once, together with both players' new rating
   * rows when rated. Throws on duplicate game id so a retry can never
   * double-apply ratings (D1 batch is transactional).
   */
  applyGameResult(
    game: GameRecord,
    whiteRating: RatingDetail | null,
    blackRating: RatingDetail | null,
    overallUpdate?: { white: RatingDetail | null; black: RatingDetail | null },
  ): Promise<void>;
  getGame(id: string): Promise<GameRecord | null>;
  listUserGames(userId: string, limit: number, offset: number): Promise<GameRecord[]>;
}

const CATEGORIES: TimeControlCategory[] = ['bullet', 'blitz', 'rapid', 'classical'];
const ALL_RATING_KEYS: RatingKey[] = [...CATEGORIES, 'overall'];

function defaultDetail(seed = 1500): RatingDetail {
  return { rating: seed, rd: 350, volatility: 0.06, games: 0, wins: 0, draws: 0, losses: 0 };
}

/** Normalize an untrusted/legacy experience value to a level or null. */
function normalizeExperience(raw: unknown): ExperienceLevel | null {
  return isExperienceLevel(raw) ? raw : null;
}

/* ------------------------------------------------------------------ */
/* MemoryStore                                                         */
/* ------------------------------------------------------------------ */

interface SessionRow {
  userId: string;
  kind: 'guest' | 'refresh';
  expiresAt: number | null;
  revokedAt: number | null;
}

export class MemoryStore implements Store {
  readonly users = new Map<string, UserRecord>();
  readonly sessions = new Map<string, SessionRow>(); // tokenHash -> row
  readonly wsTickets = new Map<string, WsTicketRecord & { usedAt: number | null }>();
  readonly reports: ReportRecord[] = [];
  readonly ratings = new Map<string, Record<RatingKey, RatingDetail>>();
  readonly tables = new Map<string, TableMetaRecord>();
  readonly games = new Map<string, GameRecord>();

  async createUser(user: UserRecord): Promise<void> {
    // Existing users are NEVER reset: a duplicate create is a no-op here
    // (D1 rejects it on the primary key), ratings/history survive.
    if (this.users.has(user.id)) return;
    const experience = normalizeExperience(user.experience);
    this.users.set(user.id, { ...user, experience });
    // Overall is primary; category rows seed at the SAME initial value.
    const fresh = createCategoryRatings(experience);
    this.ratings.set(user.id, {
      bullet: { ...fresh.bullet, wins: 0, draws: 0, losses: 0 },
      blitz: { ...fresh.blitz, wins: 0, draws: 0, losses: 0 },
      rapid: { ...fresh.rapid, wins: 0, draws: 0, losses: 0 },
      classical: { ...fresh.classical, wins: 0, draws: 0, losses: 0 },
      overall: defaultDetail(initialRatingForExperience(experience)),
    });
  }

  async getUserById(id: string): Promise<UserRecord | null> {
    const user = this.users.get(id);
    return user ? { ...user } : null;
  }

  async getUserByGoogleSub(sub: string): Promise<UserRecord | null> {
    for (const user of this.users.values()) {
      if (user.googleSub === sub) return { ...user };
    }
    return null;
  }

  async updateUserProfile(
    id: string,
    patch: { name?: string; country?: string | null },
  ): Promise<UserRecord | null> {
    const user = this.users.get(id);
    if (!user) return null;
    if (patch.name !== undefined) user.name = patch.name;
    if (patch.country !== undefined) user.country = patch.country;
    return { ...user };
  }

  async claimGuest(
    id: string,
    google: { googleSub: string; email: string | null; name: string; avatarUrl: string | null },
  ): Promise<UserRecord | null> {
    const user = this.users.get(id);
    if (!user || !user.isGuest) return null;
    user.googleSub = google.googleSub;
    user.email = google.email;
    user.name = google.name;
    user.avatarUrl = google.avatarUrl;
    user.isGuest = false;
    return { ...user };
  }

  async createSession(
    userId: string,
    kind: 'guest' | 'refresh',
    tokenHash: string,
    expiresAt: number | null,
  ): Promise<void> {
    this.sessions.set(tokenHash, { userId, kind, expiresAt, revokedAt: null });
  }

  async getUserByTokenHash(tokenHash: string, nowMs: number): Promise<UserRecord | null> {
    const session = this.sessions.get(tokenHash);
    if (!session || session.revokedAt !== null) return null;
    if (session.expiresAt !== null && session.expiresAt <= nowMs) return null;
    return this.getUserById(session.userId);
  }

  async revokeSessionByTokenHash(tokenHash: string, nowMs: number): Promise<boolean> {
    const session = this.sessions.get(tokenHash);
    if (!session || session.revokedAt !== null) return false;
    session.revokedAt = nowMs;
    return true;
  }

  async revokeAllUserSessions(userId: string, nowMs: number): Promise<number> {
    let count = 0;
    for (const session of this.sessions.values()) {
      if (session.userId === userId && session.revokedAt === null) {
        session.revokedAt = nowMs;
        count += 1;
      }
    }
    return count;
  }

  async createWsTicket(ticket: WsTicketRecord): Promise<void> {
    this.wsTickets.set(ticket.tokenHash, { ...ticket, usedAt: null });
    if (this.wsTickets.size > 5000) {
      const now = ticket.createdAt;
      for (const [k, v] of this.wsTickets) {
        if (v.expiresAt <= now || v.usedAt !== null) this.wsTickets.delete(k);
      }
    }
  }

  async consumeWsTicket(
    tokenHash: string,
    tableCode: string,
    seat: SeatColor | 'spectator',
    nowMs: number,
  ): Promise<UserRecord | null> {
    const ticket = this.wsTickets.get(tokenHash);
    if (!ticket) return null;
    if (ticket.usedAt !== null || ticket.expiresAt <= nowMs) return null;
    if (ticket.tableCode !== tableCode || ticket.seat !== seat) return null;
    ticket.usedAt = nowMs;
    return this.getUserById(ticket.userId);
  }

  async createReport(report: ReportRecord): Promise<void> {
    this.reports.push({ ...report });
  }

  async getRatings(userId: string): Promise<CategoryRatings> {
    const rows = this.ratings.get(userId);
    if (!rows) return createCategoryRatings();
    return ensureCategoryRatings(rows);
  }

  async getRatingDetail(userId: string, category: RatingKey): Promise<RatingDetail> {
    return { ...(this.ratings.get(userId)?.[category] ?? defaultDetail()) };
  }

  async getOverallRating(userId: string): Promise<RatingDetail> {
    return this.getRatingDetail(userId, 'overall');
  }

  async createTable(meta: TableMetaRecord): Promise<boolean> {
    if (this.tables.has(meta.code)) return false;
    this.tables.set(meta.code, { ...meta });
    return true;
  }

  async getTable(code: string): Promise<TableMetaRecord | null> {
    const table = this.tables.get(code);
    return table ? { ...table } : null;
  }

  private identity(userId: string | null): IdentityRecord | null {
    if (!userId) return null;
    const user = this.users.get(userId);
    if (!user) return null;
    // Seat/host identity always shows the unified overall rating.
    const detail = this.ratings.get(userId)?.overall;
    return {
      id: user.id,
      name: user.name,
      country: user.country,
      isGuest: user.isGuest,
      rating: Math.round(detail?.rating ?? 1500),
    };
  }

  async getTableDetail(code: string): Promise<TableDetailRecord | null> {
    const table = await this.getTable(code);
    if (!table) return null;
    return { ...table, host: this.identity(table.creatorId) };
  }

  async getRoomMeta(code: string): Promise<RoomMetaRecord | null> {
    const table = await this.getTable(code);
    if (!table) return null;
    return {
      ...table,
      white: this.identity(table.whiteId),
      black: this.identity(table.blackId),
    };
  }

  async listPublicTables(limit: number): Promise<TableDetailRecord[]> {
    return [...this.tables.values()]
      .filter((t) => t.visibility === 'public' && (t.state === 'waiting' || t.state === 'playing'))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit)
      .map((t) => ({ ...t, host: this.identity(t.creatorId) }));
  }

  async findQuickMatch(query: QuickMatchQuery): Promise<TableMetaRecord | null> {
    const candidates = [...this.tables.values()]
      .filter(
        (t) =>
          t.isQuick &&
          t.visibility === 'public' &&
          t.state === 'waiting' &&
          t.initialMs === query.initialMs &&
          t.incrementMs === query.incrementMs &&
          t.rated === query.rated &&
          (query.createdAfter === undefined || t.createdAt >= query.createdAfter) &&
          t.creatorId !== query.excludeUserId &&
          t.whiteId !== query.excludeUserId &&
          t.blackId !== query.excludeUserId &&
          (t.whiteId === null || t.blackId === null),
      )
      .sort((a, b) => a.createdAt - b.createdAt);
    return candidates[0] ? { ...candidates[0] } : null;
  }

  async claimTableSeat(code: string, userId: string, seat: SeatColor): Promise<boolean> {
    const table = this.tables.get(code);
    if (!table || table.state !== 'waiting') return false;
    const key = seat === 'white' ? 'whiteId' : 'blackId';
    if (table[key] !== null) return false;
    table[key] = userId;
    return true;
  }

  async updateTableMeta(
    code: string,
    patch: Partial<Pick<TableMetaRecord, 'state' | 'whiteId' | 'blackId' | 'spectators' | 'closedAt'>>,
  ): Promise<void> {
    const table = this.tables.get(code);
    if (table) Object.assign(table, patch);
  }

  async applyGameResult(
    game: GameRecord,
    whiteRating: RatingDetail | null,
    blackRating: RatingDetail | null,
    overallUpdate?: { white: RatingDetail | null; black: RatingDetail | null },
  ): Promise<void> {
    if (this.games.has(game.id)) throw new Error(`duplicate game ${game.id}`);
    this.games.set(game.id, { ...game });
    if (game.category !== 'casual') {
      const category = game.category;
      if (whiteRating && game.whiteId) {
        const rows = this.ratings.get(game.whiteId);
        if (rows) rows[category] = { ...whiteRating };
      }
      if (blackRating && game.blackId) {
        const rows = this.ratings.get(game.blackId);
        if (rows) rows[category] = { ...blackRating };
      }
      if (overallUpdate?.white && game.whiteId) {
        const rows = this.ratings.get(game.whiteId);
        if (rows) rows.overall = { ...overallUpdate.white };
      }
      if (overallUpdate?.black && game.blackId) {
        const rows = this.ratings.get(game.blackId);
        if (rows) rows.overall = { ...overallUpdate.black };
      }
    }
  }

  async getGame(id: string): Promise<GameRecord | null> {
    const game = this.games.get(id);
    return game ? { ...game } : null;
  }

  async listUserGames(userId: string, limit: number, offset: number): Promise<GameRecord[]> {
    return [...this.games.values()]
      .filter((g) => g.whiteId === userId || g.blackId === userId)
      .sort((a, b) => b.endedAt - a.endedAt)
      .slice(offset, offset + limit)
      .map((g) => ({ ...g }));
  }
}

/* ------------------------------------------------------------------ */
/* D1Store                                                             */
/* ------------------------------------------------------------------ */

type Row = Record<string, unknown>;

function str(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === 'string' ? value : null;
}
function num(row: Row, key: string): number | null {
  const value = row[key];
  return typeof value === 'number' ? value : null;
}

function rowToUser(row: Row): UserRecord {
  return {
    id: str(row, 'id') ?? '',
    name: str(row, 'display_name') ?? '',
    country: str(row, 'country_code'),
    // Column may be absent pre-migration; normalizeExperience -> null.
    experience: normalizeExperience(str(row, 'experience')),
    isGuest: num(row, 'is_guest') === 1,
    email: str(row, 'email'),
    googleSub: str(row, 'google_sub'),
    avatarUrl: str(row, 'avatar_url'),
    createdAt: num(row, 'created_at') ?? 0,
  };
}

function rowToTable(row: Row): TableMetaRecord {
  return {
    code: str(row, 'join_code') ?? str(row, 'id') ?? '',
    creatorId: str(row, 'creator_id'),
    hostSeat: str(row, 'host_seat') === 'black' ? 'black' : 'white',
    visibility: str(row, 'visibility') === 'public' ? 'public' : 'private',
    state: (str(row, 'state') as TableState) ?? 'waiting',
    rated: num(row, 'rated') === 1,
    initialMs: num(row, 'initial_ms'),
    incrementMs: num(row, 'increment_ms') ?? 0,
    category: (str(row, 'category') as TableCategory) ?? 'blitz',
    isQuick: num(row, 'is_quick') === 1,
    whiteId: str(row, 'white_id'),
    blackId: str(row, 'black_id'),
    spectators: num(row, 'spectator_count') ?? 0,
    createdAt: num(row, 'created_at') ?? 0,
    closedAt: num(row, 'closed_at'),
  };
}

function rowToIdentity(row: Row, prefix: string): IdentityRecord | null {
  const id = str(row, `${prefix}_id`);
  if (!id) return null;
  return {
    id,
    name: str(row, `${prefix}_name`) ?? '',
    country: str(row, `${prefix}_country`),
    isGuest: num(row, `${prefix}_is_guest`) === 1,
    rating: Math.round(num(row, `${prefix}_rating`) ?? 1500),
  };
}

const TABLE_SELECT = `
  SELECT t.*,
    h.id AS host_id, h.display_name AS host_name, h.country_code AS host_country,
    h.is_guest AS host_is_guest, hr.rating AS host_rating,
    w.id AS w_id, w.display_name AS w_name, w.country_code AS w_country,
    w.is_guest AS w_is_guest, wr.rating AS w_rating,
    b.id AS b_id, b.display_name AS b_name, b.country_code AS b_country,
    b.is_guest AS b_is_guest, br.rating AS b_rating
  FROM tables_meta t
  LEFT JOIN users h ON h.id = t.creator_id
  LEFT JOIN ratings hr ON hr.user_id = t.creator_id AND hr.category = 'overall'
  LEFT JOIN users w ON w.id = t.white_id
  LEFT JOIN ratings wr ON wr.user_id = t.white_id AND wr.category = 'overall'
  LEFT JOIN users b ON b.id = t.black_id
  LEFT JOIN ratings br ON br.user_id = t.black_id AND br.category = 'overall'`;

export class D1Store implements Store {
  constructor(private readonly db: D1Database) {}

  async createUser(user: UserRecord): Promise<void> {
    const experience = normalizeExperience(user.experience);
    // Overall primary; every category row seeds at the same initial value.
    const seed = initialRatingForExperience(experience);
    const ratingStatements = ALL_RATING_KEYS.map((category) =>
      this.db
        .prepare(
          `INSERT INTO ratings (user_id, category, rating, rd, volatility, games, wins, draws, losses, updated_at)
           VALUES (?, ?, ?, 350, 0.06, 0, 0, 0, 0, ?)`,
        )
        .bind(user.id, category, seed, user.createdAt),
    );
    try {
      await this.db.batch([
        this.db
          .prepare(
            `INSERT INTO users (id, display_name, email, google_sub, is_guest, avatar_url, country_code, experience, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            user.id,
            user.name,
            user.email,
            user.googleSub,
            user.isGuest ? 1 : 0,
            user.avatarUrl,
            user.country,
            experience,
            user.createdAt,
          ),
        ...ratingStatements,
      ]);
    } catch (error) {
      // Pre-migration database (experience column not added yet, see
      // db/schema.sql): retry without the column so account creation
      // never breaks on deploy ordering. Rating seeding still applies;
      // only the level label waits for the ALTER. D1 batch is
      // transactional, so the failed attempt wrote nothing.
      if (!(error instanceof Error) || !/experience/i.test(error.message) || !/column/i.test(error.message)) {
        throw error;
      }
      await this.db.batch([
        this.db
          .prepare(
            `INSERT INTO users (id, display_name, email, google_sub, is_guest, avatar_url, country_code, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            user.id,
            user.name,
            user.email,
            user.googleSub,
            user.isGuest ? 1 : 0,
            user.avatarUrl,
            user.country,
            user.createdAt,
          ),
        ...ratingStatements,
      ]);
    }
  }

  async getUserById(id: string): Promise<UserRecord | null> {
    const row = await this.db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<Row>();
    return row ? rowToUser(row) : null;
  }

  async getUserByGoogleSub(sub: string): Promise<UserRecord | null> {
    const row = await this.db
      .prepare('SELECT * FROM users WHERE google_sub = ?')
      .bind(sub)
      .first<Row>();
    return row ? rowToUser(row) : null;
  }

  async updateUserProfile(
    id: string,
    patch: { name?: string; country?: string | null },
  ): Promise<UserRecord | null> {
    const sets: string[] = [];
    const values: unknown[] = [];
    if (patch.name !== undefined) {
      sets.push('display_name = ?');
      values.push(patch.name);
    }
    if (patch.country !== undefined) {
      sets.push('country_code = ?');
      values.push(patch.country);
    }
    if (sets.length > 0) {
      await this.db
        .prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`)
        .bind(...values, id)
        .run();
    }
    return this.getUserById(id);
  }

  async claimGuest(
    id: string,
    google: { googleSub: string; email: string | null; name: string; avatarUrl: string | null },
  ): Promise<UserRecord | null> {
    const result = await this.db
      .prepare(
        `UPDATE users SET google_sub = ?, email = ?, display_name = ?, avatar_url = ?,
           is_guest = 0, guest_claimed_from = ?
         WHERE id = ? AND is_guest = 1`,
      )
      .bind(google.googleSub, google.email, google.name, google.avatarUrl, id, id)
      .run();
    if (!result.meta?.changes) return null;
    return this.getUserById(id);
  }

  async createSession(
    userId: string,
    kind: 'guest' | 'refresh',
    tokenHash: string,
    expiresAt: number | null,
  ): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO sessions (id, user_id, kind, token_hash, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(crypto.randomUUID(), userId, kind, tokenHash, expiresAt, Date.now())
      .run();
  }

  async getUserByTokenHash(tokenHash: string, nowMs: number): Promise<UserRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.revoked_at IS NULL
           AND (s.expires_at IS NULL OR s.expires_at > ?)`,
      )
      .bind(tokenHash, nowMs)
      .first<Row>();
    return row ? rowToUser(row) : null;
  }

  async revokeSessionByTokenHash(tokenHash: string, nowMs: number): Promise<boolean> {
    const result = await this.db
      .prepare(
        `UPDATE sessions SET revoked_at = ?
         WHERE token_hash = ? AND revoked_at IS NULL`,
      )
      .bind(nowMs, tokenHash)
      .run();
    return (result.meta?.changes ?? 0) > 0;
  }

  async revokeAllUserSessions(userId: string, nowMs: number): Promise<number> {
    const result = await this.db
      .prepare(
        `UPDATE sessions SET revoked_at = ?
         WHERE user_id = ? AND revoked_at IS NULL`,
      )
      .bind(nowMs, userId)
      .run();
    return result.meta?.changes ?? 0;
  }

  async createWsTicket(ticket: WsTicketRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO ws_tickets (token_hash, user_id, table_code, seat, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        ticket.tokenHash,
        ticket.userId,
        ticket.tableCode,
        ticket.seat,
        ticket.expiresAt,
        ticket.createdAt,
      )
      .run();
    // Opportunistic cleanup of expired/used tickets keeps the table tiny.
    await this.db
      .prepare('DELETE FROM ws_tickets WHERE expires_at <= ? OR used_at IS NOT NULL')
      .bind(ticket.createdAt - 60_000)
      .run()
      .catch(() => { /* best effort */ });
  }

  async consumeWsTicket(
    tokenHash: string,
    tableCode: string,
    seat: SeatColor | 'spectator',
    nowMs: number,
  ): Promise<UserRecord | null> {
    // Atomic single-use consumption across Worker isolates: only one caller
    // can transition used_at from NULL -> nowMs (or match changes === 1).
    const row = await this.db
      .prepare(
        `UPDATE ws_tickets SET used_at = ?
         WHERE token_hash = ? AND table_code = ? AND seat = ?
           AND used_at IS NULL AND expires_at > ?
         RETURNING user_id`,
      )
      .bind(nowMs, tokenHash, tableCode, seat, nowMs)
      .first<Row>();
    const userId = row ? str(row, 'user_id') : null;
    if (!userId) return null;
    return this.getUserById(userId);
  }

  async createReport(report: ReportRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO reports (id, reporter_id, reported_id, game_id, table_id, category, detail, status, created_at)
         VALUES (?, ?, ?, ?, (SELECT id FROM tables_meta WHERE id = ? OR join_code = ? LIMIT 1), ?, ?, 'open', ?)`,
      )
      .bind(
        report.id,
        report.reporterId,
        report.reportedId,
        report.gameId,
        report.tableCode,
        report.tableCode,
        report.category,
        report.detail,
        report.createdAt,
      )
      .run();
  }

  async getRatings(userId: string): Promise<CategoryRatings> {
    const { results } = await this.db
      .prepare('SELECT category, rating, rd, volatility, games FROM ratings WHERE user_id = ?')
      .bind(userId)
      .all<Row>();
    const partial: Partial<CategoryRatings> = {};
    for (const row of results) {
      const category = str(row, 'category') as TimeControlCategory | null;
      if (category && CATEGORIES.includes(category)) {
        partial[category] = {
          rating: num(row, 'rating') ?? 1500,
          rd: num(row, 'rd') ?? 350,
          volatility: num(row, 'volatility') ?? 0.06,
          games: num(row, 'games') ?? 0,
        };
      }
    }
    return ensureCategoryRatings(partial);
  }

  async getRatingDetail(userId: string, category: RatingKey): Promise<RatingDetail> {
    const row = await this.db
      .prepare('SELECT * FROM ratings WHERE user_id = ? AND category = ?')
      .bind(userId, category)
      .first<Row>();
    if (!row) return defaultDetail();
    return {
      rating: num(row, 'rating') ?? 1500,
      rd: num(row, 'rd') ?? 350,
      volatility: num(row, 'volatility') ?? 0.06,
      games: num(row, 'games') ?? 0,
      wins: num(row, 'wins') ?? 0,
      draws: num(row, 'draws') ?? 0,
      losses: num(row, 'losses') ?? 0,
    };
  }

  async getOverallRating(userId: string): Promise<RatingDetail> {
    return this.getRatingDetail(userId, 'overall');
  }

  async createTable(meta: TableMetaRecord): Promise<boolean> {
    try {
      await this.db
        .prepare(
          `INSERT INTO tables_meta
             (id, join_code, creator_id, host_seat, is_quick, visibility, state, category,
              initial_ms, increment_ms, rated, white_id, black_id, spectator_count, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        )
        .bind(
          meta.code, // id == join code == DO name
          meta.code,
          meta.creatorId,
          meta.hostSeat,
          meta.isQuick ? 1 : 0,
          meta.visibility,
          meta.state,
          meta.category,
          meta.initialMs,
          meta.incrementMs,
          meta.rated ? 1 : 0,
          meta.whiteId,
          meta.blackId,
          meta.createdAt,
        )
        .run();
      return true;
    } catch (error) {
      if (error instanceof Error && /unique|constraint/i.test(error.message)) return false;
      throw error;
    }
  }

  async getTable(code: string): Promise<TableMetaRecord | null> {
    const row = await this.db
      .prepare('SELECT * FROM tables_meta WHERE join_code = ?')
      .bind(code)
      .first<Row>();
    return row ? rowToTable(row) : null;
  }

  async getTableDetail(code: string): Promise<TableDetailRecord | null> {
    const row = await this.db
      .prepare(`${TABLE_SELECT} WHERE t.join_code = ?`)
      .bind(code)
      .first<Row>();
    if (!row) return null;
    return { ...rowToTable(row), host: rowToIdentity(row, 'host') };
  }

  async getRoomMeta(code: string): Promise<RoomMetaRecord | null> {
    const row = await this.db
      .prepare(`${TABLE_SELECT} WHERE t.join_code = ?`)
      .bind(code)
      .first<Row>();
    if (!row) return null;
    return {
      ...rowToTable(row),
      white: rowToIdentity(row, 'w'),
      black: rowToIdentity(row, 'b'),
    };
  }

  async listPublicTables(limit: number): Promise<TableDetailRecord[]> {
    const { results } = await this.db
      .prepare(
        `${TABLE_SELECT}
         WHERE t.visibility = 'public' AND t.state IN ('waiting', 'playing')
         ORDER BY t.created_at DESC LIMIT ?`,
      )
      .bind(limit)
      .all<Row>();
    return results.map((row) => ({ ...rowToTable(row), host: rowToIdentity(row, 'host') }));
  }

  async findQuickMatch(query: QuickMatchQuery): Promise<TableMetaRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT * FROM tables_meta
         WHERE is_quick = 1 AND visibility = 'public' AND state = 'waiting'
           AND initial_ms = ? AND increment_ms = ? AND rated = ?
           AND created_at >= ?
           AND (creator_id IS NULL OR creator_id <> ?)
           AND (white_id IS NULL OR white_id <> ?)
           AND (black_id IS NULL OR black_id <> ?)
           AND (white_id IS NULL OR black_id IS NULL)
         ORDER BY created_at ASC LIMIT 1`,
      )
      .bind(
        query.initialMs,
        query.incrementMs,
        query.rated ? 1 : 0,
        query.createdAfter ?? 0,
        query.excludeUserId,
        query.excludeUserId,
        query.excludeUserId,
      )
      .first<Row>();
    return row ? rowToTable(row) : null;
  }

  async claimTableSeat(code: string, userId: string, seat: SeatColor): Promise<boolean> {
    const column = seat === 'white' ? 'white_id' : 'black_id';
    const result = await this.db
      .prepare(
        `UPDATE tables_meta SET ${column} = ? WHERE join_code = ? AND state = 'waiting' AND ${column} IS NULL`,
      )
      .bind(userId, code)
      .run();
    return (result.meta?.changes ?? 0) > 0;
  }

  async updateTableMeta(
    code: string,
    patch: Partial<Pick<TableMetaRecord, 'state' | 'whiteId' | 'blackId' | 'spectators' | 'closedAt'>>,
  ): Promise<void> {
    const columns: Record<string, string> = {
      state: 'state',
      whiteId: 'white_id',
      blackId: 'black_id',
      spectators: 'spectator_count',
      closedAt: 'closed_at',
    };
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [key, value] of Object.entries(patch)) {
      const column = columns[key];
      if (column && value !== undefined) {
        sets.push(`${column} = ?`);
        values.push(value);
      }
    }
    if (sets.length === 0) return;
    await this.db
      .prepare(`UPDATE tables_meta SET ${sets.join(', ')} WHERE join_code = ?`)
      .bind(...values, code)
      .run();
  }

  async applyGameResult(
    game: GameRecord,
    whiteRating: RatingDetail | null,
    blackRating: RatingDetail | null,
    overallUpdate?: { white: RatingDetail | null; black: RatingDetail | null },
  ): Promise<void> {
    const statements = [
      this.db
        .prepare(
          `INSERT INTO games
             (id, table_id, white_id, black_id, category, initial_ms, increment_ms, rated,
              result, reason, pgn, final_fen, ply_count,
              white_rating_before, white_rating_after, black_rating_before, black_rating_after,
              started_at, ended_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          game.id,
          game.tableCode,
          game.whiteId,
          game.blackId,
          game.category,
          game.initialMs,
          game.incrementMs,
          game.rated ? 1 : 0,
          game.result,
          game.reason,
          game.pgn,
          game.finalFen,
          game.plyCount,
          game.whiteRatingBefore,
          game.whiteRatingAfter,
          game.blackRatingBefore,
          game.blackRatingAfter,
          game.startedAt,
          game.endedAt,
        ),
    ];
    if (game.category !== 'casual') {
      const upsert = (userId: string | null, category: RatingKey, detail: RatingDetail | null) => {
        if (!userId || !detail) return;
        statements.push(
          this.db
            .prepare(
              `INSERT INTO ratings (user_id, category, rating, rd, volatility, games, wins, draws, losses, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(user_id, category) DO UPDATE SET
                 rating = excluded.rating, rd = excluded.rd, volatility = excluded.volatility,
                 games = excluded.games, wins = excluded.wins, draws = excluded.draws,
                 losses = excluded.losses, updated_at = excluded.updated_at`,
            )
            .bind(
              userId,
              category,
              detail.rating,
              detail.rd,
              detail.volatility,
              detail.games,
              detail.wins,
              detail.draws,
              detail.losses,
              game.endedAt,
            ),
        );
      };
      upsert(game.whiteId, game.category, whiteRating);
      upsert(game.blackId, game.category, blackRating);
      if (overallUpdate) {
        upsert(game.whiteId, 'overall', overallUpdate.white);
        upsert(game.blackId, 'overall', overallUpdate.black);
      }
    }
    await this.db.batch(statements);
  }

  private rowToGame(row: Row): GameRecord {
    return {
      id: str(row, 'id') ?? '',
      tableCode: str(row, 'table_id') ?? '',
      whiteId: str(row, 'white_id'),
      blackId: str(row, 'black_id'),
      category: (str(row, 'category') as TableCategory) ?? 'casual',
      initialMs: num(row, 'initial_ms'),
      incrementMs: num(row, 'increment_ms') ?? 0,
      rated: num(row, 'rated') === 1,
      result: (str(row, 'result') as GameRecord['result']) ?? '*',
      reason: str(row, 'reason') ?? '',
      pgn: str(row, 'pgn') ?? '',
      finalFen: str(row, 'final_fen'),
      plyCount: num(row, 'ply_count') ?? 0,
      whiteRatingBefore: num(row, 'white_rating_before'),
      whiteRatingAfter: num(row, 'white_rating_after'),
      blackRatingBefore: num(row, 'black_rating_before'),
      blackRatingAfter: num(row, 'black_rating_after'),
      startedAt: num(row, 'started_at') ?? 0,
      endedAt: num(row, 'ended_at') ?? 0,
    };
  }

  async getGame(id: string): Promise<GameRecord | null> {
    const row = await this.db.prepare('SELECT * FROM games WHERE id = ?').bind(id).first<Row>();
    return row ? this.rowToGame(row) : null;
  }

  async listUserGames(userId: string, limit: number, offset: number): Promise<GameRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT * FROM games
         WHERE white_id = ? OR black_id = ?
         ORDER BY ended_at DESC LIMIT ? OFFSET ?`,
      )
      .bind(userId, userId, limit, offset)
      .all<Row>();
    return results.map((row) => this.rowToGame(row));
  }
}
