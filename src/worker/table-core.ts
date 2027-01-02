/**
 * TableRoom — the transport-agnostic heart of a Keshat table.
 *
 * One room = one majlis table = one live game at a time. It is the ONLY
 * authority on seats, moves, clocks, chat and ratings (docs/protocol.md):
 * clients render, they never decide. All chess rules/clock maths come from
 * the shared core (src/shared); this class adds seats/ready flow, sequence
 * numbers + replay log, chat/voice relay, rate limits, and persistence of
 * finished games + Glicko-2 ratings through the Store.
 *
 * Transport-agnostic on purpose: a connection is just {send, close}, time
 * is injected, so Node tests simulate two clients without Cloudflare. The
 * Durable Object wrapper (table-do.ts) adapts real WebSockets to this.
 *
 * Design decisions worth knowing:
 *  - Seats are held in room state first; the shared GameState is only
 *    created when both seats are filled AND both players are ready AND
 *    connected (the shared core auto-starts on second join, which would
 *    start clocks before the ready handshake). Quickmatch seats are
 *    auto-ready, so a quick game starts the moment the second player
 *    connects. Before start, snapshot.game is null.
 *  - Host/claimer seats are reserved in tables_meta before anyone connects
 *    (white_id/black_id), so the lobby and quickmatch see them and nobody
 *    can steal the host's seat while they are still connecting.
 *  - Untimed casual: the shared core needs a positive clock, so untimed
 *    games run on a 24h sentinel clock internally; the table shape reports
 *    initialMs:null / category:'casual', flag-fall is never adjudicated,
 *    and rated is forced off. Clients hide the clock for casual.
 *  - Rated games only count with plyCount >= 2 (at least one move each).
 *    A faster finish (instant resign/abandon) still records the result,
 *    but ratings do not move — this blocks farm-by-instant-resign.
 *  - 'abandoned' is a room-level reason: the shared core has no such
 *    ResultReason, so the game is finished via the opponent's resign path
 *    and the reason is then overridden (cast) to 'abandoned'. Result/PGN
 *    stay correct.
 *  - Voice is peer-to-peer WebRTC signalling relayed here (voice_signal),
 *    seated players only; media never touches the server.
 *  - Takeback (تراجع) mirrors the draw-offer flow: takeback_offer /
 *    takeback_accept / takeback_decline in, takeback_offered /
 *    takeback_accepted / takeback_declined / takeback_expired broadcast.
 *    Rules (limits, cooldown, rewind, clock restore) live in the shared
 *    core; this class only relays, lazily expires stale requests on any
 *    incoming message/connect, and arms the alarm for proactive expiry.
 */
import {
  acceptDraw,
  acceptTakeback,
  applyMove,
  claimTimeout,
  createGame,
  declineDraw,
  declineTakeback,
  expireTakebackOffer,
  exportPgn,
  getSnapshot,
  offerDraw,
  offerTakeback,
  readClock,
  rematch,
  resign,
  TAKEBACK_COOLDOWN_MS,
  TAKEBACK_OFFER_TTL_MS,
  updateAfterGame,
  type GameState,
  type MoveInput,
  type PlayerInfo,
  type ResultReason,
  type TimeControl,
} from '../shared/index';
import type {
  GameRecord,
  IdentityRecord,
  RatingDetail,
  RoomMetaRecord,
  SeatColor,
  Store,
  TableState,
} from './store';

export const MAX_FRAME_BYTES = 16 * 1024;
export const MAX_CHAT_CHARS = 500;
export const MAX_VOICE_PAYLOAD_BYTES = 8 * 1024;
export const REPLAY_LOG_SIZE = 200;
export const CHAT_HISTORY_SIZE = 50;
export const ABANDON_AFTER_MS = 60_000;
export const REMATCH_WINDOW_MS = 60_000;
export const WAITING_IDLE_MS = 30 * 60_000;
export const MAX_TABLE_CONNS = 100;
export const MAX_ANON_SPECTATORS = 60;
/** Internal sentinel clock for untimed casual games (see header). */
export const UNTIMED_SENTINEL_MS = 24 * 60 * 60_000;

export interface RoomIdentity {
  id: string;
  name: string;
  country: string | null;
  /** Rounded UNIFIED overall rating (primary; server-authoritative). */
  rating: number;
  isGuest: boolean;
  avatarUrl?: string | null;
  /** False only for anonymous spectators (no token). They cannot chat/seat. */
  authenticated: boolean;
}

export interface RoomConnection {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type SeatRequest = SeatColor | 'spectator';

interface SeatState {
  identity: RoomIdentity | null;
  ready: boolean;
  rematch: boolean;
  disconnectedAt: number | null;
}

interface ConnState {
  conn: RoomConnection;
  identity: RoomIdentity;
  seat: SeatRequest;
  badFrames: number;
  chatTimes: number[];
  moveTimes: number[];
  voiceTimes: number[];
}

export interface ChatMessage {
  msgId?: string;
  clientMsgId?: string;
  from: { id: string; name: string; country: string | null };
  seat: SeatRequest;
  text: string;
  serverTime: number;
}

interface PendingPersist {
  game: GameRecord;
  white: RatingDetail | null;
  black: RatingDetail | null;
  overallWhite?: RatingDetail | null;
  overallBlack?: RatingDetail | null;
  ratings: RatingsPayload | null;
  /** True when rating details could not even be fetched; retry recomputes. */
  needsRatingCompute: boolean;
  nextRetryAt: number;
}

export interface RatingsPayload {
  /**
   * Primary before/after = the UNIFIED overall rating (every rated game,
   * any time control). This is what clients display.
   */
  white: { before: number; after: number };
  black: { before: number; after: number };
  /** Same values as white/black, kept explicit for older clients. */
  overall?: {
    white: { before: number; after: number };
    black: { before: number; after: number };
  };
  /** Per-time-control detail, for compatibility/detail views only. */
  category?: {
    category: string;
    white: { before: number; after: number };
    black: { before: number; after: number };
  };
}

/** JSON-safe room state for DO storage (connections are not persisted). */
export interface SerializedRoom {
  version: 1;
  meta: RoomMetaRecord;
  seats: Record<SeatColor, SeatState>;
  game: GameState | null;
  seq: number;
  log: Array<{ seq: number; frame: string }>;
  chat: ChatMessage[];
  processedMoves: Array<[string, string]>;
  finishedAt: number | null;
  rematchDeadline: number | null;
  rematchExpiredNotified: boolean;
  pendingPersist: PendingPersist | null;
  persistedGameIds: string[];
  lastActivityAt: number;
}

export interface TableRoomOptions {
  meta: RoomMetaRecord;
  store?: Store | null;
  now?: () => number;
  /** Called after every mutation (DO persists + re-arms alarm here). */
  onChange?: () => void;
}

// Small starter profanity list (EN + common Arabic). Masking only — chat is
// plain text and renderers escape it; expand with moderation reports.
const PROFANITY = [
  'fuck', 'shit', 'bitch', 'asshole', 'bastard', 'dick', 'pussy',
  'كس', 'شرموط', 'شرموطة', 'قحبة', 'منيك', 'زب',
];
const PROFANITY_RE = new RegExp(
  `(${PROFANITY.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`,
  'gi',
);

function maskProfanity(text: string): string {
  return text.replace(PROFANITY_RE, (match) => '*'.repeat(Math.max(3, match.length)));
}

function identityFromRecord(record: IdentityRecord): RoomIdentity {
  return { ...record, authenticated: true };
}

const REASON_MAP: Record<string, string> = {
  draw_agreement: 'draw_agreed',
  fifty_move_rule: 'fifty_move',
  aborted: 'abort',
};

export class TableRoom {
  readonly code: string;
  private meta: RoomMetaRecord;
  private readonly store: Store | null;
  private readonly nowFn: () => number;
  private readonly onChange?: () => void;

  private seats: Record<SeatColor, SeatState>;
  private game: GameState | null = null;
  private seq = 0;
  private log: Array<{ seq: number; frame: string }> = [];
  private chat: ChatMessage[] = [];
  private processedMoves = new Map<string, string>();
  private conns = new Map<RoomConnection, ConnState>();
  private byIdentity = new Map<string, ConnState>();
  private finishedAt: number | null = null;
  private rematchDeadline: number | null = null;
  private rematchExpiredNotified = false;
  private pendingPersist: PendingPersist | null = null;
  private persistedGameIds = new Set<string>();
  private lastActivityAt: number;
  private lastSyncedMeta: string;

