/**
 * كشات — Table Durable Object: one instance = one majlis table.
 *
 * Thin Cloudflare adapter around the transport-agnostic TableRoom
 * (table-core.ts), which holds all protocol/game logic and is unit-tested
 * in Node. This class only:
 *  - accepts WebSocket upgrades forwarded by the Worker (identity already
 *    verified there, passed in X-Keshat-* internal headers — the DO trusts
 *    only those, never client messages, for identity),
 *  - uses the hibernation API (idle tables cost ~nothing); per-connection
 *    identity/seat ride in the socket attachment so they survive eviction,
 *  - persists the serialized room to DO storage after every mutation and
 *    restores it on wake, re-registering hibernated sockets,
 *  - arms the DO alarm for flag-fall / idle close / rematch expiry /
 *    game-end write retry (room.nextAlarmAt()).
 *
 * Room boot order on first connect: DO storage → X-Keshat-Table-Meta header
 * (Worker passes the tables_meta row it just read/created, so a brand-new
 * table needs no extra D1 read) → D1 tables_meta via env.DB. The header is
 * only a boot hint: once the room exists in storage, storage wins.
 */
import type {
  DurableObjectState,
  ServerWebSocket,
  WorkerEnv,
} from './cf-types';
import { D1Store, type RoomMetaRecord, type Store } from './store';
import {
  TableRoom,
  type RoomIdentity,
  type SeatRequest,
  type SerializedRoom,
} from './table-core';

export type { WorkerEnv } from './cf-types';
export type { ServerWebSocket } from './cf-types';

const ROOM_KEY = 'room-v1';

interface ConnectionAttachment {
  identity: RoomIdentity;
  seat: SeatRequest;
}

