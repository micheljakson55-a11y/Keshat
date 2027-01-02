/**
 * Keshat navigation — History-stack manager + pure back/leave decisions.
 *
 * main.ts owns rendering (activeTab, goTab, showGame); this module owns
 * the browser-history bookkeeping so the phone/browser Back button walks
 * chat → game → previous section instead of leaving the app. It is
 * DOM-light: everything goes through a small window-like interface, so
 * tests drive it with a fake window and no jsdom.
 *
 * Views match main.ts `type Tab`. Sections are the bottom-nav views;
 * 'game' is the board, 'chat' is the full-height sheet over the game.
 */

export type NavView = 'home' | 'play' | 'learn' | 'tables' | 'settings' | 'game' | 'chat';

export const NAV_VIEWS: readonly NavView[] = [
  'home', 'play', 'learn', 'tables', 'settings', 'game', 'chat',
];

export const SECTION_VIEWS: readonly NavView[] = [
  'home', 'play', 'learn', 'tables', 'settings',
];

export function isNavView(value: unknown): value is NavView {
  return typeof value === 'string' && (NAV_VIEWS as readonly string[]).includes(value);
}

export function isSectionView(view: NavView): boolean {
  return (SECTION_VIEWS as readonly string[]).includes(view);
}

export interface NavEntry {
  view: NavView;
  /** Online table code when view is 'game'/'chat' at a table, else null. */
  tableCode?: string | null;
}

const normalizeEntry = (entry: NavEntry): Required<NavEntry> => ({
  view: entry.view,
  tableCode: entry.tableCode?.trim() ? entry.tableCode.trim() : null,
});

export function navEntriesEqual(a: NavEntry, b: NavEntry): boolean {
  const x = normalizeEntry(a);
  const y = normalizeEntry(b);
  return x.view === y.view && x.tableCode === y.tableCode;
}

/* ------------------------------------------------------------------ */
/* URL <-> entry (matches main.ts boot parsing)                        */
/* ------------------------------------------------------------------ */

/**
 * Entry for a URL/search string, mirroring main.ts boot rules:
 * ?table=CODE opens straight into that game; ?tab=<view> opens that
 * view; anything else lands on home.
 */
export function parseNavEntryFromUrl(url: string): Required<NavEntry> {
  try {
    const parsed = new URL(url, 'https://keshat.invalid/');
    const table = parsed.searchParams.get('table');
    if (table) return { view: 'game', tableCode: table };
    const tab = parsed.searchParams.get('tab');
    if (isNavView(tab)) return { view: tab, tableCode: null };
  } catch { /* fall through to home */ }
  return { view: 'home', tableCode: null };
}

/**
 * URL for an entry, preserving unrelated params of `baseHref`:
 * game at a table → ?table=CODE; chat at a table → ?tab=chat&table=CODE;
 * sections → ?tab=<view> (table param dropped, so a refresh does not
 * rejoin a table the user navigated away from). Returns a path+query
 * string suitable for history.pushState.
 */