  constructor(opts: TableRoomOptions) {
    this.meta = { ...opts.meta };
    this.code = opts.meta.code;
    this.store = opts.store ?? null;
    this.nowFn = opts.now ?? (() => Date.now());
    this.onChange = opts.onChange;
    this.lastActivityAt = opts.meta.createdAt;
    const seat = (record: IdentityRecord | null): SeatState => ({
      identity: record ? identityFromRecord(record) : null,
      // Quickmatch players already agreed by queueing: auto-ready.
      ready: opts.meta.isQuick && record !== null,
      rematch: false,
      disconnectedAt: null,
    });
    this.seats = { white: seat(opts.meta.white), black: seat(opts.meta.black) };
    this.lastSyncedMeta = this.persistentMetaKey();
  }

  get state(): TableState {
    return this.meta.state;
  }

  get currentSeq(): number {
    return this.seq;
  }

  get spectatorCount(): number {
    let count = 0;
    for (const conn of this.conns.values()) if (conn.seat === 'spectator') count += 1;
    return count;
  }

  /* ---------------------------------------------------------------- */
  /* Shapes sent to clients                                            */
  /* ---------------------------------------------------------------- */

  private playerShape(color: SeatColor): Record<string, unknown> | null {
    const identity = this.seats[color].identity;
    if (!identity) return null;
    const conn = this.byIdentity.get(identity.id);
    return {
      id: identity.id,
      name: identity.name,
      country: identity.country,
      rating: identity.rating,
      isGuest: identity.isGuest,
      avatarUrl: identity.avatarUrl ?? null,
      connected: !!conn && conn.seat === color,
    };
  }

  tableShape(): Record<string, unknown> {
    return {
      code: this.code,
      state: this.meta.state,
      rated: this.meta.rated,
      visibility: this.meta.visibility,
      timeControl: {
        initialMs: this.meta.initialMs,
        incrementMs: this.meta.incrementMs,
        category: this.meta.category,
      },
      seats: { white: this.playerShape('white'), black: this.playerShape('black') },
      ready: { white: this.seats.white.ready, black: this.seats.black.ready },
      rematch: { white: this.seats.white.rematch, black: this.seats.black.rematch },
      spectators: this.spectatorCount,
      drawOfferBy: this.game?.drawOfferBy ?? null,
      takebackOfferBy: this.game?.takebackOfferBy ?? null,
      isQuick: this.meta.isQuick,
      createdAt: this.meta.createdAt,
    };
  }

  private clocks(now: number): Record<string, unknown> {
    if (!this.game) {
      return {
        whiteMs: this.meta.initialMs,
        blackMs: this.meta.initialMs,
        running: null,
        turn: 'white',
        serverTime: now,
      };
    }
    const reading = readClock(this.game.clock, now);
    return {
      whiteMs: reading.whiteMs,
      blackMs: reading.blackMs,
      running: reading.running,
      turn: this.game.turn,
      serverTime: now,
    };
  }

  private gameSnapshot(now: number): GameState | null {
    return this.game ? getSnapshot(this.game, now) : null;
  }

  private snapshotData(connState: ConnState, now: number): Record<string, unknown> {
    return {
      table: this.tableShape(),
      game: this.gameSnapshot(now),
      you: {
        id: connState.identity.id,
        name: connState.identity.name,
        country: connState.identity.country,
        rating: connState.identity.rating,
        isGuest: connState.identity.isGuest,
        authenticated: connState.identity.authenticated,
        seat: connState.seat,
      },
      seq: this.seq,
      chat: [...this.chat],
      clocks: this.clocks(now),
      serverTime: now,
    };
  }

  /* ---------------------------------------------------------------- */
  /* Frame plumbing                                                    */
  /* ---------------------------------------------------------------- */

  private send(conn: RoomConnection, frame: Record<string, unknown>): string {
    const text = JSON.stringify(frame);
    try {
      conn.send(text);
    } catch {
      // Dead socket; the close handler will clean it up.
    }
    return text;
  }

  /** Broadcast a table event: assigns seq, appends to the replay log. */
  private broadcast(type: string, data: Record<string, unknown>): string {
    this.seq += 1;
    const frame = JSON.stringify({ type, seq: this.seq, data });
    this.log.push({ seq: this.seq, frame });
    if (this.log.length > REPLAY_LOG_SIZE) {
      this.log.splice(0, this.log.length - REPLAY_LOG_SIZE);
    }
    for (const connState of this.conns.values()) {
      try {
        connState.conn.send(frame);
      } catch {
        /* cleaned up on close */
      }
    }
    return frame;
  }

  private sendError(
    connState: ConnState,
    code: string,
    message: string,
    refId?: string,
    extra?: Record<string, unknown>,
  ): string {
    return this.send(connState.conn, {
      type: 'error',
      data: { code, message, ...(refId ? { refId } : {}), ...(extra ?? {}) },
    });
  }

  private sendSnapshot(connState: ConnState, now: number): void {
    this.send(connState.conn, {
      type: 'snapshot',
      seq: this.seq,
      data: this.snapshotData(connState, now),
    });
  }

  /** Replay missed events when possible, else a full snapshot. */
  private resync(connState: ConnState, lastSeenSeq: unknown, now: number): void {
    if (
      typeof lastSeenSeq === 'number' &&
      Number.isInteger(lastSeenSeq) &&
      lastSeenSeq > 0 &&
      lastSeenSeq <= this.seq &&
      (this.log.length === 0 || lastSeenSeq >= this.log[0]!.seq - 1)
    ) {
      for (const entry of this.log) {
        if (entry.seq > lastSeenSeq) {
          try {
            connState.conn.send(entry.frame);
          } catch {
            /* ignore */
          }
        }
      }
      this.send(connState.conn, {
        type: 'clock_sync',
        seq: this.seq,
        data: {
          clocks: this.clocks(now),
          table: this.tableShape(),
          game: this.gameSnapshot(now),
          seq: this.seq,
          serverTime: now,
        },
      });
      return;
    }
    this.sendSnapshot(connState, now);
  }

  private broadcastPresence(
    seat: SeatRequest,
    connected: boolean,
    identity: RoomIdentity,
    now: number,
  ): void {
    this.broadcast('presence', {
      seat,
      connected,
      identity: identity.id,
      name: identity.name,
      country: identity.country,
      rating: identity.rating,
      isGuest: identity.isGuest,
      player: seat === 'spectator' ? null : this.playerShape(seat),
      ready: seat === 'spectator' ? false : this.seats[seat].ready,
      spectators: this.spectatorCount,
      table: this.tableShape(),
      serverTime: now,
    });
  }

  private persistentMetaKey(): string {
    return JSON.stringify([
      this.meta.state,
      this.seats.white.identity?.id ?? null,
      this.seats.black.identity?.id ?? null,
      this.meta.closedAt ?? null,
    ]);
  }

  private async syncMeta(): Promise<void> {
    if (!this.store) return;
    const nextKey = this.persistentMetaKey();
    // Skip D1 writes for chat, voice signals, moves, and transient spectator churn.
    if (nextKey === this.lastSyncedMeta) return;
    try {
      await this.store.updateTableMeta(this.code, {
        state: this.meta.state,
        whiteId: this.seats.white.identity?.id ?? null,
        blackId: this.seats.black.identity?.id ?? null,
        closedAt: this.meta.closedAt,
      });
      this.lastSyncedMeta = nextKey;
    } catch {
      // Lobby meta sync is best-effort: the room/DO is the authority, a
      // stale lobby row self-corrects on the next persistent metadata change.
    }
  }

  private async afterMutation(): Promise<void> {
    await this.syncMeta();
    this.onChange?.();
  }

  /* ---------------------------------------------------------------- */
  /* Connection lifecycle                                              */
  /* ---------------------------------------------------------------- */

  private seatOfIdentity(id: string): SeatColor | null {
    if (this.seats.white.identity?.id === id) return 'white';
    if (this.seats.black.identity?.id === id) return 'black';
    return null;
  }

  private takeSeat(color: SeatColor, identity: RoomIdentity): void {
    this.seats[color] = {
      identity: { ...identity },
      ready: this.meta.isQuick,
      rematch: false,
      disconnectedAt: null,
    };
  }

