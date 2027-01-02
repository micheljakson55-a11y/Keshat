/**
 * Stages 4/5 client logic: tables ranking/status/validation
 * (src/client/tables-logic.ts), history navigation
 * (src/client/navigation.ts), PWA install (src/client/install.ts).
 * All pure / window-like fakes — no DOM, no network.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  dedupeTables, deriveTableStatus, recommendTables, tableCategory,
  validateCreateTable, type LobbyTable,
} from '../src/client/tables-logic';
import {
  createNavigation, decideBackNavigation, isSectionView, navEntriesEqual,
  navEntryFromHistoryState, navEntryUrl, navHistoryState,
  parseNavEntryFromUrl, resolveBackTarget, shouldConfirmLeaveGame,
  type NavWindowLike,
} from '../src/client/navigation';
import {
  createInstallManager, detectInstallEnvironment, getInstallDecision,
  iosGuideNeeded, isIOS, isMobileOrTablet, isStandalone,
  type BeforeInstallPromptEventLike, type InstallWindowLike,
} from '../src/client/install';

/* ------------------------------------------------------------------ */
/* Tables                                                              */
/* ------------------------------------------------------------------ */

const table = (over: Partial<LobbyTable> = {}): LobbyTable => ({
  code: 'ABC123',
  state: 'waiting',
  rated: true,
  timeControl: { initialMs: 300_000, incrementMs: 3_000, category: 'blitz' },
  host: { name: 'Host', country: 'SA', rating: 1500 },
  seats: { white: true, black: false },
  spectators: 0,
  visibility: 'public',
  ...over,
});

describe('deriveTableStatus', () => {
  it('waiting public table with an open seat is joinable', () => {
    const info = deriveTableStatus(table());
    expect(info.status).toBe('joinable');
    expect(info.canJoin).toBe(true);
    expect(info.openSeats).toEqual(['black']);
    expect(info.occupiedSeats).toEqual(['white']);
  });

  it('private waiting table is waiting, not lobby-joinable', () => {
    const info = deriveTableStatus(table({ visibility: 'private' }));
    expect(info.status).toBe('waiting');
    expect(info.canJoin).toBe(false);
    expect(info.hasOpenSeat).toBe(true);
  });

  it('both seats taken before start is full', () => {
    const info = deriveTableStatus(table({ seats: { white: true, black: true } }));
    expect(info.status).toBe('full');
    expect(info.isFull).toBe(true);
    expect(info.canJoin).toBe(false);
  });

  it('playing public table is spectatable; private is just playing', () => {
    const pub = deriveTableStatus(table({
      state: 'playing', seats: { white: true, black: true },
    }));
    expect(pub.status).toBe('spectatable');
    expect(pub.canSpectate).toBe(true);
    expect(pub.isPlaying).toBe(true);

    const priv = deriveTableStatus(table({
      state: 'playing', visibility: 'private', seats: { white: true, black: true },
    }));
    expect(priv.status).toBe('playing');
    expect(priv.canSpectate).toBe(false);
  });

  it('finished and closed are finished; snapshot player seats count as taken', () => {
    expect(deriveTableStatus(table({ state: 'finished' })).status).toBe('finished');
    expect(deriveTableStatus(table({ state: 'closed' })).isFinished).toBe(true);
    const snapshot = deriveTableStatus(table({
      seats: {
        white: { id: '1', name: 'A', rating: 1600 },
        black: null,
      },
    }));
    expect(snapshot.status).toBe('joinable');
    expect(snapshot.openSeats).toEqual(['black']);
  });

  it('empty waiting table (no host seated) is waiting but has open seats', () => {
    const info = deriveTableStatus(table({
      host: null, seats: { white: false, black: false },
    }));
    expect(info.status).toBe('waiting');
    expect(info.openSeats).toEqual(['white', 'black']);
  });
});

describe('dedupeTables', () => {
  it('keeps last data at first position, code-insensitive', () => {
    const a = table({ code: 'AAA111', spectators: 1 });
    const b = table({ code: 'BBB222' });
    const aFresh = table({ code: ' aaa111 ', spectators: 9 });
    const out = dedupeTables([a, b, aFresh]);
    expect(out).toHaveLength(2);
    expect(out[0]).toBe(aFresh);
    expect(out[1]).toBe(b);
  });

  it('keeps codeless rows and does not mutate input', () => {
    const input = [table({ code: '' }), table({ code: '' })];
    expect(dedupeTables(input)).toHaveLength(2);
    expect(input).toHaveLength(2);
  });
});

