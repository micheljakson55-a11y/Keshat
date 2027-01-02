/**
 * Keshat online client — guest identity, REST API, table WebSocket.
 *
 * Built against the Phase 2 backend contract (docs/protocol.md + the API
 * shapes agreed with the worker agent). Everything here degrades
 * gracefully when /api is unreachable (e.g. the static-only deploy before
 * the worker ships): callers get an {@link OnlineError} with
 * `kind: 'offline'` and the app keeps working vs the bot. Nothing in this
 * module touches the network on import — online starts only on an
 * explicit user action (tables tab, quick match, invite link).
 *
 * Identity: guests are full citizens. On first online use we POST
 * /api/guest with the profile name + chosen experience (which seeds the
 * unified rating for a new guest) and keep the token in localStorage,
 * so the same guest (and seat, and rating) survives refreshes and
 * reconnects. Country is automatic — the server derives the flag from
 * the connection and the client never sends one. Signing in later only
 * saves progress.
 */
import { isExperienceLevel, type ExperienceLevel } from '../shared/rating';

export type { ExperienceLevel };

/**
 * Public front door is keshat.pages.dev (clean link to share); the online
 * API lives on the Worker origin. On the Pages host, call the Worker
 * cross-origin (the Worker allows exactly this Origin via ALLOWED_ORIGIN).
 * Everywhere else (Worker origin, localhost) the API is same-origin.
 */
export function apiBaseForHost(hostname: string): string {
  return hostname === 'keshat.pages.dev'
    ? 'https://keshat.a4lynx.workers.dev'
    : '';
}

function apiBase(): string {
  return typeof window === 'undefined' ? '' : apiBaseForHost(window.location.hostname);
}

export type Seat = 'white' | 'black' | 'spectator';
export type SeatColor = 'white' | 'black';

export interface OnlineUser {
  id: string;
  name: string;
  /** Automatic flag from the server (connection country); never client-sent. */
  country: string | null;
  isGuest: boolean;
  /** Unified overall rating (same value as ratings.overall). */
  rating?: number;
  experience?: ExperienceLevel | null;
  /** Google profile photo when signed in; null/absent = default avatar. */
  avatarUrl?: string | null;
  ratings: { bullet: number; blitz: number; rapid: number; classical: number; overall?: number };
  overallGames?: number;
  overallWins?: number;
  overallDraws?: number;
  overallLosses?: number;
}

export interface AuthConfig {
  googleConfigured: boolean;
  googleClientId: string | null;
}

export interface GoogleAuthResult {
  user: OnlineUser;
  claimed: boolean;
  existingAccountConflict: boolean;
  previousGuestRating: number | null;
}

export interface OnlinePlayer {
  id: string;
  name: string;
  country: string | null;
  /** Unified overall rating. */
  rating: number;
  isGuest: boolean;
  connected: boolean;
  avatarUrl?: string | null;
}

export interface OnlineTimeControl {
  /** null = untimed (casual) table */
  initialMs: number | null;
  incrementMs: number;
  category?: string;
}

/** One row of GET /api/tables. `seats` values are truthy when occupied. */
export interface TableSummary {
  code: string;
  state: string;
  rated: boolean;
  visibility?: string;
  createdAt?: number;
  timeControl: OnlineTimeControl;
  host: { name: string; country: string; rating: number } | null;
  seats: { white: unknown; black: unknown };
  spectators: number;
}

/** Full table object inside a snapshot / GET /api/tables/:code. */
export interface TableInfo {
  code: string;
  state: string;
  rated: boolean;
  visibility?: string;
  timeControl: OnlineTimeControl;
  seats: { white: OnlinePlayer | boolean | null; black: OnlinePlayer | boolean | null };
  /** Authenticated caller's reserved seat returned by GET /api/tables/:code. */
  yourSeat?: SeatColor | null;
  /** {white,black} booleans, an array of seats, or a seat — normalized by callers. */
  ready?: unknown;
  rematch?: unknown;
  spectators?: number;
  drawOfferBy?: SeatColor | null;
}