  /**
   * Register a connection, assign its seat, send snapshot/replay, then
   * broadcast presence (and start the game if this connect completes the
   * ready handshake, e.g. quickmatch). A second connection with the same
   * identity replaces the first (close 4000).
   */
  async connect(
    conn: RoomConnection,
    identity: RoomIdentity,
    seatHint?: SeatRequest,
    opts?: { lastSeenSeq?: number; now?: number },
  ): Promise<void> {
    const now = opts?.now ?? this.nowFn();
    this.lastActivityAt = now;

    if (this.meta.state === 'closed') {
      const temp: ConnState = {
        conn, identity, seat: 'spectator', badFrames: 0,
        chatTimes: [], moveTimes: [], voiceTimes: [],
      };
      this.sendError(temp, 'table_closed', 'This table is closed.');
      conn.close(4005, 'table_closed');
      return;
    }

    // Never hand a (re)connecting client a takeback prompt that already
    // lapsed while they were away; the snapshot below is then clean.
    await this.checkTakebackExpiry(now);

    const previous = this.byIdentity.get(identity.id);
    if (!previous) {
      const isSeatedPlayer = this.seatOfIdentity(identity.id) !== null;
      if (!isSeatedPlayer && this.conns.size >= MAX_TABLE_CONNS) {
        const temp: ConnState = {
          conn, identity, seat: 'spectator', badFrames: 0,
          chatTimes: [], moveTimes: [], voiceTimes: [],
        };
        this.sendError(temp, 'table_full', 'This table has reached its connection limit.');
        conn.close(4003, 'table_connection_limit');
        return;
      }
      if (!identity.authenticated) {
        let anonCount = 0;
        for (const c of this.conns.values()) if (!c.identity.authenticated) anonCount += 1;
        if (anonCount >= MAX_ANON_SPECTATORS) {
          const temp: ConnState = {
            conn, identity, seat: 'spectator', badFrames: 0,
            chatTimes: [], moveTimes: [], voiceTimes: [],
          };
          this.sendError(temp, 'rate_limited', 'Anonymous spectator limit reached for this table.');
          conn.close(4003, 'spectator_limit');
          return;
        }
      }
    }
    if (previous && previous.conn !== conn) {
      this.conns.delete(previous.conn);
      this.byIdentity.delete(identity.id);
      try {
        previous.conn.close(4000, 'replaced');
      } catch {
        /* already gone */
      }
    }

    let seat: SeatRequest = 'spectator';
    let pendingError: { code: string; message: string } | null = null;
    const heldSeat = this.seatOfIdentity(identity.id);

    if (heldSeat) {
      seat = heldSeat;
      // Refresh display identity from the freshly verified token.
      if (identity.authenticated) this.seats[heldSeat].identity = { ...identity };
      this.seats[heldSeat].disconnectedAt = null;
    } else if (seatHint === 'white' || seatHint === 'black') {
      if (!identity.authenticated) {
        pendingError = { code: 'unauthorized', message: 'A guest/account token is required to take a seat.' };
      } else if (!this.seats[seatHint].identity) {
        if (this.meta.state === 'playing' || this.meta.state === 'finished') {
          pendingError = { code: 'table_full', message: 'Both seats are taken for this game.' };
        } else {
          this.takeSeat(seatHint, identity);
          seat = seatHint;
        }
      } else if (this.seats[seatHint].identity?.id === identity.id) {
        seat = seatHint;
        this.seats[seatHint].disconnectedAt = null;
      } else {
        pendingError = { code: 'table_full', message: 'That seat is taken; you are spectating.' };
      }
    }

    const connState: ConnState = {
      conn, identity, seat, badFrames: 0, chatTimes: [], moveTimes: [], voiceTimes: [],
    };
    this.conns.set(conn, connState);
    this.byIdentity.set(identity.id, connState);
    if (seat !== 'spectator') this.seats[seat].disconnectedAt = null;

    if (pendingError) this.sendError(connState, pendingError.code, pendingError.message);
    this.resync(connState, opts?.lastSeenSeq, now);
    this.broadcastPresence(seat, true, identity, now);
    await this.maybeStart(now);
    await this.afterMutation();
  }

  /**
   * Re-register a hibernated socket after DO wake: no snapshot, no presence
   * (the client never left from its point of view).
   */
  restoreConnection(conn: RoomConnection, identity: RoomIdentity, seat: SeatRequest): void {
    if (this.byIdentity.has(identity.id)) {
      try {
        conn.close(4000, 'replaced');
      } catch {
        /* ignore */
      }
      return;
    }
    const connState: ConnState = {
      conn, identity, seat, badFrames: 0, chatTimes: [], moveTimes: [], voiceTimes: [],
    };
    this.conns.set(conn, connState);
    this.byIdentity.set(identity.id, connState);
    if (seat !== 'spectator' && this.seats[seat].identity?.id === identity.id) {
      this.seats[seat].disconnectedAt = null;
    }
  }

  /** After hibernation restore: seated players with no socket are away. */
  reconcileConnections(now: number): void {
    for (const color of ['white', 'black'] as SeatColor[]) {
      const seatState = this.seats[color];
      if (
        seatState.identity &&
        !this.byIdentity.has(seatState.identity.id) &&
        seatState.disconnectedAt === null &&
        this.meta.state === 'playing'
      ) {
        seatState.disconnectedAt = now;
      }
    }
  }

  async disconnect(conn: RoomConnection, nowOverride?: number): Promise<void> {
    const now = nowOverride ?? this.nowFn();
    const connState = this.conns.get(conn);
    if (!connState) return; // replaced/closed already — nothing to announce
    this.conns.delete(conn);
    if (this.byIdentity.get(connState.identity.id) === connState) {
      this.byIdentity.delete(connState.identity.id);
    }
    this.lastActivityAt = now;
    if (connState.seat !== 'spectator') {
      const seatState = this.seats[connState.seat];
      if (seatState.identity?.id === connState.identity.id) {
        seatState.disconnectedAt = now;
      }
    }
    this.broadcastPresence(connState.seat, false, connState.identity, now);
    await this.afterMutation();
  }

  /* ---------------------------------------------------------------- */
  /* Game start / rematch                                              */
  /* ---------------------------------------------------------------- */

  private playerInfo(color: SeatColor): PlayerInfo {
    const identity = this.seats[color].identity!;
    return {
      id: identity.id,
      displayName: identity.name,
      rating: identity.rating,
      isGuest: identity.isGuest,
    };
  }

  private timeControl(): TimeControl {
    if (this.meta.initialMs === null) {
      return { initialMs: UNTIMED_SENTINEL_MS, incrementMs: 0, category: 'classical' };
    }
    return {
      initialMs: this.meta.initialMs,
      incrementMs: this.meta.incrementMs,
      category: this.meta.category === 'casual' ? 'classical' : this.meta.category,
    };
  }

  private bothConnected(): boolean {
    return (['white', 'black'] as SeatColor[]).every((color) => {
      const identity = this.seats[color].identity;
      if (!identity) return false;
      const conn = this.byIdentity.get(identity.id);
      return !!conn && conn.seat === color;
    });
  }

  private async maybeStart(now: number): Promise<void> {
    if (this.meta.state !== 'waiting' || this.game) return;
    if (!this.seats.white.identity || !this.seats.black.identity) return;
    if (!this.seats.white.ready || !this.seats.black.ready) return;
    if (!this.bothConnected()) return;
    this.game = createGame({
      id: crypto.randomUUID(),
      timeControl: this.timeControl(),
      nowMs: now,
      white: this.playerInfo('white'),
      black: this.playerInfo('black'),
      rated: this.meta.rated && this.meta.initialMs !== null,
    });
    this.meta.state = 'playing';
    this.broadcast('game_started', {
      gameId: this.game.id,
      table: this.tableShape(),
      game: this.gameSnapshot(now),
      clocks: this.clocks(now),
      white: this.playerShape('white'),
      black: this.playerShape('black'),
      timeControl: this.tableShape()['timeControl'],
      rated: this.game.rated,
      category: this.meta.category,
      serverTime: now,
    });
  }

