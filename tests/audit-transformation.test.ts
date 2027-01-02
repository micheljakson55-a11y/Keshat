import { describe, expect, it } from 'vitest';
import { Chess, type Color, type PieceSymbol, type Square } from 'chess.js';
import { createWorker } from '../src/worker/index';
import { MemoryStore } from '../src/worker/store';
import { TableRoom, type RoomConnection, type RoomIdentity } from '../src/worker/table-core';
import type { WorkerEnv } from '../src/worker/cf-types';
import { pieceSvg, PIECE_SETS } from '../src/client/pieces';
import {
  CANONICAL_TC_PRESETS,
  isUntimedPresetIndex,
  renderTimeControlPicker,
} from '../src/client/time-control';
import { ACADEMY_PUZZLES, OPENING_LESSONS } from '../src/client/academy-data';
import { evaluatePuzzleMove } from '../src/client/academy';
import { VoiceCall } from '../src/client/voice';

function makeEnv(): WorkerEnv {
  return {
    TABLE_DO: {
      idFromName: (n: string) => n,
      get: () => ({ fetch: async () => new Response('ok', { status: 200 }) }),
    },
  };
}

class FakeConn implements RoomConnection {
  sent: Array<{ type: string; id?: string; seq?: number; data?: Record<string, unknown> }> = [];
  closed = false;
  send(raw: string): void {
    this.sent.push(JSON.parse(raw) as { type: string; id?: string; seq?: number; data?: Record<string, unknown> });
  }
  close(): void {
    this.closed = true;
  }
}

function makeRoom() {
  const now = 1_700_000_000_000;
  return {
    now,
    room: new TableRoom({
      meta: {
        code: 'ROOM1',
        creatorId: 'u1',
        hostSeat: 'white',
        visibility: 'public',
        state: 'waiting',
        rated: true,
        initialMs: 300_000,
        incrementMs: 0,
        category: 'blitz',
        isQuick: false,
        whiteId: 'u1',
        blackId: null,
        white: null,
        black: null,
        spectators: 0,
        createdAt: now,
        closedAt: null,
      },
      now: () => now,
    }),
  };
}

describe('table-seat reservation & privacy contract', () => {
  it('returns boolean seats publicly and yourSeat strictly to authenticated seat holder', async () => {
    const store = new MemoryStore();
    const worker = createWorker({ store, now: () => 1_700_000_000_000 });
    const env = makeEnv();

    const g1 = (await (await worker.fetch(new Request('https://keshat.example/api/guest', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'أحمد', country: 'SA' }),
    }), env)).json()) as { token: string; user: { id: string } };

    const g2 = (await (await worker.fetch(new Request('https://keshat.example/api/guest', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'سالم', country: 'AE' }),
    }), env)).json()) as { token: string; user: { id: string } };

    const created = (await (await worker.fetch(new Request('https://keshat.example/api/tables', {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${g1.token}` },
      body: JSON.stringify({ initialMs: 300_000, incrementMs: 0, rated: true, visibility: 'public', seat: 'white' }),
    }), env)).json()) as { code: string; table: { yourSeat: string; seats: { white: boolean; black: boolean } } };

    expect(created.table.yourSeat).toBe('white');
    expect(created.table.seats).toEqual({ white: true, black: false });

    // Authenticated creator fetches GET /api/tables/:code -> receives yourSeat: 'white'
    const creatorView = (await (await worker.fetch(new Request(`https://keshat.example/api/tables/${created.code}`, {
      headers: { Authorization: `Bearer ${g1.token}` },
    }), env)).json()) as { table: { yourSeat: string; seats: { white: boolean; black: boolean } } };
    expect(creatorView.table.yourSeat).toBe('white');
    expect(creatorView.table.seats).toEqual({ white: true, black: false });

    // Other authenticated visitor receives yourSeat: null (and no white/black identity leaked)
    const otherView = (await (await worker.fetch(new Request(`https://keshat.example/api/tables/${created.code}`, {
      headers: { Authorization: `Bearer ${g2.token}` },
    }), env)).json()) as { table: { yourSeat: string | null; seats: { white: boolean; black: boolean } } };
    expect(otherView.table.yourSeat).toBeNull();
    expect(otherView.table.seats).toEqual({ white: true, black: false });

    // Anonymous caller receives boolean seats without yourSeat
    const anonView = (await (await worker.fetch(
      new Request(`https://keshat.example/api/tables/${created.code}`),
      env,
    )).json()) as { table: Record<string, unknown> };
    expect(anonView.table.seats).toEqual({ white: true, black: false });
    expect('yourSeat' in anonView.table).toBe(false);
  });

  it('prevents silent downgrade of reserved seat holder to spectator on reconnect', async () => {
    const { room, now } = makeRoom();
    const c1 = new FakeConn();
    const id1: RoomIdentity = { id: 'u1', name: 'White', country: 'SA', rating: 1500, isGuest: true, authenticated: true };
    await room.connect(c1, id1, 'white', { now });
    await room.handleMessage(c1, JSON.stringify({ type: 'join_table', data: { seat: 'spectator' } }), now + 10);
    const snap = [...c1.sent].reverse().find((m) => m.type === 'snapshot');
    expect((snap?.data?.you as { seat?: string })?.seat).toBe('white');
  });
});