export function navEntryUrl(entry: NavEntry, baseHref?: string): string {
  const { view, tableCode } = normalizeEntry(entry);
  let url: URL;
  try {
    url = new URL(baseHref ?? '/', 'https://keshat.invalid/');
  } catch {
    url = new URL('/', 'https://keshat.invalid/');
  }
  if (view === 'game' && tableCode) {
    url.searchParams.set('table', tableCode);
    url.searchParams.delete('tab');
  } else if (view === 'chat' && tableCode) {
    url.searchParams.set('tab', 'chat');
    url.searchParams.set('table', tableCode);
  } else {
    url.searchParams.set('tab', view);
    url.searchParams.delete('table');
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

/* ------------------------------------------------------------------ */
/* History state tagging                                               */
/* ------------------------------------------------------------------ */

export const NAV_STATE_KEY = 'keshatNav';

export interface NavHistoryState {
  [NAV_STATE_KEY]: { view: NavView; tableCode: string | null };
}

export function navHistoryState(entry: NavEntry): NavHistoryState {
  const { view, tableCode } = normalizeEntry(entry);
  return { [NAV_STATE_KEY]: { view, tableCode } };
}

/** Entry carried by a popstate/history state, or null if not ours. */
export function navEntryFromHistoryState(state: unknown): Required<NavEntry> | null {
  if (!state || typeof state !== 'object') return null;
  const tagged = (state as Record<string, unknown>)[NAV_STATE_KEY];
  if (!tagged || typeof tagged !== 'object') return null;
  const { view, tableCode } = tagged as Record<string, unknown>;
  if (!isNavView(view)) return null;
  return {
    view,
    tableCode: typeof tableCode === 'string' && tableCode ? tableCode : null,
  };
}

/* ------------------------------------------------------------------ */
/* Pure back-target + leave-confirmation decisions                     */
/* ------------------------------------------------------------------ */

/**
 * Where Back should land from `current`, given the entries visited
 * before it (oldest first, not including `current`):
 * - chat → the game underneath it (same table), always.
 * - game → the most recent section visited before the game, else home.
 * - section → the most recent different section, else home (so home
 *   with no previous section resolves to itself: Back at the root has
 *   nowhere in-app to go).
 */
export function resolveBackTarget(
  current: NavEntry,
  previous: readonly NavEntry[] = [],
): Required<NavEntry> {
  const cur = normalizeEntry(current);
  if (cur.view === 'chat') {
    const game = [...previous].reverse().find((e) => e.view === 'game');
    return {
      view: 'game',
      tableCode: cur.tableCode ?? game?.tableCode ?? null,
    };
  }
  if (cur.view === 'game') {
    const section = [...previous].reverse().find((e) => isSectionView(e.view));
    return { view: section?.view ?? 'home', tableCode: null };
  }
  const section = [...previous].reverse()
    .find((e) => isSectionView(e.view) && e.view !== cur.view);
  return { view: section?.view ?? 'home', tableCode: null };
}

export interface LeaveGameContext {
  /** A game is in progress (online table 'playing' / local game started). */
  gameActive: boolean;
  gameOver?: boolean;
  /** I hold a seat (false = spectating; leaving costs nothing). */
  isSeated?: boolean;
  /** Online game: leaving can forfeit even before the first move. */
  isOnline?: boolean;
  /** Half-moves played; a local game with none is not worth confirming. */
  movesPlayed?: number;
  /** Confirm before abandoning an active local (bot/pass-and-play) game. Default true. */
  confirmForLocal?: boolean;
}

export interface LeaveDecision {
  confirm: boolean;
  reason: 'active-online-game' | 'active-local-game' | null;
}

/**
 * Should leaving `current` for `target` ask "leave the game?" first?
 * Only when abandoning the board (game/chat → a section) mid-game as a
 * seated player. Chat → game, section → anywhere, spectating, waiting
 * tables and finished games never confirm.
 */
export function shouldConfirmLeaveGame(
  current: NavEntry,
  target: NavEntry,
  ctx: LeaveGameContext,
): LeaveDecision {
  const none: LeaveDecision = { confirm: false, reason: null };
  const fromBoard = current.view === 'game' || current.view === 'chat';
  const toBoard = target.view === 'game' || target.view === 'chat';
  if (!fromBoard || toBoard) return none;
  if (!ctx.gameActive || ctx.gameOver) return none;
  if (ctx.isSeated === false) return none;
  if (ctx.isOnline) return { confirm: true, reason: 'active-online-game' };
  if (ctx.confirmForLocal === false) return none;
  if ((ctx.movesPlayed ?? 0) <= 0) return none;
  return { confirm: true, reason: 'active-local-game' };
}

export type BackAction =
  | { action: 'navigate'; target: Required<NavEntry> }
  | { action: 'confirm'; target: Required<NavEntry>; reason: NonNullable<LeaveDecision['reason']> }
  | { action: 'stay'; target: Required<NavEntry> };

/** Full Back decision: target resolution + leave confirmation + root. */
export function decideBackNavigation(
  current: NavEntry,
  previous: readonly NavEntry[],
  ctx: LeaveGameContext,
): BackAction {
  const target = resolveBackTarget(current, previous);
  if (navEntriesEqual(target, current)) return { action: 'stay', target };
  const leave = shouldConfirmLeaveGame(current, target, ctx);
  if (leave.confirm && leave.reason) {
    return { action: 'confirm', target, reason: leave.reason };
  }
  return { action: 'navigate', target };
}

/* ------------------------------------------------------------------ */
/* History stack manager                                               */
/* ------------------------------------------------------------------ */

export interface HistoryLike {
  pushState(state: unknown, unused: string, url?: string): void;
  replaceState(state: unknown, unused: string, url?: string): void;
  back(): void;
  readonly state?: unknown;
}

export interface NavWindowLike {
  history: HistoryLike;
  location?: { href?: string };
  addEventListener(type: string, listener: (event: { state?: unknown }) => void): void;
  removeEventListener(type: string, listener: (event: { state?: unknown }) => void): void;
}

export type NavChangeSource = 'push' | 'replace' | 'pop' | 'back' | 'reset';

export interface NavigationOptions {
  /** Starting entry; defaults to parsing the window URL. */
  initial?: NavEntry;
  /** Called after the current entry changes (render the new view here). */
  onNavigate?: (entry: Required<NavEntry>, source: NavChangeSource) => void;
  /**
   * Gate for leaving the current entry via Back/popstate. Return false
   * to stay (e.g. the user declined the leave-game confirmation); the
   * manager re-pushes the current entry so the browser Back is consumed
   * without leaving the app. Programmatic push() is never gated — the
   * caller already decided.
   */
  confirmLeave?: (from: Required<NavEntry>, to: Required<NavEntry>) => boolean;
  /** Custom URL builder; defaults to navEntryUrl(entry, location.href). */
  buildUrl?: (entry: Required<NavEntry>) => string;
  /** Seed history with replaceState on construction. Default true. */
  seedHistory?: boolean;
}

export interface NavigationStack {
  current(): Required<NavEntry>;
  /** All entries (including forward entries after a Back), oldest first. */
  entries(): Required<NavEntry>[];
  /** Index of the current entry within entries(). */
  index(): number;
  canGoBack(): boolean;
  /**
   * Navigate to a new entry. Consecutive duplicates are deduped: pushing
   * the current entry again is a no-op returning false (no history spam
   * from double-taps / re-renders). Pushing after a Back discards the
   * forward entries, like the browser.
   */
  push(entry: NavEntry): boolean;
  /** Swap the current entry in place (no new history entry). */
  replace(entry: NavEntry): boolean;
  /**
   * Ask the browser to go Back to the previous entry. Returns false at
   * the root or when confirmLeave vetoes; the actual move arrives via
   * popstate (onNavigate with source 'pop').
   */
  back(): boolean;
  /** Handle a popstate event/state; returns the entry now current. */
  handlePopState(state: unknown): Required<NavEntry>;
  /** Forget the stack and start again from `entry` (replaceState). */
  reset(entry: NavEntry): void;
  destroy(): void;
}

export function createNavigation(
  win: NavWindowLike,
  options: NavigationOptions = {},
): NavigationStack {
  const buildUrl = options.buildUrl
    ?? ((entry: Required<NavEntry>) => navEntryUrl(entry, win.location?.href));
  const initial = normalizeEntry(
    options.initial ?? parseNavEntryFromUrl(win.location?.href ?? '/'),
  );

  let stack: Required<NavEntry>[] = [initial];
  let idx = 0;
  let destroyed = false;
  // Entry a programmatic back() already confirmed leaving for, so the
  // popstate it triggers does not ask confirmLeave a second time.
  let backApprovedFor: Required<NavEntry> | null = null;

  const current = (): Required<NavEntry> => ({ ...stack[idx] });
  const emit = (source: NavChangeSource): void => {
    options.onNavigate?.(current(), source);
  };
  const writeHistory = (mode: 'push' | 'replace', entry: Required<NavEntry>): void => {
    try {
      const state = navHistoryState(entry);
      if (mode === 'push') win.history.pushState(state, '', buildUrl(entry));
      else win.history.replaceState(state, '', buildUrl(entry));
    } catch { /* history unavailable (sandboxed iframe) — stack still works */ }
  };

  if (options.seedHistory ?? true) writeHistory('replace', initial);

  const onPopState = (event: { state?: unknown }): void => {
    handlePopState(event?.state);
  };
  try { win.addEventListener('popstate', onPopState); } catch { /* no events */ }

  function moveTo(nextIdx: number, source: NavChangeSource): Required<NavEntry> {
    idx = nextIdx;
    emit(source);
    return current();
  }

  function handlePopState(state: unknown): Required<NavEntry> {
    if (destroyed) return current();
    const from = current();
    const tagged = navEntryFromHistoryState(state);

    // Find where the browser landed: prefer the entry just behind us
    // (Back), then just ahead (Forward), then any matching entry.
    let targetIdx = -1;
    if (tagged) {
      if (idx > 0 && navEntriesEqual(stack[idx - 1], tagged)) targetIdx = idx - 1;
      else if (idx < stack.length - 1 && navEntriesEqual(stack[idx + 1], tagged)) {
        targetIdx = idx + 1;
      } else {
        for (let i = stack.length - 1; i >= 0; i -= 1) {
          if (i !== idx && navEntriesEqual(stack[i], tagged)) { targetIdx = i; break; }
        }
      }
    }

    let target: Required<NavEntry>;
    if (targetIdx >= 0) {
      target = stack[targetIdx];
    } else if (tagged && !navEntriesEqual(tagged, from)) {
      // A tagged entry we no longer hold (e.g. after reset): adopt it.
      target = tagged;
      targetIdx = -2;
    } else {
      // Untagged/foreign state (initial page, another script): resolve
      // the in-app back target instead of leaving the app.
      target = resolveBackTarget(from, stack.slice(0, idx));
      if (navEntriesEqual(target, from)) return current(); // at root: stay
      const found = stack.slice(0, idx).map((e, i) => ({ e, i })).reverse()
        .find(({ e }) => navEntriesEqual(e, target));
      targetIdx = found ? found.i : -2;
    }

    if (navEntriesEqual(target, from)) return current();

    // Only gate moves away from the board; chat→game etc. pass freely
    // (shouldConfirmLeaveGame in the caller's confirmLeave decides).
    const preApproved = backApprovedFor !== null
      && navEntriesEqual(backApprovedFor, target);
    backApprovedFor = null;
    if (!preApproved && options.confirmLeave
      && !options.confirmLeave(from, { ...target })) {
      writeHistory('push', from); // consume the Back, stay in the game
      return current();
    }

    if (targetIdx >= 0) return moveTo(targetIdx, 'pop');
    // Adopting a resolved/foreign target: it becomes the new top,
    // truncating anything ahead of where we were.
    stack = [...stack.slice(0, idx), { ...target }];
    return moveTo(stack.length - 1, 'pop');
  }

  return {
    current,
    entries: () => stack.map((e) => ({ ...e })),
    index: () => idx,
    canGoBack: () => idx > 0,

    push(entry: NavEntry): boolean {
      const next = normalizeEntry(entry);
      if (navEntriesEqual(next, stack[idx])) return false;
      stack = [...stack.slice(0, idx + 1), next];
      idx = stack.length - 1;
      writeHistory('push', next);
      emit('push');
      return true;
    },

    replace(entry: NavEntry): boolean {
      const next = normalizeEntry(entry);
      if (navEntriesEqual(next, stack[idx])) return false;
      stack[idx] = next;
      writeHistory('replace', next);
      emit('replace');
      return true;
    },

    back(): boolean {
      if (idx <= 0) return false;
      const from = current();
      const target = { ...stack[idx - 1] };
      if (options.confirmLeave && !options.confirmLeave(from, target)) return false;
      backApprovedFor = target;
      try {
        win.history.back(); // the move itself arrives via popstate
      } catch {
        backApprovedFor = null;
        return false;
      }
      return true;
    },

    handlePopState,

    reset(entry: NavEntry): void {
      stack = [normalizeEntry(entry)];
      idx = 0;
      writeHistory('replace', stack[0]);
      emit('reset');
    },

    destroy(): void {
      destroyed = true;
      try { win.removeEventListener('popstate', onPopState); } catch { /* ignore */ }
    },
  };
}