describe('recommendTables', () => {
  it('open seat first, then full, then playing; finished excluded', () => {
    const playing = table({
      code: 'PLAY01', state: 'playing', seats: { white: true, black: true },
    });
    const full = table({ code: 'FULL01', seats: { white: true, black: true } });
    const open = table({ code: 'OPEN01' });
    const done = table({ code: 'DONE01', state: 'finished' });
    const out = recommendTables([playing, done, full, open], 1500);
    expect(out.map((r) => r.table.code)).toEqual(['OPEN01', 'FULL01', 'PLAY01']);
    expect(recommendTables([done], 1500, { includeFinished: true })).toHaveLength(1);
    expect(recommendTables([playing], 1500, { includePlaying: false })).toHaveLength(0);
    expect(recommendTables([full], 1500, { includeFull: false })).toHaveLength(0);
  });

  it('closer host rating ranks higher; per-category ratings are used', () => {
    const near = table({
      code: 'NEAR01', host: { name: 'N', country: '', rating: 1520 },
    });
    const far = table({
      code: 'FAR001', host: { name: 'F', country: '', rating: 2100 },
    });
    const out = recommendTables([far, near], { blitz: 1500, rapid: 1900 });
    expect(out[0].table.code).toBe('NEAR01');
    expect(out[0].ratingDiff).toBe(20);
    expect(out[0].reasons).toContain('close-rating');
  });

  it('time-control and rated preferences break ties; public beats private', () => {
    const rapidCasual = table({
      code: 'RAPID1', rated: false,
      timeControl: { initialMs: 600_000, incrementMs: 0, category: 'rapid' },
    });
    const blitzRated = table({ code: 'BLITZ1' });
    const out = recommendTables([blitzRated, rapidCasual], 1500, {
      category: 'rapid', rated: false,
    });
    expect(out[0].table.code).toBe('RAPID1');

    const priv = table({ code: 'PRIV01', visibility: 'private' });
    const pub = table({ code: 'PUB001' });
    expect(recommendTables([priv, pub], 1500)[0].table.code).toBe('PUB001');
  });

  it('exact clock preference and untimed preference work', () => {
    const fiveThree = table({ code: 'FT0001' });
    const threeZero = table({
      code: 'TZ0001',
      timeControl: { initialMs: 180_000, incrementMs: 0, category: 'blitz' },
    });
    const out = recommendTables([threeZero, fiveThree], 1500, {
      initialMs: 300_000, incrementMs: 3_000,
    });
    expect(out[0].table.code).toBe('FT0001');
    expect(out[0].reasons).toContain('preferred-time-control');

    const untimed = table({
      code: 'UNT001', rated: false,
      timeControl: { initialMs: null, incrementMs: 0, category: 'casual' },
    });
    expect(recommendTables([fiveThree, untimed], 1500, { initialMs: null })[0]
      .table.code).toBe('UNT001');
    expect(tableCategory(untimed)).toBe('casual');
  });

  it('maxRatingDiff, excludeCodes, limit and dedupe are honoured', () => {
    const near = table({ code: 'NEAR01' });
    const far = table({
      code: 'FAR001', host: { name: 'F', country: '', rating: 2200 },
    });
    expect(recommendTables([near, far], 1500, { maxRatingDiff: 200 })
      .map((r) => r.table.code)).toEqual(['NEAR01']);
    expect(recommendTables([near, far], 1500, { excludeCodes: ['near01'] })
      .map((r) => r.table.code)).toEqual(['FAR001']);
    expect(recommendTables([near, far, near], 1500, { limit: 1 })).toHaveLength(1);
  });

  it('unknown ratings are neutral, not punished or crashing', () => {
    const noHost = table({ code: 'NOH001', host: null });
    const out = recommendTables([noHost], null);
    expect(out[0].ratingDiff).toBeNull();
    expect(out[0].status.status).toBe('joinable');
  });
});

