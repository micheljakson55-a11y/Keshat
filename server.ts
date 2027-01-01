import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { createServer as createViteServer } from 'vite';
import { hashToken } from './src/worker/auth';
import type { WorkerEnv } from './src/worker/cf-types';
import { createWorker } from './src/worker/index';
import { MemoryStore, type UserRecord } from './src/worker/store';
import {
  TableRoom,
  type RoomConnection,
  type RoomIdentity,
  type SeatRequest,
} from './src/worker/table-core';

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const IS_PROD = process.env.NODE_ENV === 'production';

// In-memory store replaces Cloudflare D1 for local/AI Studio runtime.
const store = new MemoryStore();
const worker = createWorker({ store });
const env: WorkerEnv = {
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID || '',
  ALLOWED_ORIGIN: process.env.ALLOWED_ORIGIN || '',
};

interface RoomEntry {
  room: TableRoom;
  timer: ReturnType<typeof setTimeout> | null;
}

// In-memory room registry replaces Cloudflare Durable Objects.
const rooms = new Map<string, RoomEntry>();

function scheduleAlarm(entry: RoomEntry): void {
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  if (entry.room.state === 'closed') {
    rooms.delete(entry.room.code);
    return;
  }
  const alarmAt = entry.room.nextAlarmAt();
  if (alarmAt === null) return;
  const delay = Math.min(Math.max(alarmAt - Date.now(), 250), 2_147_483_647);
  entry.timer = setTimeout(() => {
    entry.timer = null;
    void (async () => {
      const now = Date.now();
      await entry.room.retryPendingPersist(now);
      await entry.room.checkTakebackExpiry(now);
      await entry.room.checkTimeout(now);
      await entry.room.checkIdle(now);
      scheduleAlarm(entry);
    })().catch((err) => console.error('keshat room alarm error', err));
  }, delay);
  entry.timer.unref?.();
}

async function getOrCreateRoom(code: string): Promise<RoomEntry | null> {
  const existing = rooms.get(code);
  if (existing) {
    if (existing.room.state === 'closed') {
      rooms.delete(code);
      return null;
    }
    return existing;
  }
  const meta = await store.getRoomMeta(code);
  if (!meta) return null;
  const entry: RoomEntry = {
    room: null as unknown as TableRoom,
    timer: null,
  };
  entry.room = new TableRoom({
    meta,
    store,
    onChange: () => scheduleAlarm(entry),
  });
  rooms.set(code, entry);
  scheduleAlarm(entry);
  return entry;
}

function rejectUpgrade(socket: import('node:stream').Duplex, status: number, code: string): void {
  const body = JSON.stringify({ error: code });
  const reason =
    status === 400 ? 'Bad Request'
      : status === 401 ? 'Unauthorized'
        : status === 403 ? 'Forbidden'
          : status === 404 ? 'Not Found'
            : status === 410 ? 'Gone'
              : 'Error';
  socket.write(
    `HTTP/1.1 ${status} ${reason}\r\n` +
      `Content-Type: application/json; charset=utf-8\r\n` +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      `Connection: close\r\n\r\n${body}`,
  );
  socket.destroy();
}

function bearerFromHeader(header: string | string[] | undefined): string | null {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return null;
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return match ? match[1]!.trim() : null;
}