  private async startRematch(now: number): Promise<void> {
    if (!this.game || this.game.status !== 'finished') return;
    const previous = this.game;
    // Colours swap: room seats swap, and shared rematch() swaps players.
    const whiteSeat = this.seats.white;
    this.seats.white = this.seats.black;
    this.seats.black = whiteSeat;
    for (const color of ['white', 'black'] as SeatColor[]) {
      this.seats[color].ready = true;
      this.seats[color].rematch = false;
      const conn = this.seats[color].identity
        ? this.byIdentity.get(this.seats[color].identity!.id)
        : undefined;
      if (conn) conn.seat = color;
    }
    const result = rematch(previous, { id: crypto.randomUUID(), nowMs: now });
    if (!result.ok) return;
    this.game = result.state;
    // Refresh names/ratings from current seat identities.
    this.game.players.white = this.playerInfo('white');
    this.game.players.black = this.playerInfo('black');
    this.meta.state = 'playing';
    this.finishedAt = null;
    this.rematchDeadline = null;
    this.rematchExpiredNotified = false;
    this.broadcast('game_started', {
      gameId: this.game.id,
      rematchOf: previous.id,
      table: this.tableShape(),
      game: this.gameSnapshot(now),
      clocks: this.clocks(now),
      white: this.playerShape('white'),
      black: this.playerShape('black'),
      timeControl: this.tableShape()['timeControl'],
      rated: this.game.rated,
      category: this.meta.category,
      serverTime: now,
    });
  }

  /* ---------------------------------------------------------------- */
  /* Game end: ratings + persistence                                   */
  /* ---------------------------------------------------------------- */

  private async computeAndPersist(
    record: GameRecord,
    scoreWhite: number,
  ): Promise<{ ratings: RatingsPayload | null; persisted: boolean }> {
    if (!this.store || !record.rated || record.category === 'casual' || !record.whiteId || !record.blackId) {
      // Unrated: still persist the game row when a store exists.
      if (!this.store) return { ratings: null, persisted: false };
      try {
        await this.store.applyGameResult(record, null, null);
        this.persistedGameIds.add(record.id);
        return { ratings: null, persisted: true };
      } catch (error) {
        if (error instanceof Error && /duplicate|unique|constraint/i.test(error.message)) {
          this.persistedGameIds.add(record.id);
          return { ratings: null, persisted: true };
        }
        this.pendingPersist = {
          game: record, white: null, black: null, ratings: null,
          needsRatingCompute: false, nextRetryAt: Date.now() + 5_000,
        };
        return { ratings: null, persisted: false };
      }
    }

    const category = record.category;
    let whiteDetail: RatingDetail;
    let blackDetail: RatingDetail;
    let whiteOverall: RatingDetail;
    let blackOverall: RatingDetail;
    try {
      [whiteDetail, blackDetail, whiteOverall, blackOverall] = await Promise.all([
        this.store.getRatingDetail(record.whiteId, category),
        this.store.getRatingDetail(record.blackId, category),
        this.store.getOverallRating(record.whiteId),
        this.store.getOverallRating(record.blackId),
      ]);
    } catch {
      this.pendingPersist = {
        game: record, white: null, black: null, ratings: null,
        needsRatingCompute: true, nextRetryAt: Date.now() + 5_000,
      };
      return { ratings: null, persisted: false };
    }

    const [newWhite, newBlack] = updateAfterGame(
      whiteDetail,
      blackDetail,
      scoreWhite as 0 | 0.5 | 1,
    );
    const [newWhiteOverall, newBlackOverall] = updateAfterGame(
      whiteOverall,
      blackOverall,
      scoreWhite as 0 | 0.5 | 1,
    );
    const tally = (detail: RatingDetail, score: number): RatingDetail => ({
      ...detail,
      wins: detail.wins + (score === 1 ? 1 : 0),
      draws: detail.draws + (score === 0.5 ? 1 : 0),
      losses: detail.losses + (score === 0 ? 1 : 0),
    });
    const whiteAfter = tally({ ...newWhite, wins: whiteDetail.wins, draws: whiteDetail.draws, losses: whiteDetail.losses }, scoreWhite);
    const blackAfter = tally({ ...newBlack, wins: blackDetail.wins, draws: blackDetail.draws, losses: blackDetail.losses }, 1 - scoreWhite);
    const whiteOverallAfter = tally({ ...newWhiteOverall, wins: whiteOverall.wins, draws: whiteOverall.draws, losses: whiteOverall.losses }, scoreWhite);
    const blackOverallAfter = tally({ ...newBlackOverall, wins: blackOverall.wins, draws: blackOverall.draws, losses: blackOverall.losses }, 1 - scoreWhite);

    // Game record before/after = unified overall (the primary rating);
    // category movement rides along in the payload for detail views.
    record.whiteRatingBefore = whiteOverall.rating;
    record.whiteRatingAfter = whiteOverallAfter.rating;
    record.blackRatingBefore = blackOverall.rating;
    record.blackRatingAfter = blackOverallAfter.rating;
    const ratings: RatingsPayload = {
      white: { before: Math.round(whiteOverall.rating), after: Math.round(whiteOverallAfter.rating) },
      black: { before: Math.round(blackOverall.rating), after: Math.round(blackOverallAfter.rating) },
      overall: {
        white: { before: Math.round(whiteOverall.rating), after: Math.round(whiteOverallAfter.rating) },
        black: { before: Math.round(blackOverall.rating), after: Math.round(blackOverallAfter.rating) },
      },
      category: {
        category,
        white: { before: Math.round(whiteDetail.rating), after: Math.round(whiteAfter.rating) },
        black: { before: Math.round(blackDetail.rating), after: Math.round(blackAfter.rating) },
      },
    };
    // Seat ratings follow immediately so a rematch shows fresh numbers.
    if (this.seats.white.identity?.id === record.whiteId) {
      this.seats.white.identity.rating = ratings.white.after;
    }
    if (this.seats.black.identity?.id === record.blackId) {
      this.seats.black.identity.rating = ratings.black.after;
    }

    try {
      await this.store.applyGameResult(record, whiteAfter, blackAfter, {
        white: whiteOverallAfter,
        black: blackOverallAfter,
      });
      this.persistedGameIds.add(record.id);
      return { ratings, persisted: true };
    } catch (error) {
      if (error instanceof Error && /duplicate|unique|constraint/i.test(error.message)) {
        this.persistedGameIds.add(record.id);
        return { ratings, persisted: true };
      }
      // Ratings are computed but not yet stored: game_over reports them as
      // pending (null) rather than faking, and the alarm retries the write.
      this.pendingPersist = {
        game: record, white: whiteAfter, black: blackAfter,
        overallWhite: whiteOverallAfter, overallBlack: blackOverallAfter,
        ratings,
        needsRatingCompute: false, nextRetryAt: Date.now() + 5_000,
      };
      return { ratings: null, persisted: false };
    }
  }

  /** Retry a failed game-end write (DO alarm). Broadcasts ratings_updated. */
  async retryPendingPersist(now: number): Promise<boolean> {
    const pending = this.pendingPersist;
    if (!pending || !this.store) return false;
    this.pendingPersist = null;
    if (pending.needsRatingCompute) {
      const scoreWhite = pending.game.result === '1-0' ? 1 : pending.game.result === '0-1' ? 0 : 0.5;
      const { ratings, persisted } = await this.computeAndPersist(pending.game, scoreWhite);
      if (persisted && ratings) {
        this.broadcast('ratings_updated', {
          gameId: pending.game.id, ratings, table: this.tableShape(), serverTime: now,
        });
      }
      await this.afterMutation();
      return persisted;
    }
    try {
      await this.store.applyGameResult(
        pending.game,
        pending.white,
        pending.black,
        pending.overallWhite || pending.overallBlack
          ? { white: pending.overallWhite ?? null, black: pending.overallBlack ?? null }
          : undefined,
      );
      this.persistedGameIds.add(pending.game.id);
      if (pending.ratings) {
        this.broadcast('ratings_updated', {
          gameId: pending.game.id, ratings: pending.ratings,
          table: this.tableShape(), serverTime: now,
        });
      }
      await this.afterMutation();
      return true;
    } catch (error) {
      if (error instanceof Error && /duplicate|unique|constraint/i.test(error.message)) {
        this.persistedGameIds.add(pending.game.id);
        await this.afterMutation();
        return true;
      }
      pending.nextRetryAt = now + 30_000;
      this.pendingPersist = pending;
      await this.afterMutation();
      return false;
    }
  }

