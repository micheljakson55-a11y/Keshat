/**
 * Keshat lobby logic — pure, testable helpers for the tables list.
 *
 * No DOM, no network, no storage: the coordinator (main.ts) fetches
 * `TableSummary[]` via online.ts and renders whatever these functions
 * return. Shapes mirror online.ts (`TableSummary` / `TableInfo` /
 * `CreateTableInput`) and the worker's table states
 * ('waiting' | 'playing' | 'finished' | 'closed', src/worker/store.ts).
 *
 * Create-table validation mirrors the worker exactly
 * (src/worker/index.ts `validateTimeControl` + the POST /api/tables
 * checks), so the client can reject a form before a round-trip and the
 * error codes match the server's: 'rated_requires_timed',
 * 'invalid_time_control', 'invalid_increment', 'invalid_rated',
 * 'invalid_visibility', 'invalid_seat'. In particular: an untimed
 * (initialMs: null) table MUST be casual — rated + untimed is invalid.
 */
import { classifyTimeControl } from '../shared/clock';
import type { TimeControlCategory } from '../shared/types';
import type { CreateTableInput, SeatColor } from './online';

export type { TimeControlCategory };

/** 'casual' is the worker's category for untimed tables. */
export type TableCategory = TimeControlCategory | 'casual';

/**
 * Structural minimum a lobby row needs. `TableSummary` (GET /api/tables)
 * and `TableInfo` (snapshot) are both assignable to this: summary seats
 * are booleans, snapshot seats are player objects — either way truthy
 * means occupied. `visibility`/`createdAt` are sent by the worker's
 * tableShape even though TableSummary does not declare them yet.
 */
export interface LobbyTable {
  code: string;
  state: string;
  rated: boolean;
  timeControl: { initialMs: number | null; incrementMs: number; category?: string };
  host?: { name: string; country: string; rating: number } | null;
  seats: { white: unknown; black: unknown };
  spectators?: number;
  visibility?: string;
  createdAt?: number;
}

/* ------------------------------------------------------------------ */
/* Status derivation                                                   */
/* ------------------------------------------------------------------ */

/**
 * Action-oriented status for a lobby card:
 * - 'joinable'    waiting, a seat is open, public — sit and play.
 * - 'waiting'     waiting but not directly joinable from the lobby
 *                 (private, or both seats empty with no host seated).
 * - 'full'        waiting with both seats taken (game not started yet).
 * - 'spectatable' game in progress at a public table — watch it.
 * - 'playing'     game in progress but not spectatable from the lobby
 *                 (private table).
 * - 'finished'    finished or closed; nothing to join or watch.
 */
export type TableStatus =
  | 'waiting' | 'joinable' | 'full' | 'playing' | 'spectatable' | 'finished';

export interface TableStatusInfo {
  status: TableStatus;
  /** Raw worker lifecycle, normalised: 'waiting' | 'playing' | 'finished'. */
  lifecycle: 'waiting' | 'playing' | 'finished';
  openSeats: SeatColor[];
  occupiedSeats: SeatColor[];
  hasOpenSeat: boolean;
  isFull: boolean;
  isPlaying: boolean;
  isFinished: boolean;
  isPublic: boolean;
  /** A lobby user can sit down right now. */
  canJoin: boolean;
  /** A lobby user can watch right now. */
  canSpectate: boolean;
}

const seatTaken = (v: unknown): boolean => Boolean(v);

export function deriveTableStatus(table: LobbyTable): TableStatusInfo {
  const raw = (table.state ?? '').toLowerCase();
  const occupiedSeats: SeatColor[] = [];
  if (seatTaken(table.seats?.white)) occupiedSeats.push('white');
  if (seatTaken(table.seats?.black)) occupiedSeats.push('black');
  const openSeats = (['white', 'black'] as SeatColor[])
    .filter((s) => !occupiedSeats.includes(s));
  const isPublic = table.visibility !== 'private';

  // 'active' is the shared-core game status; accept it as playing.
  const lifecycle: TableStatusInfo['lifecycle'] =
    raw === 'finished' || raw === 'closed'
      ? 'finished'
      : raw === 'playing' || raw === 'active'
        ? 'playing'
        : 'waiting';

  const hasOpenSeat = openSeats.length > 0;
  const isFull = !hasOpenSeat;
  const canJoin = lifecycle === 'waiting' && hasOpenSeat && isPublic;
  const canSpectate = lifecycle === 'playing' && isPublic;

  let status: TableStatus;
  if (lifecycle === 'finished') status = 'finished';
  else if (lifecycle === 'playing') status = canSpectate ? 'spectatable' : 'playing';
  else if (isFull) status = 'full';
  else if (canJoin && occupiedSeats.length > 0) status = 'joinable';
  else status = 'waiting';

  return {
    status,
    lifecycle,
    openSeats,
    occupiedSeats,
    hasOpenSeat,
    isFull,
    isPlaying: lifecycle === 'playing',
    isFinished: lifecycle === 'finished',
    isPublic,
    canJoin,
    canSpectate,
  };
}

