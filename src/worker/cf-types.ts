/**
 * Minimal local stand-ins for the Cloudflare Workers runtime surface we use.
 * `@cloudflare/workers-types` is intentionally not a dependency (Phase 2
 * constraint: no new deps), so the shapes we rely on are declared here.
 * They follow the real APIs; swapping in the official types later should be
 * a delete-and-import change.
 */

/** Server end of a WebSocketPair, as used with the DO hibernation API. */
export interface ServerWebSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}

export interface DurableObjectStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<boolean>;
  setAlarm(scheduledTime: number): Promise<void>;
  deleteAlarm(): Promise<void>;
}

export interface DurableObjectState {
  storage: DurableObjectStorage;
  acceptWebSocket(ws: ServerWebSocket): void;
  getWebSockets(): ServerWebSocket[];
  blockConcurrencyWhile?<T>(callback: () => Promise<T>): Promise<T>;
}

export interface DurableObjectStub {
  fetch(request: Request): Promise<Response>;
}

export interface DurableObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStub;
}

/** Subset of the D1 API used by D1Store (prepare/bind/first/all/run/batch). */
export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<unknown[]>;
}

/** Bindings the Worker/DO expect (wrangler config is the coordinator's). */
export interface WorkerEnv {
  /** Per-table Durable Object namespace (class TableDO). */
  TABLE_DO?: DurableObjectNamespace;
  /** D1 database; when absent the Worker falls back to an in-memory store. */
  DB?: D1Database;
  /** Google OAuth client id; when absent /api/auth/google returns 501. */
  GOOGLE_CLIENT_ID?: string;
  /** Extra exact Origin allowed by CORS (same-origin is always allowed). */
  ALLOWED_ORIGIN?: string;
  /** Workers Static Assets binding: serves the PWA for non-/api paths. */
  ASSETS?: { fetch(request: Request): Promise<Response> };
  [key: string]: unknown;
}

/**
 * Subset of Cloudflare's request.cf properties we read. `country` is the
 * ISO 3166-1 alpha-2 code Cloudflare derived from the client IP ('XX' =
 * unknown, 'T1' = Tor); it is the only trusted source for a user's flag.
 */
export interface CloudflareRequestCf {
  country?: string;
  [key: string]: unknown;
}

/** A fetch Request as seen inside a Worker (cf is absent in Node/tests). */
export type CfRequest = Request & { cf?: CloudflareRequestCf };

declare global {
  // Workers-only global; absent in Node (tests never construct a pair).
  const WebSocketPair: new () => { 0: ServerWebSocket; 1: ServerWebSocket };
}