  /**
   * Settle a finished shared GameState: ratings (rated + ply>=2 only),
   * one store write, game_over broadcast. Returns the broadcast frame.
   */
  private async finishGame(now: number, reasonOverride?: string): Promise<string> {
    const game = this.game!;
    const result = game.result!;
    this.meta.state = 'finished';
    this.finishedAt = now;
    this.rematchDeadline = now + REMATCH_WINDOW_MS;
    this.rematchExpiredNotified = false;
    for (const color of ['white', 'black'] as SeatColor[]) {
      this.seats[color].ready = false;
      this.seats[color].rematch = false;
    }
    const resultString: GameRecord['result'] =
      result.reason === 'aborted'
        ? '*'
        : result.winner === null
          ? '1/2-1/2'
          : result.winner === 'white'
            ? '1-0'
            : '0-1';
    const reason = reasonOverride ?? REASON_MAP[result.reason] ?? result.reason;
    const plyCount = game.moves.length;
    const effectiveRated =
      this.meta.rated &&
      this.meta.initialMs !== null &&
      plyCount >= 2 &&
      result.reason !== 'aborted' &&
      !!game.players.white &&
      !!game.players.black;

    const record: GameRecord = {
      id: game.id,
      tableCode: this.code,
      whiteId: game.players.white?.id ?? null,
      blackId: game.players.black?.id ?? null,
      category: this.meta.category,
      initialMs: this.meta.initialMs,
      incrementMs: this.meta.incrementMs,
      rated: effectiveRated,
      result: resultString,
      reason,
      pgn: exportPgn(game),
      finalFen: game.fen,
      plyCount,
      whiteRatingBefore: null,
      whiteRatingAfter: null,
      blackRatingBefore: null,
      blackRatingAfter: null,
      startedAt: game.startedAtMs ?? game.createdAtMs,
      endedAt: now,
    };

    let ratings: RatingsPayload | null = null;
    let ratingsPending = false;
    if (!this.persistedGameIds.has(game.id)) {
      const outcome = await this.computeAndPersist(record, result.scoreWhite);
      ratings = outcome.ratings;
      ratingsPending = !outcome.persisted && !!this.store;
    }

    return this.broadcast('game_over', {
      gameId: game.id,
      result: resultString,
      reason,
      pgn: record.pgn,
      ratings,
      ...(ratingsPending ? { ratingsPending: true } : {}),
      rated: effectiveRated,
      game: this.gameSnapshot(now),
      table: this.tableShape(),
      clocks: this.clocks(now),
      serverTime: now,
    });
  }

  /* ---------------------------------------------------------------- */
  /* Timers (DO alarm + tests)                                         */
  /* ---------------------------------------------------------------- */

  /** Adjudicate flag-fall at `now`. Returns true if the game ended. */
  async checkTimeout(now: number): Promise<boolean> {
    if (!this.game || this.game.status !== 'active' || this.meta.initialMs === null) {
      return false;
    }
    const reading = readClock(this.game.clock, now);
    if (!reading.flagged) return false;
    const result = claimTimeout(this.game, now);
    if (!result.ok) return false;
    this.game = result.state;
    await this.finishGame(now);
    await this.afterMutation();
    return true;
  }

  /**
   * Expire an unanswered takeback request at `now` (DO alarm, plus lazily
   * on connect / any incoming message so a stale prompt never lingers).
   * Broadcasts takeback_expired. Returns true if a request lapsed.
   */
  async checkTakebackExpiry(now: number): Promise<boolean> {
    if (!this.game || this.game.status !== 'active' || !this.game.takebackOfferBy) {
      return false;
    }
    const result = expireTakebackOffer(this.game, now);
    if (!result.ok || !result.expiredBy) return false;
    this.game = result.state;
    this.broadcast('takeback_expired', {
      by: result.expiredBy,
      offeredBy: result.expiredBy,
      table: this.tableShape(),
      game: this.gameSnapshot(now),
      clocks: this.clocks(now),
      serverTime: now,
    });
    await this.afterMutation();
    return true;
  }

  /** Idle-table lifecycle: waiting 30min closes; finished closes when the
   *  rematch window has passed and nobody is connected. */
  async checkIdle(now: number): Promise<boolean> {
    if (this.meta.state === 'waiting' && now - this.meta.createdAt >= WAITING_IDLE_MS) {
      await this.closeTable(now);
      return true;
    }
    if (this.meta.state === 'finished' && this.rematchDeadline !== null && now >= this.rematchDeadline) {
      if (this.conns.size === 0) {
        await this.closeTable(now);
        return true;
      }
      if (!this.rematchExpiredNotified) {
        this.rematchExpiredNotified = true;
        this.seats.white.rematch = false;
        this.seats.black.rematch = false;
        this.broadcast('presence', {
          seat: 'spectator', connected: true, identity: null,
          spectators: this.spectatorCount, table: this.tableShape(),
          rematchExpired: true, serverTime: now,
        });
        await this.afterMutation();
      }
    }
    return false;
  }

  private async closeTable(now: number): Promise<void> {
    this.meta.state = 'closed';
    this.meta.closedAt = now;
    for (const connState of [...this.conns.values()]) {
      this.sendError(connState, 'table_closed', 'This table has closed.');
      try {
        connState.conn.close(4005, 'table_closed');
      } catch {
        /* ignore */
      }
    }
    this.conns.clear();
    this.byIdentity.clear();
    await this.afterMutation();
  }

  /** Next moment the DO alarm should fire, or null. */
  nextAlarmAt(): number | null {
    const candidates: number[] = [];
    if (this.game?.status === 'active' && this.meta.initialMs !== null) {
      const { clock } = this.game;
      if (clock.running && clock.lastMoveAtMs !== null) {
        const remaining = clock.running === 'white' ? clock.whiteMs : clock.blackMs;
        candidates.push(clock.lastMoveAtMs + remaining);
      }
    }
    if (this.game?.status === 'active' && this.game.takebackOfferedAtMs != null) {
      candidates.push(this.game.takebackOfferedAtMs + TAKEBACK_OFFER_TTL_MS);
    }
    if (this.meta.state === 'waiting') candidates.push(this.meta.createdAt + WAITING_IDLE_MS);
    if (this.meta.state === 'finished' && this.rematchDeadline !== null) {
      candidates.push(this.rematchDeadline);
    }
    if (this.pendingPersist) candidates.push(this.pendingPersist.nextRetryAt);
    return candidates.length ? Math.min(...candidates) : null;
  }

  /* ---------------------------------------------------------------- */
  /* Message dispatch                                                  */
  /* ---------------------------------------------------------------- */

  private rateLimited(times: number[], now: number, windowMs: number, max: number): number {
    while (times.length && times[0]! <= now - windowMs) times.shift();
    if (times.length >= max) return Math.max(1, times[0]! + windowMs - now);
    times.push(now);
    return 0;
  }

  private async badFrame(connState: ConnState, now: number, message: string): Promise<void> {
    connState.badFrames += 1;
    this.sendError(connState, 'bad_frame', message);
    if (connState.badFrames >= 3) {
      try {
        connState.conn.close(4002, 'bad_frame');
      } catch {
        /* ignore */
      }
      await this.disconnect(connState.conn, now);
    }
  }