export interface OnlineMove {
  san: string;
  from: string;
  to: string;
  promotion?: string;
}

export interface OnlineClock {
  whiteMs: number;
  blackMs: number;
  /** Server epoch ms when the clock last switched; null before the game starts. */
  lastMoveAtMs: number | null;
  running: SeatColor | null;
}

/** The server's authoritative game (src/shared/types.ts GameState shape). */
export interface OnlineGame {
  fen: string;
  moves: OnlineMove[];
  clock: OnlineClock;
  turn: SeatColor;
  status: string;
  result: unknown;
  players?: unknown;
  drawOfferBy?: SeatColor | null;
  rematchOfferBy?: SeatColor | null;
}

export interface OnlineChatEntry {
  msgId?: string;
  clientMsgId?: string;
  from: { id: string; name: string; country: string };
  seat: Seat;
  text: string;
  serverTime: number;
}

export interface SnapshotData {
  table: TableInfo;
  game: OnlineGame | null;
  you: { userId: string; seat: Seat };
  seq: number;
  chat: OnlineChatEntry[];
  serverTime: number;
}

export class OnlineError extends Error {
  readonly kind: 'offline' | 'http';
  readonly status: number;
  readonly code: string;
  readonly retryAfterMs: number;
  constructor(kind: 'offline' | 'http', message: string, status = 0, code = '', retryAfterMs = 0) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
  get offline(): boolean {
    return this.kind === 'offline';
  }
}

const TOKEN_KEY = 'keshat-online-token-v1';
const USER_KEY = 'keshat-online-user-v1';
const ONBOARDED_KEY = 'keshat-onboarded-v1';
const EXPERIENCE_KEY = 'keshat-experience-v1';

/** Experience chosen at onboarding, kept locally to seed new identities. */
export function storedExperience(): ExperienceLevel | null {
  const raw = storageGet(EXPERIENCE_KEY);
  return isExperienceLevel(raw) ? raw : null;
}

export function saveExperience(experience: ExperienceLevel): void {
  storageSet(EXPERIENCE_KEY, experience);
}

function storageGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function storageSet(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* private mode — session-only guest */ }
}
function storageRemove(key: string): void {
  try { localStorage.removeItem(key); } catch { /* ignore */ }
}

export function storedToken(): string | null {
  return storageGet(TOKEN_KEY);
}

export function storedUser(): OnlineUser | null {
  try {
    const raw = storageGet(USER_KEY);
    return raw ? (JSON.parse(raw) as OnlineUser) : null;
  } catch {
    return null;
  }
}

function saveIdentity(token: string, user: OnlineUser): void {
  storageSet(TOKEN_KEY, token);
  storageSet(USER_KEY, JSON.stringify(user));
}

function clearIdentity(): void {
  storageRemove(TOKEN_KEY);
  storageRemove(USER_KEY);
}

export function hasCompletedOnboarding(): boolean {
  return storageGet(ONBOARDED_KEY) === '1';
}

export function markOnboardingComplete(): void {
  storageSet(ONBOARDED_KEY, '1');
}

export function saveStoredUser(user: OnlineUser): void {
  storageSet(USER_KEY, JSON.stringify(user));
}

export async function fetchAuthConfig(): Promise<AuthConfig> {
  try {
    const data = await api<{ googleConfigured?: boolean; googleClientId?: string | null }>('/api/health');
    return {
      googleConfigured: Boolean(data.googleConfigured && data.googleClientId),
      googleClientId: typeof data.googleClientId === 'string' && data.googleClientId ? data.googleClientId : null,
    };
  } catch {
    return { googleConfigured: false, googleClientId: null };
  }
}