function decodeHeader(value: string | null): string | null {
  if (value === null) return null;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export class TableDO {
  private readonly state: DurableObjectState;
  private readonly env: WorkerEnv;
  private room: TableRoom | null = null;
  private loading: Promise<void> | null = null;
  /** True once hibernated sockets have been re-registered into the room. */
  private socketsRestored = false;
  private persistChain: Promise<void> = Promise.resolve();

  constructor(state: DurableObjectState, env: WorkerEnv) {
    this.state = state;
    this.env = env;
  }

  private store(): Store | null {
    return this.env.DB ? new D1Store(this.env.DB) : null;
  }

  private persistFailures = 0;

  private persist(): Promise<void> {
    // Serialize writes so an older fire-and-forget persist can never
    // overwrite a newer state. Critically, swallow errors on the chain
    // itself so a single transient storage failure never poisons all
    // subsequent writes.
    this.persistChain = this.persistChain.then(async () => {
      if (!this.room) return;
      try {
        await this.state.storage.put(ROOM_KEY, this.room.serialize());
        this.persistFailures = 0;
        const alarmAt = this.room.nextAlarmAt();
        if (alarmAt !== null) {
          await this.state.storage.setAlarm(Math.max(alarmAt, Date.now() + 250));
        } else {
          await this.state.storage.deleteAlarm();
        }
      } catch (err) {
        this.persistFailures += 1;
        console.error(`keshat table-do persist failed (attempt ${this.persistFailures})`, err);
        // Bounded retry alarm so transient DO storage hiccups self-heal.
        if (this.persistFailures <= 5) {
          const retryMs = Math.min(30_000, 500 * 2 ** (this.persistFailures - 1));
          try {
            await this.state.storage.setAlarm(Date.now() + retryMs);
          } catch {
            /* storage unavailable; next mutation retries */
          }
        }
      }
    });
    return this.persistChain;
  }

  /**
   * Load (or create) the room. `metaHint` is the Worker's tables_meta row
   * for a first connect; `code` lets us fall back to a D1 read.
   */
  private ensureRoom(metaHint: RoomMetaRecord | null, code: string | null): Promise<void> {
    if (this.room) return Promise.resolve();
    if (!this.loading) {
      this.loading = (async () => {
        const stored = await this.state.storage.get<SerializedRoom>(ROOM_KEY);
        if (stored) {
          this.room = TableRoom.restore(stored, {
            store: this.store(),
            onChange: () => void this.persist(),
          });
        } else {
          let meta = metaHint;
          if (!meta && code && this.env.DB) {
            meta = await new D1Store(this.env.DB).getRoomMeta(code);
          }
          if (meta) {
            this.room = new TableRoom({
              meta,
              store: this.store(),
              onChange: () => void this.persist(),
            });
            await this.persist();
          }
        }
        // Re-register sockets that survived hibernation/eviction.
        if (this.room && !this.socketsRestored) {
          this.socketsRestored = true;
          for (const ws of this.state.getWebSockets()) {
            const attachment = ws.deserializeAttachment() as ConnectionAttachment | null;
            if (attachment?.identity) {
              this.room.restoreConnection(ws, attachment.identity, attachment.seat);
            }
          }
          this.room.reconcileConnections(Date.now());
        }
      })().finally(() => {
        this.loading = null;
      });
    }
    return this.loading;
  }

  /** Worker forwards verified upgrades here. */
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return json({ error: 'expected_websocket_upgrade' }, 426);
    }
    const code = request.headers.get('X-Keshat-Table-Code');
    let metaHint: RoomMetaRecord | null = null;
    const metaHeader = decodeHeader(request.headers.get('X-Keshat-Table-Meta'));
    if (metaHeader) {
      try {
        metaHint = JSON.parse(metaHeader) as RoomMetaRecord;
      } catch {
        metaHint = null;
      }
    }
    await this.ensureRoom(metaHint, code);
    if (!this.room) {
      return json({ error: 'table_not_found' }, 404);
    }
    if (this.room.state === 'closed') {
      return json({ error: 'table_closed' }, 410);
    }

    const identity: RoomIdentity = {
      id: request.headers.get('X-Keshat-User-Id') ?? `anon:${crypto.randomUUID()}`,
      name: decodeHeader(request.headers.get('X-Keshat-User-Name')) ?? 'مشاهد',
      country: request.headers.get('X-Keshat-User-Country') || null,
      avatarUrl: decodeHeader(request.headers.get('X-Keshat-User-Avatar')) || null,
      // Unified overall rating from the Worker; allow 0/negative values
      // a provisional beginner can legitimately reach (no `|| 1500`).
      rating: (() => {
        const raw = request.headers.get('X-Keshat-User-Rating');
        const parsed = raw === null || raw.trim() === '' ? NaN : Number(raw);
        return Number.isFinite(parsed) ? parsed : 1500;
      })(),
      isGuest: request.headers.get('X-Keshat-Is-Guest') !== '0',
      authenticated: request.headers.get('X-Keshat-Authenticated') === '1',
    };
    const seatHeader = request.headers.get('X-Keshat-Seat');
    const seat: SeatRequest =
      seatHeader === 'white' || seatHeader === 'black' ? seatHeader : 'spectator';
    const lastSeenRaw = request.headers.get('X-Keshat-Last-Seen-Seq');
    const lastSeenSeq = lastSeenRaw ? Number(lastSeenRaw) : undefined;

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const attachment: ConnectionAttachment = { identity, seat };
    server.serializeAttachment(attachment);
    this.state.acceptWebSocket(server);
    this.socketsRestored = true;
    await this.room.connect(server, identity, seat, {
      lastSeenSeq: Number.isInteger(lastSeenSeq) ? lastSeenSeq : undefined,
    });
    await this.persist();
    return new Response(null, { status: 101, webSocket: client } as ResponseInit);
  }

  async webSocketMessage(ws: ServerWebSocket, message: string | ArrayBuffer): Promise<void> {
    await this.ensureRoom(null, null);
    if (!this.room) {
      ws.close(1011, 'table_not_found');
      return;
    }
    await this.room.handleMessage(ws, message);
    await this.persist();
  }

  async webSocketClose(ws: ServerWebSocket): Promise<void> {
    await this.ensureRoom(null, null);
    if (!this.room) return;
    await this.room.disconnect(ws);
    await this.persist();
  }

  async webSocketError(ws: ServerWebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  /** Flag-fall, idle close, rematch/takeback expiry, game-end write retry. */
  async alarm(): Promise<void> {
    await this.ensureRoom(null, null);
    if (!this.room) return;
    const now = Date.now();
    await this.room.retryPendingPersist(now);
    await this.room.checkTakebackExpiry(now);
    await this.room.checkTimeout(now);
    await this.room.checkIdle(now);
    await this.persist();
  }
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}