describe('chat stable IDs, duplicate safety, and rate-limit retryAfterMs', () => {
  it('echoes unique clientMsgId and assigns distinct msgId for identical consecutive texts', async () => {
    const { room, now } = makeRoom();
    const c1 = new FakeConn();
    const id1: RoomIdentity = { id: 'u1', name: 'White', country: 'SA', rating: 1500, isGuest: true, authenticated: true };
    await room.connect(c1, id1, 'white', { now });

    await room.handleMessage(c1, JSON.stringify({ type: 'chat', id: 'cid-1', data: { text: 'أهلًا' } }), now + 1);
    await room.handleMessage(c1, JSON.stringify({ type: 'chat', id: 'cid-2', data: { text: 'أهلًا' } }), now + 2);

    const chats = c1.sent.filter((m) => m.type === 'chat');
    expect(chats).toHaveLength(2);
    expect(chats[0]?.data?.clientMsgId).toBe('cid-1');
    expect(chats[1]?.data?.clientMsgId).toBe('cid-2');
    expect(chats[0]?.data?.msgId).toBeTruthy();
    expect(chats[1]?.data?.msgId).toBeTruthy();
    expect(chats[0]?.data?.msgId).not.toBe(chats[1]?.data?.msgId);

    // Exhaust 5-per-10s limit -> 6th returns rate_limited with retryAfterMs
    for (let i = 3; i <= 5; i += 1) {
      await room.handleMessage(c1, JSON.stringify({ type: 'chat', id: `cid-${i}`, data: { text: 'msg' } }), now + i);
    }
    await room.handleMessage(c1, JSON.stringify({ type: 'chat', id: 'cid-6', data: { text: 'over' } }), now + 6);
    const err = c1.sent.find((m) => m.type === 'error' && m.data?.code === 'rate_limited');
    expect(err).toBeTruthy();
    expect(err?.data?.refId).toBe('cid-6');
    expect(typeof err?.data?.retryAfterMs).toBe('number');
    expect(Number(err?.data?.retryAfterMs)).toBeGreaterThan(0);
  });
});

describe('piece renderer across all sets, colors, types, and collision safety', () => {
  it('renders all 6 types x 2 colors x 4 sets with zero gradient ID collisions', () => {
    const types: PieceSymbol[] = ['k', 'q', 'r', 'b', 'n', 'p'];
    const colors: Color[] = ['w', 'b'];
    const seenIds = new Set<string>();

    for (const set of PIECE_SETS) {
      for (const color of colors) {
        for (const type of types) {
          const svg = pieceSvg(set.id, color, type);
          expect(svg).toContain('<svg');
          expect(svg).toContain(`data-piece="${color}${type}"`);
          if (set.id === 'majlis') {
            // Default set uses flat dual-tone bevel layers with zero gradient IDs
            expect(svg).not.toContain('linearGradient');
            expect(svg).not.toContain('#c9985a');
          } else {
            const match = /id="(pcg-[^"]+)"/.exec(svg);
            expect(match).not.toBeNull();
            const id = match![1]!;
            expect(seenIds.has(id)).toBe(false);
            seenIds.add(id);
          }
        }
      }
    }
  });
});