describe('validateCreateTable', () => {
  it('accepts a normal rated public table and derives category', () => {
    const result = validateCreateTable({
      initialMs: 300_000, incrementMs: 3_000,
      rated: true, visibility: 'public', seat: 'white',
    });
    expect(result).toEqual({
      ok: true,
      value: {
        initialMs: 300_000, incrementMs: 3_000, rated: true,
        visibility: 'public', seat: 'white', category: 'blitz',
      },
    });
  });

  it('rated + untimed is invalid (worker: rated_requires_timed)', () => {
    const result = validateCreateTable({ initialMs: null, rated: true });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toContainEqual({ code: 'rated_requires_timed', field: 'rated' });
    }
    // Untimed casual is fine and normalises increment/category.
    expect(validateCreateTable({
      initialMs: null, incrementMs: 5_000, rated: false,
    })).toEqual({
      ok: true,
      value: {
        initialMs: null, incrementMs: 0, rated: false,
        visibility: 'private', seat: 'random', category: 'casual',
      },
    });
  });

  it('worker defaults: omitted initialMs is untimed, omitted rated is true', () => {
    // So a bare {} is rated+untimed and must be rejected, like the server.
    expect(validateCreateTable({}).ok).toBe(false);
    expect(validateCreateTable({ initialMs: 600_000 }).ok).toBe(true);
  });

  it('rejects out-of-range clocks and increments, collecting all errors', () => {
    const result = validateCreateTable({
      initialMs: 30_000, incrementMs: 90_000,
      rated: true, visibility: 'friends', seat: 'spectator',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.map((e) => e.code).sort()).toEqual([
        'invalid_increment', 'invalid_seat',
        'invalid_time_control', 'invalid_visibility',
      ]);
    }
    expect(validateCreateTable({ initialMs: 3_600_001 }).ok).toBe(false);
    expect(validateCreateTable({ initialMs: 60_000, incrementMs: 60_000 }).ok).toBe(true);
    expect(validateCreateTable({ initialMs: 300_000.5 }).ok).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* Navigation                                                          */
/* ------------------------------------------------------------------ */

class FakeNavWindow implements NavWindowLike {
  historyEntries: { state: unknown; url?: string }[] = [];
  historyIndex = -1;
  location = { href: 'https://keshat.pages.dev/' };
  private listeners = new Set<(event: { state?: unknown }) => void>();

  history = {
    pushState: (state: unknown, _unused: string, url?: string): void => {
      this.historyEntries = this.historyEntries.slice(0, this.historyIndex + 1);
      this.historyEntries.push({ state, url });
      this.historyIndex += 1;
    },
    replaceState: (state: unknown, _unused: string, url?: string): void => {
      if (this.historyIndex < 0) this.historyIndex = 0;
      this.historyEntries[this.historyIndex] = { state, url };
    },
    back: (): void => {
      if (this.historyIndex <= 0) return;
      this.historyIndex -= 1;
      const { state } = this.historyEntries[this.historyIndex];
      for (const listener of this.listeners) listener({ state });
    },
  };

  addEventListener(
    _type: string, listener: (event: { state?: unknown }) => void,
  ): void {
    this.listeners.add(listener);
  }

  removeEventListener(
    _type: string, listener: (event: { state?: unknown }) => void,
  ): void {
    this.listeners.delete(listener);
  }

  /** Simulate the browser Back button landing on `state`. */
  popTo(state: unknown): void {
    for (const listener of this.listeners) listener({ state });
  }
}

describe('navigation pure helpers', () => {
  it('parses boot URLs like main.ts', () => {
    expect(parseNavEntryFromUrl('https://keshat.pages.dev/?table=XYZ789'))
      .toEqual({ view: 'game', tableCode: 'XYZ789' });
    expect(parseNavEntryFromUrl('/?tab=tables')).toEqual({ view: 'tables', tableCode: null });
    expect(parseNavEntryFromUrl('/')).toEqual({ view: 'home', tableCode: null });
    expect(parseNavEntryFromUrl('/?tab=nope')).toEqual({ view: 'home', tableCode: null });
  });

  it('builds URLs preserving unrelated params', () => {
    const base = 'https://keshat.pages.dev/?lang=ar&table=OLD111';
    expect(navEntryUrl({ view: 'game', tableCode: 'NEW222' }, base))
      .toBe('/?lang=ar&table=NEW222');
    expect(navEntryUrl({ view: 'chat', tableCode: 'NEW222' }, base))
      .toBe('/?lang=ar&table=NEW222&tab=chat');
    expect(navEntryUrl({ view: 'tables' }, base)).toBe('/?lang=ar&tab=tables');
  });

  it('history state round-trips and rejects foreign state', () => {
    const entry = { view: 'game' as const, tableCode: 'ABC123' };
    expect(navEntryFromHistoryState(navHistoryState(entry))).toEqual(entry);
    expect(navEntryFromHistoryState(null)).toBeNull();
    expect(navEntryFromHistoryState({ other: 1 })).toBeNull();
    expect(navEntryFromHistoryState({ keshatNav: { view: 'nope' } })).toBeNull();
    expect(navEntriesEqual({ view: 'home' }, { view: 'home', tableCode: null })).toBe(true);
    expect(isSectionView('tables')).toBe(true);
    expect(isSectionView('game')).toBe(false);
  });

  it('back targets: chat→game, game→prev section, section→prev section', () => {
    expect(resolveBackTarget(
      { view: 'chat', tableCode: 'ABC123' },
      [{ view: 'tables' }, { view: 'game', tableCode: 'ABC123' }],
    )).toEqual({ view: 'game', tableCode: 'ABC123' });
    expect(resolveBackTarget(
      { view: 'game', tableCode: 'ABC123' },
      [{ view: 'home' }, { view: 'tables' }],
    )).toEqual({ view: 'tables', tableCode: null });
    expect(resolveBackTarget({ view: 'game' }, [])).toEqual({ view: 'home', tableCode: null });
    expect(resolveBackTarget(
      { view: 'settings' }, [{ view: 'home' }, { view: 'play' }],
    )).toEqual({ view: 'play', tableCode: null });
    expect(resolveBackTarget({ view: 'home' }, [{ view: 'play' }]))
      .toEqual({ view: 'play', tableCode: null });
    expect(resolveBackTarget({ view: 'home' }, []))
      .toEqual({ view: 'home', tableCode: null });
  });

  it('leave confirmation only for seated active games leaving the board', () => {
    const game = { view: 'game' as const, tableCode: 'ABC123' };
    const tables = { view: 'tables' as const };
    expect(shouldConfirmLeaveGame(game, tables, {
      gameActive: true, isOnline: true, isSeated: true,
    })).toEqual({ confirm: true, reason: 'active-online-game' });
    // Spectating, waiting, finished, chat→game: never confirm.
    expect(shouldConfirmLeaveGame(game, tables, {
      gameActive: true, isOnline: true, isSeated: false,
    }).confirm).toBe(false);
    expect(shouldConfirmLeaveGame(game, tables, {
      gameActive: false, isOnline: true, isSeated: true,
    }).confirm).toBe(false);
    expect(shouldConfirmLeaveGame(game, tables, {
      gameActive: true, gameOver: true, isOnline: true,
    }).confirm).toBe(false);
    expect(shouldConfirmLeaveGame(
      { view: 'chat', tableCode: 'ABC123' }, game,
      { gameActive: true, isOnline: true },
    ).confirm).toBe(false);
    // Local game: confirm only once moves are played, unless opted out.
    expect(shouldConfirmLeaveGame(game, tables, {
      gameActive: true, movesPlayed: 0,
    }).confirm).toBe(false);
    expect(shouldConfirmLeaveGame(game, tables, {
      gameActive: true, movesPlayed: 12,
    })).toEqual({ confirm: true, reason: 'active-local-game' });
    expect(shouldConfirmLeaveGame(game, tables, {
      gameActive: true, movesPlayed: 12, confirmForLocal: false,
    }).confirm).toBe(false);
  });

  it('decideBackNavigation combines target, confirm and root-stay', () => {
    expect(decideBackNavigation({ view: 'home' }, [], { gameActive: false }))
      .toEqual({ action: 'stay', target: { view: 'home', tableCode: null } });
    expect(decideBackNavigation(
      { view: 'chat', tableCode: 'ABC123' }, [{ view: 'game', tableCode: 'ABC123' }],
      { gameActive: true, isOnline: true },
    )).toEqual({ action: 'navigate', target: { view: 'game', tableCode: 'ABC123' } });
    expect(decideBackNavigation(
      { view: 'game', tableCode: 'ABC123' }, [{ view: 'tables' }],
      { gameActive: true, isOnline: true, isSeated: true },
    )).toEqual({
      action: 'confirm',
      target: { view: 'tables', tableCode: null },
      reason: 'active-online-game',
    });
  });
});

describe('createNavigation stack', () => {
  it('push dedupes consecutive entries and writes tagged history', () => {
    const win = new FakeNavWindow();
    const seen: string[] = [];
    const nav = createNavigation(win, {
      initial: { view: 'home' },
      onNavigate: (entry, source) => seen.push(`${source}:${entry.view}`),
    });
    expect(nav.current()).toEqual({ view: 'home', tableCode: null });
    expect(nav.push({ view: 'tables' })).toBe(true);
    expect(nav.push({ view: 'tables' })).toBe(false); // dedupe
    expect(nav.push({ view: 'game', tableCode: 'ABC123' })).toBe(true);
    expect(nav.push({ view: 'game', tableCode: 'ABC123' })).toBe(false);
    expect(nav.push({ view: 'chat', tableCode: 'ABC123' })).toBe(true);
    expect(nav.entries().map((e) => e.view)).toEqual(['home', 'tables', 'game', 'chat']);
    expect(nav.canGoBack()).toBe(true);
    expect(seen).toEqual(['push:tables', 'push:game', 'push:chat']);
    // Seeded + 3 pushes; deduped pushes wrote nothing.
    expect(win.historyEntries).toHaveLength(4);
    expect(win.historyEntries[2].url).toContain('table=ABC123');
    nav.destroy();
  });

  it('browser Back walks chat→game→tables; forward entries truncate on push', () => {
    const win = new FakeNavWindow();
    const nav = createNavigation(win, { initial: { view: 'home' } });
    nav.push({ view: 'tables' });
    nav.push({ view: 'game', tableCode: 'ABC123' });
    nav.push({ view: 'chat', tableCode: 'ABC123' });

    win.history.back();
    expect(nav.current().view).toBe('game');
    win.history.back();
    expect(nav.current().view).toBe('tables');
    expect(nav.index()).toBe(1);

    nav.push({ view: 'settings' });
    expect(nav.entries().map((e) => e.view)).toEqual(['home', 'tables', 'settings']);
    nav.destroy();
  });

  it('programmatic back() goes through history and confirmLeave once', () => {
    const win = new FakeNavWindow();
    const confirmLeave = vi.fn(() => true);
    const nav = createNavigation(win, { initial: { view: 'home' }, confirmLeave });
    expect(nav.back()).toBe(false); // root
    nav.push({ view: 'game', tableCode: 'ABC123' });
    expect(nav.back()).toBe(true);
    expect(nav.current().view).toBe('home');
    expect(confirmLeave).toHaveBeenCalledTimes(1);
    nav.destroy();
  });

  it('confirmLeave veto on browser Back stays and re-pushes current', () => {
    const win = new FakeNavWindow();
    let allow = false;
    const nav = createNavigation(win, {
      initial: { view: 'tables' },
      confirmLeave: (from, to) => allow
        || !shouldConfirmLeaveGame(from, to, {
          gameActive: true, isOnline: true, isSeated: true,
        }).confirm,
    });
    nav.push({ view: 'game', tableCode: 'ABC123' });
    const before = win.historyEntries.length;
    win.history.back(); // user declined: stay in game, Back consumed
    expect(nav.current().view).toBe('game');
    expect(win.historyEntries.length).toBe(before); // re-push replaced the popped slot count-wise
    allow = true;
    win.history.back();
    expect(nav.current().view).toBe('tables');
    nav.destroy();
  });

  it('untagged popstate resolves in-app instead of leaving', () => {
    const win = new FakeNavWindow();
    const nav = createNavigation(win, { initial: { view: 'home' } });
    nav.push({ view: 'game', tableCode: 'ABC123' });
    nav.push({ view: 'chat', tableCode: 'ABC123' });
    win.popTo(null); // foreign/initial entry
    expect(nav.current()).toEqual({ view: 'game', tableCode: 'ABC123' });
    nav.destroy();
  });

  it('replace and reset swap entries without growing the stack', () => {
    const win = new FakeNavWindow();
    const nav = createNavigation(win, { initial: { view: 'home' } });
    nav.push({ view: 'game' });
    expect(nav.replace({ view: 'game', tableCode: 'XYZ789' })).toBe(true);
    expect(nav.replace({ view: 'game', tableCode: 'XYZ789' })).toBe(false);
    expect(nav.entries()).toHaveLength(2);
    nav.reset({ view: 'play' });
    expect(nav.entries()).toEqual([{ view: 'play', tableCode: null }]);
    expect(nav.canGoBack()).toBe(false);
    nav.destroy();
  });
});

/* ------------------------------------------------------------------ */
/* Install                                                             */
/* ------------------------------------------------------------------ */

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  ipadDesktopUa: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
  android: 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36',
  androidTablet: 'Mozilla/5.0 (Linux; Android 13; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
};

describe('install detection', () => {
  it('iOS detection incl. iPadOS desktop-UA masquerade', () => {
    expect(isIOS({ userAgent: UA.iphone })).toBe(true);
    expect(isIOS({ userAgent: UA.ipad })).toBe(true);
    expect(isIOS({ userAgent: UA.ipadDesktopUa, platform: 'MacIntel', maxTouchPoints: 5 }))
      .toBe(true);
    expect(isIOS({ userAgent: UA.mac, platform: 'MacIntel', maxTouchPoints: 0 })).toBe(false);
    expect(isIOS({ userAgent: UA.android })).toBe(false);
  });

  it('mobile/tablet yes, desktop excluded even with touch or narrow width', () => {
    expect(isMobileOrTablet({ userAgent: UA.iphone })).toBe(true);
    expect(isMobileOrTablet({ userAgent: UA.android })).toBe(true);
    expect(isMobileOrTablet({ userAgent: UA.androidTablet })).toBe(true);
    expect(isMobileOrTablet({
      userAgent: UA.windows, maxTouchPoints: 10, innerWidth: 500, coarsePointer: true,
    })).toBe(false);
    expect(isMobileOrTablet({ userAgent: UA.mac, innerWidth: 480 })).toBe(false);
    // Unknown UA: coarse touch + small viewport counts.
    expect(isMobileOrTablet({
      userAgent: 'SomeBrowser/1.0', coarsePointer: true, innerWidth: 800,
    })).toBe(true);
    expect(isMobileOrTablet({
      userAgent: 'SomeBrowser/1.0', coarsePointer: true, innerWidth: 1600,
    })).toBe(false);
  });

  it('standalone via display-mode or iOS navigator.standalone', () => {
    expect(isStandalone({ userAgent: UA.android, standaloneDisplay: true })).toBe(true);
    expect(isStandalone({ userAgent: UA.iphone, navigatorStandalone: true })).toBe(true);
    expect(isStandalone({ userAgent: UA.iphone })).toBe(false);
    expect(detectInstallEnvironment({ userAgent: UA.android }).platform).toBe('android');
    expect(detectInstallEnvironment({ userAgent: UA.windows }).platform).toBe('desktop');
  });

  it('decision: iOS guide, native prompt, installed/desktop/dismissed none', () => {
    expect(getInstallDecision({ userAgent: UA.iphone }))
      .toEqual({ show: true, kind: 'ios-guide', reason: 'ios-manual-install' });
    expect(iosGuideNeeded({ userAgent: UA.ipad })).toBe(true);
    expect(iosGuideNeeded({ userAgent: UA.iphone, navigatorStandalone: true })).toBe(false);

    expect(getInstallDecision(
      { userAgent: UA.android }, { hasDeferredPrompt: true },
    )).toEqual({ show: true, kind: 'native-prompt', reason: 'prompt-available' });
    expect(getInstallDecision({ userAgent: UA.android }).reason).toBe('prompt-unavailable');
    expect(getInstallDecision(
      { userAgent: UA.windows }, { hasDeferredPrompt: true },
    ).reason).toBe('desktop-excluded');
    expect(getInstallDecision(
      { userAgent: UA.android, standaloneDisplay: true }, { hasDeferredPrompt: true },
    ).reason).toBe('already-installed');

    const nowMs = 1_000_000_000;
    expect(getInstallDecision(
      { userAgent: UA.iphone },
      { dismissedAtMs: nowMs - 60_000, nowMs },
    ).reason).toBe('dismissed-recently');
    expect(getInstallDecision(
      { userAgent: UA.iphone },
      { dismissedAtMs: nowMs - 8 * 24 * 60 * 60 * 1000, nowMs },
    ).kind).toBe('ios-guide');
  });
});

class FakeInstallWindow implements InstallWindowLike {
  navigator: InstallWindowLike['navigator'];
  innerWidth = 390;
  private listeners = new Map<string, Set<(event: never) => void>>();

  constructor(userAgent: string, private standalone = false) {
    this.navigator = { userAgent, maxTouchPoints: 5 };
  }

  matchMedia(query: string): { matches: boolean } {
    return { matches: query.includes('standalone') ? this.standalone : true };
  }

  addEventListener(type: string, listener: (event: never) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }

  removeEventListener(type: string, listener: (event: never) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  fire(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      (listener as (e: unknown) => void)(event);
    }
  }
}

const fakePromptEvent = (
  outcome: 'accepted' | 'dismissed',
): BeforeInstallPromptEventLike & { prevented: boolean; prompted: boolean } => {
  const event = {
    prevented: false,
    prompted: false,
    preventDefault(): void { event.prevented = true; },
    prompt(): Promise<void> { event.prompted = true; return Promise.resolve(); },
    userChoice: Promise.resolve({ outcome }),
  };
  return event;
};

describe('createInstallManager', () => {
  it('captures beforeinstallprompt, prompts once, records acceptance', async () => {
    const win = new FakeInstallWindow(UA.android);
    const changes: string[] = [];
    const manager = createInstallManager(win, {
      onChange: (d) => changes.push(d.kind),
    });
    expect(manager.canPrompt()).toBe(false);
    expect(await manager.promptInstall()).toBe('unavailable');

    const event = fakePromptEvent('accepted');
    win.fire('beforeinstallprompt', event);
    expect(event.prevented).toBe(true);
    expect(manager.canPrompt()).toBe(true);
    expect(manager.decision().kind).toBe('native-prompt');

    expect(await manager.promptInstall()).toBe('accepted');
    expect(event.prompted).toBe(true);
    expect(manager.isInstalled()).toBe(true);
    expect(manager.canPrompt()).toBe(false);
    // Single-use: a second call cannot re-prompt the consumed event.
    expect(await manager.promptInstall()).toBe('already-installed');
    expect(changes).toContain('native-prompt');
    manager.destroy();
  });

  it('dismissal consumes the event and starts the cooldown', async () => {
    const win = new FakeInstallWindow(UA.android);
    let nowMs = 5_000_000;
    const manager = createInstallManager(win, { now: () => nowMs });
    win.fire('beforeinstallprompt', fakePromptEvent('dismissed'));
    expect(await manager.promptInstall()).toBe('dismissed');
    expect(manager.dismissedAtMs()).toBe(nowMs);
    expect(manager.canPrompt()).toBe(false);

    // Even if Chromium offers again, the banner stays hidden in cooldown.
    win.fire('beforeinstallprompt', fakePromptEvent('accepted'));
    expect(manager.decision().reason).toBe('dismissed-recently');
    nowMs += 8 * 24 * 60 * 60 * 1000;
    expect(manager.decision().kind).toBe('native-prompt');
    manager.destroy();
  });

  it('iOS: no prompt event, guide decision, dismiss() cools down', async () => {
    const win = new FakeInstallWindow(UA.iphone);
    const manager = createInstallManager(win, { now: () => 1_000 });
    expect(manager.environment().isIOS).toBe(true);
    expect(manager.decision().kind).toBe('ios-guide');
    expect(await manager.promptInstall()).toBe('unavailable');
    manager.dismiss();
    expect(manager.decision().reason).toBe('dismissed-recently');
    manager.destroy();
  });

  it('standalone and appinstalled both end eligibility', async () => {
    const standaloneWin = new FakeInstallWindow(UA.android, true);
    const standaloneManager = createInstallManager(standaloneWin);
    expect(standaloneManager.isInstalled()).toBe(true);
    expect(standaloneManager.decision().reason).toBe('already-installed');
    expect(await standaloneManager.promptInstall()).toBe('already-installed');
    standaloneManager.destroy();

    const win = new FakeInstallWindow(UA.android);
    const manager = createInstallManager(win);
    win.fire('beforeinstallprompt', fakePromptEvent('accepted'));
    win.fire('appinstalled', {});
    expect(manager.isInstalled()).toBe(true);
    expect(manager.canPrompt()).toBe(false);
    manager.destroy();
  });

  it('prompt() throwing resolves as dismissed, never rejects', async () => {
    const win = new FakeInstallWindow(UA.android);
    const manager = createInstallManager(win);
    win.fire('beforeinstallprompt', {
      preventDefault: () => undefined,
      prompt: () => Promise.reject(new Error('nope')),
      userChoice: Promise.resolve({ outcome: 'dismissed' as const }),
    });
    expect(await manager.promptInstall()).toBe('dismissed');
    manager.destroy();
  });
});