async function main(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');

  // Forward /api/* HTTP requests to the existing Web-standard Worker handler.
  app.use('/api', express.raw({ type: '*/*', limit: '64kb' }), async (req, res) => {
    try {
      const host = req.headers.host || `127.0.0.1:${PORT}`;
      const protocol = (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim() || 'http';
      const url = `${protocol}://${host}${req.originalUrl}`;

      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) {
          for (const v of value) headers.append(key, v);
        } else {
          headers.set(key, value);
        }
      }

      const method = req.method.toUpperCase();
      const hasBody = method !== 'GET' && method !== 'HEAD';
      const body =
        hasBody && Buffer.isBuffer(req.body) && req.body.length > 0
          ? new Uint8Array(req.body)
          : undefined;

      const webReq = new Request(url, { method, headers, body });
      const webRes = await worker.fetch(webReq, env);

      res.status(webRes.status);
      webRes.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });
      const buf = Buffer.from(await webRes.arrayBuffer());
      res.send(buf);
    } catch (err) {
      console.error('keshat api proxy error', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'server_error' });
      }
    }
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  // Multiplex WebSocket table rooms on the same port 3000 HTTP server.
  server.on('upgrade', (req, socket, head) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const match = /^\/api\/tables\/([A-Za-z0-9-]+)\/ws$/.exec(reqUrl.pathname);
    if (!match) {
      if (reqUrl.pathname.startsWith('/api/')) {
        rejectUpgrade(socket, 404, 'not_found');
      }
      return;
    }

    void (async () => {
      const code = match[1]!.toUpperCase();
      const version = reqUrl.searchParams.get('v');
      if (version !== null && version !== '1') {
        rejectUpgrade(socket, 400, 'unsupported_version');
        return;
      }
      const seatParam = reqUrl.searchParams.get('seat') ?? 'spectator';
      if (seatParam !== 'white' && seatParam !== 'black' && seatParam !== 'spectator') {
        rejectUpgrade(socket, 400, 'invalid_seat');
        return;
      }
      const roomMeta = await store.getRoomMeta(code);
      if (!roomMeta) {
        rejectUpgrade(socket, 404, 'table_not_found');
        return;
      }
      if (roomMeta.state === 'closed') {
        rejectUpgrade(socket, 410, 'table_closed');
        return;
      }

      const origin = req.headers.origin;
      if (origin) {
        let ok = false;
        if (env.ALLOWED_ORIGIN && origin === env.ALLOWED_ORIGIN) ok = true;
        else {
          try {
            ok = new URL(origin).host === (req.headers.host || '');
          } catch {
            ok = false;
          }
        }
        if (!ok) {
          rejectUpgrade(socket, 403, 'invalid_origin');
          return;
        }
      }
      if (reqUrl.searchParams.has('token')) {
        rejectUpgrade(socket, 400, 'use_ws_ticket');
        return;
      }

      const ticket = reqUrl.searchParams.get('ticket');
      const bearer = bearerFromHeader(req.headers.authorization);
      let user: UserRecord | null = null;
      if (ticket) {
        user = await store.consumeWsTicket(await hashToken(ticket), code, seatParam, Date.now());
        if (!user) {
          rejectUpgrade(socket, 401, 'invalid_ws_ticket');
          return;
        }
      } else if (bearer) {
        user = await store.getUserByTokenHash(await hashToken(bearer), Date.now());
        if (!user) {
          rejectUpgrade(socket, 401, 'unauthorized');
          return;
        }
      }
      if (!user && seatParam !== 'spectator') {
        rejectUpgrade(socket, 401, 'unauthorized');
        return;
      }
      if (!user && roomMeta.visibility !== 'public') {
        rejectUpgrade(socket, 403, 'unauthorized');
        return;
      }

      const entry = await getOrCreateRoom(code);
      if (!entry) {
        rejectUpgrade(socket, 404, 'table_not_found');
        return;
      }

      let rating = 1500;
      if (user) {
        const ratings = await store.getRatings(user.id);
        const category = roomMeta.category === 'casual' ? 'blitz' : roomMeta.category;
        rating = Math.round(ratings[category].rating);
      }

      const identity: RoomIdentity = {
        id: user?.id ?? `anon:${crypto.randomUUID()}`,
        name: user?.name ?? 'مشاهد',
        country: user?.country ?? null,
        rating,
        isGuest: user ? user.isGuest : true,
        authenticated: Boolean(user),
      };
      const lastSeenRaw = reqUrl.searchParams.get('lastSeenSeq');
      const lastSeenSeq = lastSeenRaw && /^\d+$/.test(lastSeenRaw) ? Number(lastSeenRaw) : undefined;

      wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
        const conn: RoomConnection = {
          send: (data: string) => {
            if (ws.readyState === ws.OPEN) ws.send(data);
          },
          close: (closeCode?: number, reason?: string) => {
            try {
              ws.close(closeCode, reason);
            } catch {
              /* ignore */
            }
          },
        };

        void entry.room
          .connect(conn, identity, seatParam as SeatRequest, { lastSeenSeq })
          .catch((err) => console.error('keshat ws connect error', err));

        ws.on('message', (data, isBinary) => {
          const payload = isBinary
            ? (Buffer.isBuffer(data) ? new Uint8Array(data) : new Uint8Array())
            : Buffer.isBuffer(data)
              ? data.toString('utf8')
              : Array.isArray(data)
                ? Buffer.concat(data).toString('utf8')
                : new TextDecoder().decode(data as ArrayBuffer);
          void entry.room
            .handleMessage(conn, payload)
            .catch((err) => console.error('keshat ws message error', err));
        });

        const onLeave = () => {
          void entry.room
            .disconnect(conn)
            .catch((err) => console.error('keshat ws close error', err));
        };
        ws.on('close', onLeave);
        ws.on('error', onLeave);
      });
    })().catch((err) => {
      console.error('keshat upgrade error', err);
      rejectUpgrade(socket, 500, 'server_error');
    });
  });

  if (IS_PROD) {
    const distDir = path.resolve(process.cwd(), 'dist');
    const indexHtml = path.join(distDir, 'index.html');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.use((req, res) => {
        if (req.path.startsWith('/api/')) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        res.sendFile(indexHtml);
      });
    }
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true, allowedHosts: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(PORT, HOST, () => {
    console.log(`Keshat listening on http://${HOST}:${PORT}`);
  });
}

void main();