  async handleMessage(
    conn: RoomConnection,
    raw: string | ArrayBuffer | Uint8Array,
    nowOverride?: number,
  ): Promise<void> {
    const now = nowOverride ?? this.nowFn();
    const connState = this.conns.get(conn);
    if (!connState) return;
    this.lastActivityAt = now;

    if (typeof raw !== 'string') {
      await this.badFrame(connState, now, 'Binary frames are not accepted.');
      return;
    }
    if (new TextEncoder().encode(raw).length > MAX_FRAME_BYTES) {
      await this.badFrame(connState, now, 'Frame exceeds 16 KiB.');
      return;
    }
    let envelope: { type?: unknown; id?: unknown; data?: unknown };
    try {
      envelope = JSON.parse(raw) as typeof envelope;
    } catch {
      await this.badFrame(connState, now, 'Frame is not valid JSON.');
      return;
    }
    if (!envelope || typeof envelope !== 'object' || typeof envelope.type !== 'string') {
      await this.badFrame(connState, now, 'Envelope must be an object with a string type.');
      return;
    }
    const id =
      typeof envelope.id === 'string' && envelope.id.length <= 64 ? envelope.id : undefined;
    if (envelope.id !== undefined && id === undefined) {
      this.sendError(connState, 'bad_frame', 'id must be a string of at most 64 chars.');
      return;
    }
    const data: Record<string, unknown> =
      envelope.data && typeof envelope.data === 'object' && !Array.isArray(envelope.data)
        ? (envelope.data as Record<string, unknown>)
        : {};

    // A stale takeback request lapses before this message is processed,
    // so e.g. a late accept meets "no request" rather than rewinding.
    await this.checkTakebackExpiry(now);

    switch (envelope.type) {
      case 'ping':
        this.send(conn, {
          type: 'pong',
          data: { t: data['t'] ?? null, serverTime: now },
        });
        return;
      case 'join_table':
        await this.onJoinTable(connState, data, now);
        break;
      case 'reconnect':
        this.resync(connState, data['lastSeenSeq'], now);
        break;
      case 'ready':
        await this.onReady(connState, now, id);
        break;
      case 'move':
        await this.onMove(connState, data, now, id);
        break;
      case 'resign':
        await this.onResign(connState, now, id);
        break;
      case 'draw_offer':
        await this.onDraw(connState, now, id, 'offer');
        break;
      case 'draw_accept':
        await this.onDraw(connState, now, id, 'accept');
        break;
      case 'draw_decline':
        await this.onDraw(connState, now, id, 'decline');
        break;
      case 'takeback_offer':
        await this.onTakeback(connState, now, id, 'offer');
        break;
      case 'takeback_accept':
        await this.onTakeback(connState, now, id, 'accept');
        break;
      case 'takeback_decline':
        await this.onTakeback(connState, now, id, 'decline');
        break;
      case 'rematch':
        await this.onRematch(connState, now, id);
        break;
      case 'chat':
        this.onChat(connState, data, now, id);
        break;
      case 'voice_signal':
        this.onVoiceSignal(connState, data, now, id);
        break;
      case 'claim_abandon':
        await this.onClaimAbandon(connState, now, id);
        break;
      default:
        this.sendError(connState, 'unknown_type', `Unknown message type '${envelope.type}'.`, id);
        return;
    }
    await this.afterMutation();
  }

  private async onJoinTable(
    connState: ConnState,
    data: Record<string, unknown>,
    now: number,
  ): Promise<void> {
    const requested = data['seat'];
    if (requested !== undefined && requested !== 'white' && requested !== 'black' && requested !== 'spectator') {
      this.sendError(connState, 'bad_frame', "seat must be 'white', 'black' or 'spectator'.");
      return;
    }
    let changed = false;
    if (requested && requested !== connState.seat) {
      if (requested === 'spectator') {
        if (this.meta.state === 'playing' || this.meta.state === 'finished') {
          this.sendError(connState, 'seat_locked', 'Seats are locked once the game starts.');
          this.sendSnapshot(connState, now);
          return;
        }
        const held = this.seatOfIdentity(connState.identity.id);
        if (held && data['explicitLeave'] !== true) {
          // Never silently downgrade a reserved seat holder to spectator on reconnect/auto-join.
          connState.seat = held;
          this.seats[held].disconnectedAt = null;
          this.resync(connState, data['lastSeenSeq'], now);
          return;
        }
        if (connState.seat !== 'spectator') {
          this.seats[connState.seat] = {
            identity: null, ready: false, rematch: false, disconnectedAt: null,
          };
        }
        connState.seat = 'spectator';
        changed = true;
      } else {
        if (!connState.identity.authenticated) {
          this.sendError(connState, 'unauthorized', 'A guest/account token is required to take a seat.');
          this.sendSnapshot(connState, now);
          return;
        }
        const held = this.seatOfIdentity(connState.identity.id);
        if (held && held !== requested) {
          this.sendError(connState, 'already_seated', 'You already hold the other seat.');
          this.sendSnapshot(connState, now);
          return;
        }
        if (this.seats[requested].identity && this.seats[requested].identity!.id !== connState.identity.id) {
          this.sendError(connState, 'table_full', 'That seat is taken; you are spectating.');
          this.sendSnapshot(connState, now);
          return;
        }
        if (this.meta.state === 'playing' || this.meta.state === 'finished') {
          this.sendError(connState, 'table_full', 'Both seats are taken for this game.');
          this.sendSnapshot(connState, now);
          return;
        }
        if (!held) this.takeSeat(requested, connState.identity);
        connState.seat = requested;
        this.seats[requested].disconnectedAt = null;
        changed = true;
      }
    }
    this.resync(connState, data['lastSeenSeq'], now);
    if (changed) {
      this.broadcastPresence(connState.seat, true, connState.identity, now);
      await this.maybeStart(now);
    }
  }

  private async onReady(connState: ConnState, now: number, id?: string): Promise<void> {
    if (connState.seat === 'spectator') {
      this.sendError(connState, 'not_seated', 'Only seated players can ready up.', id);
      return;
    }
    if (this.meta.state === 'playing') {
      this.sendError(connState, 'game_already_started', 'The game has already started.', id);
      return;
    }
    if (this.meta.state !== 'waiting') {
      this.sendError(connState, 'game_over_already', 'This game is over; offer a rematch instead.', id);
      return;
    }
    this.seats[connState.seat].ready = true;
    this.broadcastPresence(connState.seat, true, connState.identity, now);
    await this.maybeStart(now);
  }

  private async onMove(
    connState: ConnState,
    data: Record<string, unknown>,
    now: number,
    id?: string,
  ): Promise<void> {
    if (!id) {
      this.sendError(connState, 'missing_id', 'move requires a client id for idempotency.');
      return;
    }
    const key = `${connState.identity.id}:${id}`;
    const processed = this.processedMoves.get(key);
    if (processed) {
      try {
        connState.conn.send(processed);
      } catch {
        /* ignore */
      }
      return;
    }
    const remember = (frame: string): void => {
      this.processedMoves.set(key, frame);
      if (this.processedMoves.size > 400) {
        const oldest = this.processedMoves.keys().next().value;
        if (oldest) this.processedMoves.delete(oldest);
      }
    };

    if (connState.seat === 'spectator') {
      remember(this.sendError(connState, 'not_seated', 'Spectators cannot move.', id));
      return;
    }
    const retryAfterMs = this.rateLimited(connState.moveTimes, now, 1_000, 10);
    if (retryAfterMs > 0) {
      this.sendError(connState, 'rate_limited', 'Too many moves.', id, { retryAfterMs });
      return;
    }
    if (!this.game) {
      remember(this.sendError(connState, 'game_not_started', 'The game has not started yet.', id));
      return;
    }
    if (this.game.status === 'finished') {
      remember(this.sendError(connState, 'game_over_already', 'This game is over.', id));
      return;
    }

    const move: MoveInput = {
      from: typeof data['from'] === 'string' ? data['from'] : '',
      to: typeof data['to'] === 'string' ? data['to'] : '',
      ...(data['promotion'] === 'q' || data['promotion'] === 'r' ||
      data['promotion'] === 'b' || data['promotion'] === 'n'
        ? { promotion: data['promotion'] }
        : data['promotion'] !== undefined
          ? { promotion: data['promotion'] as MoveInput['promotion'] }
          : {}),
    };
    const drawOfferBefore = this.game.drawOfferBy;
    const takebackOfferBefore = this.game.takebackOfferBy ?? null;
    const result = applyMove(this.game, connState.identity.id, move, now);

    if (!result.ok && result.error === 'timeout') {
      this.game = result.state;
      remember(await this.finishGame(now));
      return;
    }
    if (!result.ok) {
      const code =
        result.error === 'not_a_player'
          ? 'not_seated'
          : result.error === 'game_not_active'
            ? 'game_not_started'
            : result.error === 'game_already_finished'
              ? 'game_over_already'
              : result.error;
      remember(this.sendError(connState, code, result.message, id));
      return;
    }

    this.game = result.state;
    const frame = this.broadcast('move_applied', {
      move: result.move,
      game: this.gameSnapshot(now),
      clocks: this.clocks(now),
      clientMoveId: id,
      table: this.tableShape(),
      ...(drawOfferBefore && drawOfferBefore !== connState.seat
        ? { drawDeclined: true }
        : {}),
      // Any move cancels a pending takeback request (either side's).
      ...(takebackOfferBefore
        ? { takebackCancelled: true, takebackOfferBy: takebackOfferBefore }
        : {}),
      serverTime: now,
    });
    remember(frame);
    if (this.game.status === 'finished') {
      await this.finishGame(now);
    }
  }