export async function signInWithGoogle(
  credential: string,
  experience?: ExperienceLevel | null,
): Promise<GoogleAuthResult> {
  const exp = experience ?? storedExperience();
  const data = await api<{
    token: string;
    user: OnlineUser;
    claimed?: boolean;
    existingAccountConflict?: boolean;
    previousGuestRating?: number | null;
  }>('/api/auth/google', {
    method: 'POST',
    // Experience seeds ONLY a brand-new Google account; the server
    // ignores it for existing accounts and guest claims.
    body: JSON.stringify({ credential, ...(exp ? { experience: exp } : {}) }),
  }, true);
  saveIdentity(data.token, data.user);
  markOnboardingComplete();
  return {
    user: data.user,
    claimed: Boolean(data.claimed),
    existingAccountConflict: Boolean(data.existingAccountConflict),
    previousGuestRating: typeof data.previousGuestRating === 'number' ? data.previousGuestRating : null,
  };
}

async function api<T>(path: string, init: RequestInit = {}, auth = false): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (auth) {
    const token = storedToken();
    if (token) headers.authorization = `Bearer ${token}`;
  }
  let res: Response;
  try {
    res = await fetch(`${apiBase()}${path}`, { ...init, headers: { ...headers, ...(init.headers as object) } });
  } catch {
    // Network failure, DNS, or a static host with no /api at all.
    throw new OnlineError('offline', `Cannot reach ${path}`);
  }
  const text = await res.text().catch(() => '');
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (!res.ok) {
    // A static host answering /api/* with index.html (SPA fallback) or a
    // plain 404 means "no backend here yet", not a real API error.
    const looksLikeApi = body !== null && typeof body === 'object';
    if (!looksLikeApi && (res.status === 404 || res.status === 405 || res.status === 501)) {
      throw new OnlineError('offline', `No backend at ${path} (${res.status})`, res.status);
    }
    const code = looksLikeApi && 'code' in (body as Record<string, unknown>)
      ? String((body as Record<string, unknown>).code)
      : looksLikeApi && 'error' in (body as Record<string, unknown>)
        ? String((body as Record<string, unknown>).error)
        : '';
    throw new OnlineError('http', `API ${path} failed (${res.status})`, res.status, code);
  }
  if (body === null || typeof body !== 'object') {
    // 200 but not JSON — almost certainly a static SPA fallback page.
    throw new OnlineError('offline', `No backend at ${path} (non-JSON response)`, res.status);
  }
  return body as T;
}

/**
 * Make sure we have a guest identity, creating one from the profile
 * name + experience on first online use. A stored token is validated
 * with GET /api/me (which also refreshes the automatic flag); if the
 * server no longer knows it (401), a fresh guest is created. Country
 * is never sent — the server derives it from the connection. Offline
 * errors propagate — the caller shows the honest "online needs the
 * server" note and bot play continues.
 */
export async function ensureGuest(
  name: string,
  experience?: ExperienceLevel | null,
): Promise<OnlineUser> {
  const token = storedToken();
  if (token) {
    try {
      const { user } = await api<{ user: OnlineUser }>('/api/me', {}, true);
      storageSet(USER_KEY, JSON.stringify(user));
      // Keep the server name in step with the local profile.
      if (name && user.name !== name) {
        return patchMe(name).catch(() => user);
      }
      return user;
    } catch (err) {
      if (err instanceof OnlineError && err.status === 401) {
        clearIdentity(); // stale token — fall through and re-create
      } else {
        throw err;
      }
    }
  }
  const exp = experience ?? storedExperience();
  const created = await api<{ token: string; user: OnlineUser }>('/api/guest', {
    method: 'POST',
    body: JSON.stringify({ name, ...(exp ? { experience: exp } : {}) }),
  });
  saveIdentity(created.token, created.user);
  return created.user;
}