/* ------------------------------------------------------------------ */
/* Dedupe                                                              */
/* ------------------------------------------------------------------ */

/**
 * Dedupe lobby rows by table code (case/whitespace-insensitive). When a
 * code repeats — e.g. a refresh merged into the previous list — the
 * LAST row's data wins (it is the freshest) but it keeps the FIRST
 * row's position, so the list does not jump around. Rows with an empty
 * code cannot be identified and are kept as-is.
 */
export function dedupeTables<T extends LobbyTable>(tables: readonly T[]): T[] {
  const indexByCode = new Map<string, number>();
  const out: T[] = [];
  for (const table of tables) {
    const key = (table.code ?? '').trim().toUpperCase();
    if (!key) {
      out.push(table);
      continue;
    }
    const existing = indexByCode.get(key);
    if (existing === undefined) {
      indexByCode.set(key, out.length);
      out.push(table);
    } else {
      out[existing] = table;
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Recommendation ranking                                              */
/* ------------------------------------------------------------------ */

export interface TablePrefs {
  /** Preferred category ('bullet'…'classical', or 'casual' for untimed). */
  category?: TableCategory | null;
  /** Preferred exact clock; either field may be set alone. */
  initialMs?: number | null;
  incrementMs?: number | null;
  /** true = prefer rated, false = prefer casual, null/undefined = no pref. */
  rated?: boolean | null;
  /** Drop tables whose host rating differs from mine by more than this. */
  maxRatingDiff?: number | null;
  /** Cap the returned list length. */
  limit?: number | null;
  /** Default true: full (both seats, not started) tables rank low. */
  includeFull?: boolean;
  /** Default true: in-progress tables rank below joinable ones. */
  includePlaying?: boolean;
  /** Default false: finished/closed tables are dropped. */
  includeFinished?: boolean;
  /** Codes to omit entirely (e.g. my own current table). */
  excludeCodes?: readonly string[];
  /** Clock for the waited-longer bonus; injectable for tests. */
  nowMs?: number;
}

export interface RecommendedTable<T extends LobbyTable = LobbyTable> {
  table: T;
  status: TableStatusInfo;
  /** Higher is better; comparable only within one recommendTables call. */
  score: number;
  /** |host rating − my rating| for the table's category, null if unknown. */
  ratingDiff: number | null;
  /** Machine-readable reasons, best first (for debugging / badges). */
  reasons: string[];
}

/** My rating: one number, per-category ratings, or unknown. */
export type MyRating =
  | number
  | Partial<Record<TableCategory, number>>
  | null
  | undefined;

export function tableCategory(table: LobbyTable): TableCategory {
  const declared = table.timeControl?.category;
  if (
    declared === 'bullet' || declared === 'blitz' || declared === 'rapid'
    || declared === 'classical' || declared === 'casual'
  ) return declared;
  const initialMs = table.timeControl?.initialMs;
  if (initialMs === null || initialMs === undefined) return 'casual';
  return classifyTimeControl(initialMs, table.timeControl?.incrementMs ?? 0);
}

/** Host rating, falling back to a seated player's rating (snapshot shape). */
export function tableHostRating(table: LobbyTable): number | null {
  if (typeof table.host?.rating === 'number' && Number.isFinite(table.host.rating)) {
    return table.host.rating;
  }
  for (const seat of [table.seats?.white, table.seats?.black]) {
    if (seat && typeof seat === 'object' && 'rating' in seat) {
      const rating = (seat as { rating?: unknown }).rating;
      if (typeof rating === 'number' && Number.isFinite(rating)) return rating;
    }
  }
  return null;
}

function myRatingFor(myRating: MyRating, category: TableCategory): number | null {
  if (typeof myRating === 'number') return Number.isFinite(myRating) ? myRating : null;
  if (myRating && typeof myRating === 'object') {
    const exact = myRating[category];
    if (typeof exact === 'number' && Number.isFinite(exact)) return exact;
    // Untimed/casual has no rating pool of its own; fall back to any known.
    for (const value of Object.values(myRating)) {
      if (typeof value === 'number' && Number.isFinite(value)) return value;
    }
  }
  return null;
}

/**
 * Rank lobby tables for me. Ordering, strongest first:
 * 1. Tier: joinable/waiting-with-open-seat, then full, then
 *    playing/spectatable, then finished (excluded unless asked).
 * 2. Within a tier, score: rating compatibility (closer host rating
 *    wins), preferred time control (exact clock > category > close
 *    duration), preferred rated/casual, public over private, and a
 *    small bonus for tables that already draw spectators / have waited
 *    longer. Ties keep the server's original order (stable).
 *
 * Input is deduped by code first; the input array is not mutated.
 */
export function recommendTables<T extends LobbyTable>(
  tables: readonly T[],
  myRating: MyRating,
  prefs: TablePrefs = {},
): RecommendedTable<T>[] {
  const excluded = new Set(
    (prefs.excludeCodes ?? []).map((c) => c.trim().toUpperCase()),
  );
  const includeFull = prefs.includeFull ?? true;
  const includePlaying = prefs.includePlaying ?? true;
  const includeFinished = prefs.includeFinished ?? false;

  const tierOf = (info: TableStatusInfo): number => {
    if (info.isFinished) return 3;
    if (info.isPlaying) return 2;
    if (info.isFull) return 1;
    return 0; // open seat — joinable or waiting
  };

  const ranked: (RecommendedTable<T> & { tier: number; order: number })[] = [];
  dedupeTables(tables).forEach((table, order) => {
    if (excluded.has((table.code ?? '').trim().toUpperCase())) return;
    const status = deriveTableStatus(table);
    if (status.isFinished && !includeFinished) return;
    if (status.isPlaying && !includePlaying) return;
    if (status.lifecycle === 'waiting' && status.isFull && !includeFull) return;

    const category = tableCategory(table);
    const hostRating = tableHostRating(table);
    const mine = myRatingFor(myRating, category);
    const ratingDiff = hostRating !== null && mine !== null
      ? Math.abs(hostRating - mine)
      : null;
    if (
      ratingDiff !== null
      && prefs.maxRatingDiff !== null && prefs.maxRatingDiff !== undefined
      && ratingDiff > prefs.maxRatingDiff
    ) return;

    const reasons: string[] = [];
    let score = 0;

    if (status.canJoin) { score += 40; reasons.push('open-seat'); }
    else if (status.hasOpenSeat && status.lifecycle === 'waiting') {
      score += 15; reasons.push('open-seat-private');
    }
    if (status.isPublic) { score += 10; reasons.push('public'); }

    // Rating compatibility: full marks at equal rating, fading to zero
    // around a 600-point gap. Unknown ratings are neutral, not punished.
    if (ratingDiff !== null) {
      score += Math.max(0, 30 - ratingDiff / 20);
      if (ratingDiff <= 100) reasons.push('close-rating');
      else if (ratingDiff >= 400) reasons.push('far-rating');
    }

    // Time-control preference.
    const tc = table.timeControl;
    const wantsUntimed = prefs.initialMs === null || prefs.category === 'casual';
    if (wantsUntimed) {
      if (tc?.initialMs === null || tc?.initialMs === undefined) {
        score += 25; reasons.push('preferred-time-control');
      }
    } else if (prefs.initialMs !== null && prefs.initialMs !== undefined) {
      if (tc?.initialMs === prefs.initialMs) {
        score += 20; reasons.push('preferred-time-control');
        if (
          prefs.incrementMs !== null && prefs.incrementMs !== undefined
          && tc.incrementMs === prefs.incrementMs
        ) { score += 5; reasons.push('preferred-increment'); }
      } else if (typeof tc?.initialMs === 'number') {
        // Closer durations score a little; a 2x-off clock scores ~0.
        const ratio = Math.abs(Math.log2(tc.initialMs / prefs.initialMs));
        score += Math.max(0, 8 - ratio * 8);
      }
      if (prefs.category && category === prefs.category) {
        score += 6; reasons.push('preferred-category');
      }
    } else if (prefs.category) {
      if (category === prefs.category) {
        score += 18; reasons.push('preferred-category');
      }
    }

    if (prefs.rated !== null && prefs.rated !== undefined) {
      if (table.rated === prefs.rated) {
        score += 12; reasons.push(table.rated ? 'rated' : 'casual');
      }
    }

    // A table people already watch, and one that has waited a while,
    // both deserve a nudge — capped so they never outrank a good match.
    const spectators = table.spectators ?? 0;
    if (spectators > 0) score += Math.min(4, spectators);
    if (typeof table.createdAt === 'number' && Number.isFinite(table.createdAt)) {
      // Older createdAt = waited longer. Relative term only: minutes
      // since epoch scaled tiny, capped by comparing within the list is
      // overkill — use a bounded transform of age rank via log.
      const nowMs = prefs.nowMs ?? Date.now();
      score += Math.min(3, Math.max(0, (nowMs - table.createdAt) / 600_000));
    }

    ranked.push({ table, status, score, ratingDiff, reasons, tier: tierOf(status), order });
  });

  ranked.sort((a, b) => a.tier - b.tier || b.score - a.score || a.order - b.order);
  const limited = prefs.limit !== null && prefs.limit !== undefined
    ? ranked.slice(0, Math.max(0, prefs.limit))
    : ranked;
  return limited.map(({ tier: _tier, order: _order, ...rest }) => rest);
}

/* ------------------------------------------------------------------ */
/* Create-table validation (mirrors the worker)                        */
/* ------------------------------------------------------------------ */

/** Worker limits for POST /api/tables (src/worker/index.ts). */
export const CREATE_TABLE_LIMITS = {
  minInitialMs: 60_000,
  maxInitialMs: 3_600_000,
  minIncrementMs: 0,
  maxIncrementMs: 60_000,
} as const;

export type CreateTableErrorCode =
  | 'rated_requires_timed'
  | 'invalid_time_control'
  | 'invalid_increment'
  | 'invalid_rated'
  | 'invalid_visibility'
  | 'invalid_seat';

export interface CreateTableFieldError {
  code: CreateTableErrorCode;
  field: 'initialMs' | 'incrementMs' | 'rated' | 'visibility' | 'seat';
}

export interface NormalizedCreateTable extends CreateTableInput {
  category: TableCategory;
}

export type CreateTableValidation =
  | { ok: true; value: NormalizedCreateTable }
  | { ok: false; errors: CreateTableFieldError[] };

/**
 * Validate a create-table form the way the worker will. Accepts a
 * partial/loose object (form state); missing fields take the worker's
 * defaults (rated: true, visibility: 'private', seat: 'random',
 * incrementMs: 0, initialMs: null = untimed). All errors are collected.
 * On success `value` is ready to pass to online.ts `createTable()`
 * (plus the derived `category`); untimed tables normalise incrementMs
 * to 0 and category to 'casual', exactly like the worker.
 */
export function validateCreateTable(input: {
  initialMs?: number | null;
  incrementMs?: number;
  rated?: boolean;
  visibility?: string;
  seat?: string;
}): CreateTableValidation {
  const errors: CreateTableFieldError[] = [];
  const rated = input.rated === undefined ? true : input.rated;
  const visibility = input.visibility === undefined ? 'private' : input.visibility;
  const seat = input.seat === undefined ? 'random' : input.seat;
  const incrementMs = input.incrementMs === undefined ? 0 : input.incrementMs;
  const initialMs = input.initialMs === undefined ? null : input.initialMs;

  if (typeof rated !== 'boolean') errors.push({ code: 'invalid_rated', field: 'rated' });
  if (visibility !== 'public' && visibility !== 'private') {
    errors.push({ code: 'invalid_visibility', field: 'visibility' });
  }
  if (seat !== 'white' && seat !== 'black' && seat !== 'random') {
    errors.push({ code: 'invalid_seat', field: 'seat' });
  }
  if (
    typeof incrementMs !== 'number' || !Number.isInteger(incrementMs)
    || incrementMs < CREATE_TABLE_LIMITS.minIncrementMs
    || incrementMs > CREATE_TABLE_LIMITS.maxIncrementMs
  ) {
    errors.push({ code: 'invalid_increment', field: 'incrementMs' });
  }

  let category: TableCategory = 'casual';
  if (initialMs === null) {
    if (rated === true) errors.push({ code: 'rated_requires_timed', field: 'rated' });
  } else if (
    typeof initialMs !== 'number' || !Number.isInteger(initialMs)
    || initialMs < CREATE_TABLE_LIMITS.minInitialMs
    || initialMs > CREATE_TABLE_LIMITS.maxInitialMs
  ) {
    errors.push({ code: 'invalid_time_control', field: 'initialMs' });
  } else if (errors.every((e) => e.field !== 'incrementMs')) {
    category = classifyTimeControl(initialMs, incrementMs);
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      initialMs,
      incrementMs: initialMs === null ? 0 : incrementMs,
      rated: rated as boolean,
      visibility: visibility as 'public' | 'private',
      seat: seat as SeatColor | 'random',
      category,
    },
  };
}