  private async onResign(connState: ConnState, now: number, id?: string): Promise<void> {
    if (connState.seat === 'spectator') {
      this.sendError(connState, 'not_seated', 'Only seated players can resign.', id);
      return;
    }
    if (!this.game) {
      // Pre-start resign = leave the seat (no game exists to resign from).
      const seat = connState.seat;
      this.seats[seat] = { identity: null, ready: false, rematch: false, disconnectedAt: null };
      connState.seat = 'spectator';
      this.sendSnapshot(connState, now);
      this.broadcastPresence('spectator', true, connState.identity, now);
      return;
    }
    if (this.game.status === 'finished') {
      this.sendError(connState, 'game_over_already', 'This game is over.', id);
      return;
    }
    const result = resign(this.game, connState.identity.id, now);
    if (!result.ok) {
      this.sendError(connState, result.error, result.message, id);
      return;
    }
    this.game = result.state;
    await this.finishGame(now);
  }

  private async onDraw(
    connState: ConnState,
    now: number,
    id: string | undefined,
    action: 'offer' | 'accept' | 'decline',
  ): Promise<void> {
    if (connState.seat === 'spectator') {
      this.sendError(connState, 'not_seated', 'Only seated players can negotiate draws.', id);
      return;
    }
    if (!this.game || this.game.status !== 'active') {
      this.sendError(
        connState,
        this.game?.status === 'finished' ? 'game_over_already' : 'game_not_started',
        'No live game for a draw offer.',
        id,
      );
      return;
    }
    const offeredBy = this.game.drawOfferBy;
    const result =
      action === 'offer'
        ? offerDraw(this.game, connState.identity.id, now)
        : action === 'accept'
          ? acceptDraw(this.game, connState.identity.id, now)
          : declineDraw(this.game, connState.identity.id);

    if (!result.ok && result.error === 'timeout') {
      this.game = result.state;
      await this.finishGame(now);
      return;
    }
    if (!result.ok) {
      this.sendError(connState, result.error, result.message, id);
      return;
    }
    this.game = result.state;
    if (this.game.status === 'finished') {
      await this.finishGame(now);
      return;
    }
    if (action === 'offer') {
      this.broadcast('draw_offered', {
        by: connState.seat, table: this.tableShape(),
        game: this.gameSnapshot(now), serverTime: now,
      });
    } else {
      this.broadcast('draw_declined', {
        by: connState.seat, offeredBy, table: this.tableShape(),
        game: this.gameSnapshot(now), serverTime: now,
      });
    }
  }

  /**
   * Takeback (تراجع) negotiation, mirroring onDraw: the shared core owns
   * the rules (limits/cooldown/rewind/clock restore); every outcome is a
   * broadcast so both players and spectators stay in sync, and the
   * broadcast doubles as the requester's ack. takeback_accepted carries
   * the full authoritative snapshot (game + clocks) plus fen/turn/
   * moveCount so the client can rewind without guessing.
   */
  private async onTakeback(
    connState: ConnState,
    now: number,
    id: string | undefined,
    action: 'offer' | 'accept' | 'decline',
  ): Promise<void> {
    if (connState.seat === 'spectator') {
      this.sendError(connState, 'not_seated', 'Only seated players can negotiate takebacks.', id);
      return;
    }
    if (!this.game || this.game.status !== 'active') {
      this.sendError(
        connState,
        this.game?.status === 'finished' ? 'game_over_already' : 'game_not_started',
        'No live game for a takeback request.',
        id,
      );
      return;
    }
    const offeredBy = this.game.takebackOfferBy ?? null;
    const offeredById = offeredBy ? (this.seats[offeredBy].identity?.id ?? null) : null;

    if (action === 'offer') {
      const result = offerTakeback(this.game, connState.identity.id, now);
      if (!result.ok && result.error === 'timeout') {
        this.game = result.state;
        await this.finishGame(now);
        return;
      }
      if (!result.ok) {
        const declinedAt = this.game.takebackLastDeclinedAtMs?.[connState.seat] ?? null;
        this.sendError(connState, result.error, result.message, id, {
          ...(result.error === 'takeback_cooldown' && declinedAt !== null
            ? { retryAfterMs: Math.max(0, declinedAt + TAKEBACK_COOLDOWN_MS - now) }
            : {}),
        });
        return;
      }
      this.game = result.state;
      this.broadcast('takeback_offered', {
        by: connState.seat,
        byId: connState.identity.id,
        expiresAtMs: now + TAKEBACK_OFFER_TTL_MS,
        requestsUsed: this.game.takebackRequests[connState.seat],
        table: this.tableShape(),
        game: this.gameSnapshot(now),
        clocks: this.clocks(now),
        serverTime: now,
      });
      return;
    }

    if (action === 'accept') {
      const result = acceptTakeback(this.game, connState.identity.id, now);
      if (!result.ok && result.error === 'timeout') {
        this.game = result.state;
        await this.finishGame(now);
        return;
      }
      if (!result.ok && result.error === 'takeback_expired') {
        // Normally pre-empted by the lazy expiry in handleMessage; kept
        // so the cleared state is still broadcast if it ever lands here.
        this.game = result.state;
        this.broadcast('takeback_expired', {
          by: offeredBy, offeredBy, table: this.tableShape(),
          game: this.gameSnapshot(now), clocks: this.clocks(now), serverTime: now,
        });
        this.sendError(connState, result.error, result.message, id);
        return;
      }
      if (!result.ok) {
        this.sendError(connState, result.error, result.message, id);
        return;
      }
      this.game = result.state;
      this.broadcast('takeback_accepted', {
        by: result.takebackBy,
        byId: offeredById,
        acceptedBy: connState.seat,
        rewoundPlies: result.rewoundPlies,
        fen: this.game.fen,
        turn: this.game.turn,
        moveCount: this.game.moves.length,
        table: this.tableShape(),
        game: this.gameSnapshot(now),
        clocks: this.clocks(now),
        serverTime: now,
      });
      return;
    }

    // decline (by the opponent) or withdraw (by the requester)
    const result = declineTakeback(this.game, connState.identity.id, now);
    if (!result.ok && result.error === 'takeback_expired') {
      this.game = result.state;
      this.broadcast('takeback_expired', {
        by: offeredBy, offeredBy, table: this.tableShape(),
        game: this.gameSnapshot(now), clocks: this.clocks(now), serverTime: now,
      });
      this.sendError(connState, result.error, result.message, id);
      return;
    }
    if (!result.ok) {
      this.sendError(connState, result.error, result.message, id);
      return;
    }
    this.game = result.state;
    this.broadcast('takeback_declined', {
      by: connState.seat,
      offeredBy: result.offeredBy,
      offeredById,
      reason: result.withdrawn ? 'withdrawn' : 'declined',
      table: this.tableShape(),
      game: this.gameSnapshot(now),
      clocks: this.clocks(now),
      serverTime: now,
    });
  }

  private async onRematch(connState: ConnState, now: number, id?: string): Promise<void> {
    if (connState.seat === 'spectator') {
      this.sendError(connState, 'not_seated', 'Only seated players can rematch.', id);
      return;
    }
    if (this.meta.state !== 'finished' || !this.game || this.game.status !== 'finished') {
      this.sendError(connState, 'game_not_finished', 'Rematch is available after the game ends.', id);
      return;
    }
    if (this.rematchDeadline !== null && now > this.rematchDeadline) {
      this.sendError(connState, 'rematch_expired', 'The rematch window has closed.', id);
      return;
    }
    this.seats[connState.seat].rematch = true;
    if (this.seats.white.rematch && this.seats.black.rematch) {
      await this.startRematch(now);
      return;
    }
    this.broadcast('rematch_offered', {
      by: connState.seat, table: this.tableShape(), serverTime: now,
    });
  }