/** PATCH accepts {name} only — country/experience are server-owned. */
export async function patchMe(name: string): Promise<OnlineUser> {
  const { user } = await api<{ user: OnlineUser }>('/api/me', {
    method: 'PATCH',
    body: JSON.stringify({ name }),
  }, true);
  storageSet(USER_KEY, JSON.stringify(user));
  return user;
}

/**
 * Profile name changed locally: mirror it to the server guest, but
 * only if a guest already exists — editing your profile must not by
 * itself create an online identity or fail when offline.
 */
export function syncProfileIfGuest(name: string): void {
  if (!storedToken()) return;
  const known = storedUser();
  if (known && known.name === name) return;
  void patchMe(name).catch(() => { /* offline — next online use re-syncs */ });
}

export async function listTables(): Promise<TableSummary[]> {
  const data = await api<{ tables: TableSummary[] }>('/api/tables', {}, true);
  return Array.isArray(data.tables) ? data.tables : [];
}

export interface CreateTableInput {
  /** null = untimed; untimed tables must be casual */
  initialMs: number | null;
  incrementMs: number;
  rated: boolean;
  visibility: 'public' | 'private';
  seat: SeatColor | 'random';
}

export async function createTable(
  input: CreateTableInput,
): Promise<{ code: string; table: TableInfo & { seat?: SeatColor } }> {
  return api('/api/tables', { method: 'POST', body: JSON.stringify(input) }, true);
}

export async function getTable(code: string): Promise<TableInfo> {
  const data = await api<{ table: TableInfo } | TableInfo>(
    `/api/tables/${encodeURIComponent(code)}`, {}, true,
  );
  return (data as { table?: TableInfo }).table ?? (data as TableInfo);
}

export async function quickMatch(input: {
  initialMs: number;
  incrementMs: number;
  rated: boolean;
}): Promise<{ code: string; matched: boolean; seat?: SeatColor }> {
  return api('/api/quickmatch', { method: 'POST', body: JSON.stringify(input) }, true);
}

export async function requestWsTicket(code: string, seat: Seat): Promise<string> {
  const data = await api<{ ticket: string; expiresAt: number }>(
    `/api/tables/${encodeURIComponent(code)}/ws-ticket`,
    { method: 'POST', body: JSON.stringify({ seat }) },
    true,
  );
  return data.ticket;
}

export async function logout(): Promise<void> {
  if (storedToken()) {
    await api('/api/logout', { method: 'POST' }, true).catch(() => { /* clear local even if offline */ });
  }
  clearIdentity();
}

export async function revokeAllSessions(): Promise<void> {
  if (storedToken()) {
    await api('/api/sessions/revoke-all', { method: 'POST' }, true).catch(() => { /* ignore */ });
  }
  clearIdentity();
}

export type ReportCategory = 'cheating' | 'abuse' | 'spam' | 'other';

export async function submitReport(input: {
  reportedId?: string | null;
  tableCode?: string | null;
  gameId?: string | null;
  category: ReportCategory;
  detail?: string;
}): Promise<{ ok: boolean; id: string }> {
  return api('/api/reports', { method: 'POST', body: JSON.stringify(input) }, true);
}