describe('TimeControlPicker canonical presets', () => {
  it('covers all 8 canonical presets and flags untimed cleanly', () => {
    expect(CANONICAL_TC_PRESETS).toHaveLength(8);
    expect(isUntimedPresetIndex(7)).toBe(true);
    expect(isUntimedPresetIndex(0)).toBe(false);

    const htmlAr = renderTimeControlPicker({ idPrefix: 't1', selectedIndex: 7, lang: 'ar' });
    expect(htmlAr).toContain('role="radiogroup"');
    expect(htmlAr).toContain('tc-untimed-note');
    expect(htmlAr).toContain('∞');

    const htmlEn = renderTimeControlPicker({ idPrefix: 't2', selectedIndex: 4, lang: 'en' });
    expect(htmlEn).not.toContain('tc-untimed-note');
    expect(htmlEn).toContain('+3');
  });
});

describe('Academy puzzles & opening lessons verification', () => {
  it('validates every single puzzle FEN, solution line, and checkmate claim with chess.js', () => {
    expect(ACADEMY_PUZZLES.length).toBe(24);
    for (const pz of ACADEMY_PUZZLES) {
      const chess = new Chess(pz.fen);
      expect(chess.isGameOver(), `${pz.id} starts in game-over state`).toBe(false);
      expect(pz.solution.length).toBeGreaterThan(0);

      for (let i = 0; i < pz.solution.length; i += 1) {
        const uci = pz.solution[i]!;
        const promo = uci[4] === 'q' || uci[4] === 'r' || uci[4] === 'b' || uci[4] === 'n'
          ? uci[4] : undefined;
        const m = chess.move({ from: uci.slice(0, 2) as Square, to: uci.slice(2, 4) as Square, promotion: promo });
        expect(m, `${pz.id} move #${i} (${uci}) illegal`).not.toBeNull();
      }
      if (pz.themes.includes('mateIn1') && pz.solution.length === 1) {
        expect(chess.isCheckmate(), `${pz.id} marked mateIn1 but not checkmate`).toBe(true);
      }
    }
  });

  it('enforces strict terminal failure for wrong legal moves while ignoring illegal moves', () => {
    const puzzle = ACADEMY_PUZZLES[0]!; // Scholar's mate: h5f7
    const chess = new Chess(puzzle.fen);

    // Illegal attempt: does not fail
    const illegal = evaluatePuzzleMove(puzzle, chess, 0, 'h5', 'h8');
    expect(illegal.outcome).toBe('illegal');

    // Wrong LEGAL move: immediately fails and exposes remaining solution
    const wrong = evaluatePuzzleMove(puzzle, chess, 0, 'h5', 'g5');
    expect(wrong.outcome).toBe('wrong');
    expect(wrong.expectedUci).toBe('h5f7');
    expect(wrong.remainingSan?.[0]).toBe('Qxf7#');

    // Exact solution move: immediately solves
    const right = evaluatePuzzleMove(puzzle, chess, 0, 'h5', 'f7');
    expect(right.outcome).toBe('solved');
  });

  it('validates all 12 opening lessons with chess.js', () => {
    expect(OPENING_LESSONS.length).toBe(12);
    for (const op of OPENING_LESSONS) {
      const chess = new Chess();
      expect(op.moves.length).toBeGreaterThanOrEqual(4);
      for (const san of op.moves) {
        const m = chess.move(san);
        expect(m, `${op.id} invalid SAN ${san}`).not.toBeNull();
      }
    }
  });
});

describe('VoiceCall local opponent mute independence', () => {
  it('toggles opponentAudioMuted independently from muted and remoteMuted', () => {
    const signals: unknown[] = [];
    const vc = new VoiceCall({
      isInitiator: true,
      sendSignal: (s) => signals.push(s),
      onState: () => {},
      onSpeaking: () => {},
      onRemoteMuted: () => {},
    });
    expect(vc.muted).toBe(false);
    expect(vc.remoteMuted).toBe(false);
    expect(vc.opponentAudioMuted).toBe(false);

    vc.setOpponentAudioMuted(true);
    expect(vc.opponentAudioMuted).toBe(true);
    expect(vc.muted).toBe(false);
    expect(vc.remoteMuted).toBe(false);
    expect(signals).toHaveLength(0); // never sends mute signal to peer

    vc.toggleOpponentAudioMuted();
    expect(vc.opponentAudioMuted).toBe(false);
  });
});