  private onChat(
    connState: ConnState,
    data: Record<string, unknown>,
    now: number,
    id?: string,
  ): void {
    if (!connState.identity.authenticated) {
      this.sendError(connState, 'unauthorized', 'Anonymous spectators cannot chat.', id);
      return;
    }
    const rawText = data['text'];
    if (typeof rawText !== 'string' || rawText.trim().length === 0) {
      this.sendError(connState, 'empty_chat', 'Chat text must be a non-empty string.', id);
      return;
    }
    if ([...rawText].length > MAX_CHAT_CHARS) {
      this.sendError(connState, 'chat_too_long', `Chat is capped at ${MAX_CHAT_CHARS} chars.`, id);
      return;
    }
    const retryAfterMs = this.rateLimited(connState.chatTimes, now, 10_000, 5);
    if (retryAfterMs > 0) {
      this.sendError(connState, 'rate_limited', 'Chat rate limit: 5 messages per 10s.', id, {
        retryAfterMs,
      });
      return;
    }
    const text = maskProfanity(rawText.replace(/[\u0000-\u001F\u007F]/g, '').trim());
    if (!text) {
      this.sendError(connState, 'empty_chat', 'Chat text must be a non-empty string.', id);
      return;
    }
    const clientMsgId =
      id ?? (typeof data['clientMsgId'] === 'string' && data['clientMsgId'].length <= 64
        ? data['clientMsgId']
        : undefined);
    const message: ChatMessage = {
      msgId: `m-${now.toString(36)}-${this.seq + 1}-${this.chat.length}`,
      ...(clientMsgId ? { clientMsgId } : {}),
      from: {
        id: connState.identity.id,
        name: connState.identity.name,
        country: connState.identity.country,
      },
      seat: connState.seat,
      text,
      serverTime: now,
    };
    this.chat.push(message);
    if (this.chat.length > CHAT_HISTORY_SIZE) {
      this.chat.splice(0, this.chat.length - CHAT_HISTORY_SIZE);
    }
    this.broadcast('chat', { ...message });
  }

  private onVoiceSignal(
    connState: ConnState,
    data: Record<string, unknown>,
    now: number,
    id?: string,
  ): void {
    if (connState.seat === 'spectator') {
      this.sendError(connState, 'not_seated', 'Voice is for the two seated players.', id);
      return;
    }
    const kind = data['kind'];
    if (kind !== 'offer' && kind !== 'answer' && kind !== 'ice' && kind !== 'bye' && kind !== 'mute') {
      this.sendError(connState, 'bad_frame', "voice_signal kind must be offer|answer|ice|bye|mute.", id);
      return;
    }
    const payload = data['payload'] ?? null;
    let payloadBytes = 0;
    try {
      payloadBytes = new TextEncoder().encode(JSON.stringify(payload) ?? '').length;
    } catch {
      this.sendError(connState, 'bad_frame', 'voice_signal payload must be JSON-safe.', id);
      return;
    }
    if (payloadBytes > MAX_VOICE_PAYLOAD_BYTES) {
      this.sendError(connState, 'payload_too_large', 'voice_signal payload exceeds 8 KiB.', id);
      return;
    }
    const retryAfterMs = this.rateLimited(connState.voiceTimes, now, 10_000, 60);
    if (retryAfterMs > 0) {
      this.sendError(connState, 'rate_limited', 'Too many voice signals.', id, { retryAfterMs });
      return;
    }
    const opponentColor: SeatColor = connState.seat === 'white' ? 'black' : 'white';
    const opponentId = this.seats[opponentColor].identity?.id;
    const opponentConn = opponentId ? this.byIdentity.get(opponentId) : undefined;
    if (!opponentConn || opponentConn.seat !== opponentColor) {
      this.sendError(connState, 'opponent_not_connected', 'The other player is not connected.', id);
      return;
    }
    // Relay ONLY to the other seated player — spectators never see signalling.
    this.send(opponentConn.conn, {
      type: 'voice_signal',
      data: {
        from: connState.seat,
        fromSeat: connState.seat,
        fromId: connState.identity.id,
        kind,
        payload,
        serverTime: now,
      },
    });
  }

  private async onClaimAbandon(connState: ConnState, now: number, id?: string): Promise<void> {
    if (connState.seat === 'spectator') {
      this.sendError(connState, 'not_seated', 'Only seated players can claim abandonment.', id);
      return;
    }
    if (!this.game || this.game.status !== 'active') {
      this.sendError(connState, 'game_not_started', 'No live game to claim.', id);
      return;
    }
    const opponentColor: SeatColor = connState.seat === 'white' ? 'black' : 'white';
    const opponent = this.seats[opponentColor];
    const opponentConn = opponent.identity
      ? this.byIdentity.get(opponent.identity.id)
      : undefined;
    const awayFor =
      opponent.disconnectedAt !== null ? now - opponent.disconnectedAt : null;
    if (!opponent.identity || (opponentConn && opponentConn.seat === opponentColor) || awayFor === null || awayFor < ABANDON_AFTER_MS) {
      this.sendError(connState, 'abandon_not_available', 'Opponent has not been away for 60s.', id, {
        ...(awayFor !== null && awayFor >= 0
          ? { retryAfterMs: Math.max(0, ABANDON_AFTER_MS - awayFor) }
          : {}),
      });
      return;
    }
    // Finish via the opponent's resign path, then override the reason.
    // (If the claimant's own flag already fell, the timeout result stands.)
    const result = resign(this.game, opponent.identity.id, now);
    if (!result.ok) {
      this.sendError(connState, result.error, result.message, id);
      return;
    }
    this.game = result.state;
    const timedOut = this.game.result?.reason === 'timeout' ||
      this.game.result?.reason === 'timeout_vs_insufficient_material';
    if (!timedOut && this.game.result) {
      this.game.result = {
        ...this.game.result,
        reason: 'abandoned' as unknown as ResultReason,
      };
      await this.finishGame(now, 'abandoned');
    } else {
      await this.finishGame(now);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Serialization (DO storage)                                        */
  /* ---------------------------------------------------------------- */

  serialize(): SerializedRoom {
    return {
      version: 1,
      meta: {
        ...this.meta,
        whiteId: this.seats.white.identity?.id ?? null,
        blackId: this.seats.black.identity?.id ?? null,
        spectators: this.spectatorCount,
        white: this.seats.white.identity
          ? {
              id: this.seats.white.identity.id,
              name: this.seats.white.identity.name,
              country: this.seats.white.identity.country,
              isGuest: this.seats.white.identity.isGuest,
              rating: this.seats.white.identity.rating,
            }
          : null,
        black: this.seats.black.identity
          ? {
              id: this.seats.black.identity.id,
              name: this.seats.black.identity.name,
              country: this.seats.black.identity.country,
              isGuest: this.seats.black.identity.isGuest,
              rating: this.seats.black.identity.rating,
            }
          : null,
      },
      seats: JSON.parse(JSON.stringify(this.seats)) as Record<SeatColor, SeatState>,
      game: this.game ? (JSON.parse(JSON.stringify(this.game)) as GameState) : null,
      seq: this.seq,
      log: [...this.log],
      chat: [...this.chat],
      processedMoves: [...this.processedMoves.entries()],
      finishedAt: this.finishedAt,
      rematchDeadline: this.rematchDeadline,
      rematchExpiredNotified: this.rematchExpiredNotified,
      pendingPersist: this.pendingPersist
        ? (JSON.parse(JSON.stringify(this.pendingPersist)) as PendingPersist)
        : null,
      persistedGameIds: [...this.persistedGameIds],
      lastActivityAt: this.lastActivityAt,
    };
  }

  static restore(
    data: SerializedRoom,
    opts: { store?: Store | null; now?: () => number; onChange?: () => void },
  ): TableRoom {
    const room = new TableRoom({
      meta: data.meta,
      store: opts.store,
      now: opts.now,
      onChange: opts.onChange,
    });
    room.seats = data.seats;
    room.game = data.game;
    room.seq = data.seq;
    room.log = data.log;
    room.chat = data.chat;
    room.processedMoves = new Map(data.processedMoves);
    room.finishedAt = data.finishedAt;
    room.rematchDeadline = data.rematchDeadline;
    room.rematchExpiredNotified = data.rematchExpiredNotified;
    room.pendingPersist = data.pendingPersist;
    room.persistedGameIds = new Set(data.persistedGameIds);
    room.lastActivityAt = data.lastActivityAt;
    room.lastSyncedMeta = room.persistentMetaKey();
    return room;
  }
}