export interface ServerGameRecord {
  id: string;
  tableCode: string;
  whiteId: string | null;
  blackId: string | null;
  category: string;
  initialMs: number | null;
  incrementMs: number;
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

export async function listServerGames(limit = 20, offset = 0): Promise<ServerGameRecord[]> {
  if (!storedToken()) return [];
  const data = await api<{ games: ServerGameRecord[] }>(
    `/api/games?limit=${encodeURIComponent(limit)}&offset=${encodeURIComponent(offset)}`,
    {},
    true,
  );
  return Array.isArray(data.games) ? data.games : [];
}

export async function getServerGame(id: string): Promise<ServerGameRecord> {
  const data = await api<{ game: ServerGameRecord }>(
    `/api/games/${encodeURIComponent(id)}`,
    {},
    true,
  );
  return data.game;
}

/** Invite link a friend opens straight into the table. */
export function inviteUrl(code: string): string {
  return `${window.location.origin}/?table=${encodeURIComponent(code)}`;
}

/** Arabic share text for the invite link (WhatsApp / share sheet / copy). */
export function inviteShareText(code: string): string {
  return `يلا نلعب شطرنج؟ جهزت لك طاولة، ادخل من الرابط ونبدأ.\n${inviteUrl(code)}`;
}

export function whatsappShareUrl(code: string): string {
  return `https://wa.me/?text=${encodeURIComponent(inviteShareText(code))}`;
}

/* ------------------------------------------------------------------ */
/* Table WebSocket                                                     */
/* ------------------------------------------------------------------ */

export type ConnectionStatus = 'connecting' | 'open' | 'reconnecting' | 'closed' | 'failed';

export interface TableConnectionHandlers {
  /** Every server event (snapshot, move_applied, chat, …), seq-deduped. */
  onEvent: (type: string, data: Record<string, unknown>, seq: number | null) => void;
  onStatus: (status: ConnectionStatus, detail?: { code?: number; reason?: string }) => void;
}

interface Envelope {
  type: string;
  id?: string;
  seq?: number;
  data?: Record<string, unknown>;
}

let idCounter = 0;
export function nextClientId(prefix = 'c'): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter}`;
}

/**
 * One seat at one table over WebSocket, protocol v1.
 *
 * - Sends join_table {seat, lastSeenSeq} on every (re)connect; the
 *   server answers with a snapshot or a replay of missed events.
 * - Tracks lastSeenSeq, drops duplicates (seq ≤ lastSeenSeq), and asks
 *   for a resync when a gap appears (the event itself is still
 *   delivered — state-bearing events are self-contained).
 * - Auto-reconnects with backoff (1s → 15s cap) until close() is
 *   called or the server closes with a terminal code (4000 replaced,
 *   4001 unauthorized, 4004 bad version).
 * - Messages sent while the socket is down are queued and flushed
 *   after join_table; moves carry idempotency ids, so a re-sent move
 *   can never apply twice.
 */
export class TableConnection {
  readonly code: string;
  private readonly seat: Seat;
  private readonly handlers: TableConnectionHandlers;
  private ws: WebSocket | null = null;
  private queue: string[] = [];
  private lastSeenSeq = 0;
  private attempts = 0;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private intentionalClose = false;
  private gapResyncFor = -1;
  status: ConnectionStatus = 'connecting';

  constructor(code: string, seat: Seat, handlers: TableConnectionHandlers) {
    this.code = code;
    this.seat = seat;
    this.handlers = handlers;
  }

  connect(): void {
    this.intentionalClose = false;
    this.openSocket();
  }

  private setStatus(status: ConnectionStatus, detail?: { code?: number; reason?: string }): void {
    this.status = status;
    this.handlers.onStatus(status, detail);
  }

  private openSocket(): void {
    void this.connectWithTicket();
  }

  private async connectWithTicket(): Promise<void> {
    if (this.intentionalClose) return;
    this.setStatus(this.attempts === 0 ? 'connecting' : 'reconnecting');

    const token = storedToken();
    let ticketQuery = '';
    if (token) {
      try {
        const ticket = await requestWsTicket(this.code, this.seat);
        if (this.intentionalClose) return;
        ticketQuery = `&ticket=${encodeURIComponent(ticket)}`;
      } catch (err) {
        if (this.intentionalClose) return;
        if (err instanceof OnlineError && (err.status === 401 || err.status === 403 || err.status === 404 || err.status === 410)) {
          this.setStatus('failed', { code: err.status === 401 ? 4001 : 4005, reason: err.code });
          return;
        }
        this.scheduleReconnect();
        return;
      }
    }

    const base = apiBase();
    const wsHost = base ? new URL(base).host : window.location.host;
    const proto = base || window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${wsHost}/api/tables/${encodeURIComponent(this.code)}/ws`
      + `?seat=${this.seat}&v=1${ticketQuery}`;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      this.attempts = 0;
      // join_table must be the first frame on the wire, before any
      // status callback can send (e.g. auto-ready).
      this.rawSend('join_table', { seat: this.seat, lastSeenSeq: this.lastSeenSeq });
      const queued = this.queue;
      this.queue = [];
      for (const frame of queued) ws.send(frame);
      this.setStatus('open');
      this.startPing();
    });

    ws.addEventListener('message', (ev) => {
      if (this.ws !== ws || typeof ev.data !== 'string') return;
      let env: Envelope;
      try {
        env = JSON.parse(ev.data) as Envelope;
      } catch {
        return;
      }
      if (!env || typeof env.type !== 'string') return;
      const data = (env.data ?? {}) as Record<string, unknown>;
      const seq = typeof env.seq === 'number'
        ? env.seq
        : env.type === 'snapshot' && typeof data.seq === 'number'
          ? (data.seq as number)
          : null;
      if (seq !== null) {
        if (env.type !== 'snapshot' && seq <= this.lastSeenSeq && this.lastSeenSeq > 0) {
          return; // duplicate from a reconnect boundary
        }
        if (env.type !== 'snapshot' && this.lastSeenSeq > 0 && seq > this.lastSeenSeq + 1
          && this.gapResyncFor !== this.lastSeenSeq) {
          this.gapResyncFor = this.lastSeenSeq;
          this.rawSend('reconnect', { lastSeenSeq: this.lastSeenSeq });
        }
        this.lastSeenSeq = Math.max(this.lastSeenSeq, seq);
      }
      // Direct replies (error/pong) may carry the client id they answer.
      if (env.id && data.refId === undefined) data.refId = env.id;
      this.handlers.onEvent(env.type, data, seq);
    });

    ws.addEventListener('close', (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.stopPing();
      if (this.intentionalClose) {
        this.setStatus('closed');
        return;
      }
      if (ev.code === 4000 || ev.code === 4001 || ev.code === 4004 || ev.code === 4005) {
        // replaced / unauthorized / protocol version — retrying won't help
        this.setStatus('failed', { code: ev.code, reason: ev.reason });
        return;
      }
      this.scheduleReconnect();
    });

    ws.addEventListener('error', () => {
      // The close event that follows drives reconnect; nothing to do here.
    });
  }

  private scheduleReconnect(): void {
    if (this.intentionalClose) return;
    this.attempts += 1;
    this.setStatus(this.attempts > 6 ? 'closed' : 'reconnecting');
    const delay = Math.min(15_000, 1000 * 2 ** Math.min(this.attempts - 1, 4));
    if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.intentionalClose) this.openSocket();
    }, delay);
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = window.setInterval(() => {
      this.rawSend('ping', { t: Date.now() });
    }, 25_000);
  }

  private stopPing(): void {
    if (this.pingTimer) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private rawSend(type: string, data: Record<string, unknown>, id?: string): boolean {
    const frame = JSON.stringify(id ? { type, id, data } : { type, data });
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(frame);
      return true;
    }
    // Never queue ephemeral/noisy frames (ping, voice_signal, chat) across disconnects;
    // chat callers display an honest failed+retry state when offline.
    if (type !== 'ping' && type !== 'voice_signal' && type !== 'chat' && this.queue.length < 25) {
      this.queue.push(frame);
    }
    return false;
  }

  /** Send a protocol message. Returns the client id (for move/chat acks). */
  send(type: string, data: Record<string, unknown> = {}, id?: string): string {
    const clientId = id ?? nextClientId(type);
    this.rawSend(type, data, clientId);
    return clientId;
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  close(): void {
    this.intentionalClose = true;
    if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.stopPing();
    this.queue = [];
    try { this.ws?.close(); } catch { /* already gone */ }
    this.ws = null;
    this.setStatus('closed');
  }
}
