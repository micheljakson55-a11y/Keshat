import { Chess, type Color, type Move, type PieceSymbol, type Square } from 'chess.js';
import './styles.css';
import { t, list, type Lang, type StringKey } from './i18n';
import { BRAND } from './brand';
import { chooseBotMove, botAdvantage, bestMove, evaluateFen, BOT_RATINGS, type BotLevel } from './bot';
import { pieceSvg, PIECE_SETS, isPieceSetId, type PieceSetId } from './pieces';
import { openingFor } from './openings';
import {
  LocalProfileStore, categoryFor,
  type Profile, type ProfileStore, type GameResult, type ExperienceLevel,
} from './profile';
import { EXPERIENCE_INITIAL_RATING } from '../shared/rating';
import { playSound, setSoundEnabled, setSoundVolume, unlockAudio } from './sound';
import { qrCodeSvg } from './qr';
import { flagHtml, hydrateFlags } from './countries';
import {
  TableConnection, ensureGuest, listTables, createTable, getTable, quickMatch,
  inviteUrl, inviteShareText, whatsappShareUrl, syncProfileIfGuest, storedUser,
  storedToken, logout, submitReport, listServerGames,
  hasCompletedOnboarding, markOnboardingComplete, fetchAuthConfig, signInWithGoogle,
  saveStoredUser, storedExperience, saveExperience,
  OnlineError,
  type Seat, type SeatColor, type TableSummary, type TableInfo, type OnlineGame,
  type OnlineChatEntry, type OnlinePlayer, type ConnectionStatus, type ServerGameRecord,
  type AuthConfig,
} from './online';
import { VoiceCall, type VoiceSignal, type VoiceState, type VoiceFailure } from './voice';
import { recommendTables, validateCreateTable, type TableStatus } from './tables-logic';
import {
  createNavigation, shouldConfirmLeaveGame,
  type NavEntry, type NavigationStack,
} from './navigation';
import { createInstallManager, type InstallManager } from './install';

/* NOTE: uses chess.js directly for rendering/move generation. Online,
   the server (src/shared core in the table Durable Object) is the only
   authority: we render its GameState and send moves to it. Bot/local
   play is entirely local and unchanged when not online. */

type BoardStyle = 'majlis' | 'desert' | 'andalus';
type ThemeMode = 'dark' | 'light';
type Mode = 'bot' | 'local' | 'online';
type LocalMode = 'bot' | 'local';
type ColorChoice = 'w' | 'b' | 'random';
type Tab = 'home' | 'play' | 'learn' | 'tables' | 'settings' | 'game' | 'chat';

interface TcPreset { minutes: number | null; increment: number }
const TC_PRESETS: TcPreset[] = [
  { minutes: 1, increment: 0 },
  { minutes: 3, increment: 0 },
  { minutes: 3, increment: 2 },
  { minutes: 5, increment: 0 },
  { minutes: 5, increment: 3 },
  { minutes: 10, increment: 0 },
  { minutes: 10, increment: 5 },
  { minutes: null, increment: 0 },
];

const PIECE_VALUES: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

interface Settings {
  /** settings schema version; v2 = Andalus default board migration */
  v: number;
  lang: Lang;
  theme: ThemeMode;
  style: BoardStyle;
  pieceSet: PieceSetId;
  coordinates: boolean;
  hint: boolean;
  focus: boolean;
  evalBar: boolean;
  sound: boolean;
  soundVolume: number;
  mode: LocalMode;
  level: BotLevel;
  colorChoice: ColorChoice;
  tcIndex: number;
}
const SETTINGS_KEY = 'majlis-chess-settings-v1';
/** localStorage key holding just the piece-set id (majlis|andalus|desert|minimal). */
const PIECES_KEY = 'majlis-chess-pieces';
const settings: Settings = loadSettings();

function loadSettings(): Settings {
  const base: Settings = {
    v: 2,
    lang: 'ar', theme: 'dark', style: 'andalus', pieceSet: 'majlis', coordinates: true, hint: true, focus: false,
    evalBar: false, sound: true, soundVolume: 0.75, mode: 'bot',
    level: 'medium', colorChoice: 'w', tcIndex: 3,
  };
  let merged = base;
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<Settings>;
      merged = { ...base, ...saved };
      // v2 migration (2027-01-01): Andalus becomes the default board for
      // everyone once. Profile/ratings live under separate keys, untouched.
      // The user can switch back in settings; that choice then persists.
      if (saved.v !== 2) {
        merged.style = 'andalus';
        merged.v = 2;
        try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged)); } catch { /* ignore */ }
      }
    }
    // Dedicated piece-set key (also written by the picker) wins over settings.
    const piecesKey = localStorage.getItem(PIECES_KEY);
    if (isPieceSetId(piecesKey)) merged.pieceSet = piecesKey;
  } catch { /* keep defaults */ }
  if (!isPieceSetId(merged.pieceSet)) merged.pieceSet = 'majlis';
  // URL overrides (QA screenshots / shared links): ?pieces= ?style= ?coords= ?eval= ?lang=
  try {
    const q = new URLSearchParams(window.location.search);
    const pieces = q.get('pieces');
    if (isPieceSetId(pieces)) merged.pieceSet = pieces;
    const style = q.get('style');
    if (style === 'majlis' || style === 'desert' || style === 'andalus') merged.style = style;
    if (q.get('coords') === '0') merged.coordinates = false;
    if (q.get('coords') === '1') merged.coordinates = true;
    if (q.get('eval') === '1') merged.evalBar = true;
    if (q.get('eval') === '0') merged.evalBar = false;
    const lang = q.get('lang');
    if (lang === 'ar' || lang === 'en') merged.lang = lang;
    const theme = q.get('theme');
    if (theme === 'light' || theme === 'dark') merged.theme = theme;
  } catch { /* no URL access */ }
  if (merged.theme !== 'light' && merged.theme !== 'dark') merged.theme = 'dark';
  if (typeof merged.soundVolume !== 'number' || !Number.isFinite(merged.soundVolume)) {
    merged.soundVolume = 0.75;
  } else {
    merged.soundVolume = Math.max(0, Math.min(1, merged.soundVolume));
  }
  return merged;
}
function applyTheme(theme: ThemeMode): void {
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'light' ? '#f5f2eb' : BRAND.themeColor);
}
function saveSettings(): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    localStorage.setItem(PIECES_KEY, settings.pieceSet);
  } catch { /* ignore */ }
}
const pieceName = (type: PieceSymbol): string =>
  L(type === 'k' ? 'pieceKing' : type === 'q' ? 'pieceQueen' : type === 'r' ? 'pieceRook'
    : type === 'b' ? 'pieceBishop' : type === 'n' ? 'pieceKnight' : 'piecePawn');
const svgPiece = (color: Color, type: PieceSymbol): string =>
  pieceSvg(settings.pieceSet, color, type);
const L = (key: Exclude<StringKey, 'botReplies' | 'phrases'>): string => t(settings.lang, key);

/* ---------------- game state ---------------- */
const store: ProfileStore = new LocalProfileStore();
let profile: Profile | null = null;

let game = new Chess();
let orientation: Color = 'w';
let humanColor: Color = 'w';
let gameMode: Mode = settings.mode;
let gameLevel: BotLevel = settings.level;
let gameTc: TcPreset = TC_PRESETS[settings.tcIndex];
let clocks: Record<Color, number> | null = null; // ms remaining
let lastTickAt = 0;
let clockStarted = false;
let gameOver = false;
let endHeadline = '';
let endSub = '';
let endKind: 'win' | 'loss' | 'draw' | null = null;
let endReason = '';
let endWinner: Color | null = null;
let ratingDelta: { before: number; after: number } | null = null;
let colorOverride: Color | null = null;
let recorded = false;
let selected: Square | null = null;
let legalTargets: Move[] = [];
let lastMove: { from: Square; to: Square } | null = null;
let pendingPromotion: { from: Square; to: Square } | null = null;
let botTimer: number | null = null;
let premove: { from: Square; to: Square } | null = null;
let premoveSelected: Square | null = null;
let premoveTargets: Square[] = [];
let hintMove: { from: Square; to: Square } | null = null;
let endResult = '*';
let zenMode = (() => {
  try {
    const z = new URLSearchParams(window.location.search).get('zen');
    if (z === '1') return true;
    if (z === '0') return false;
  } catch { /* fall through to the saved setting */ }
  return settings.focus;
})();
let localVoiceMuted = false;
type PlayChoice = 'friend' | 'online' | 'bot' | 'local';
let playChoice: PlayChoice = 'friend';
let activeTab: Tab = (() => {
  try {
    const q = new URLSearchParams(window.location.search);
    if (q.get('table')) return 'game'; // invite link: straight to the table
    const qa = q.get('qa');
    if (qa === 'home') return 'home';
    if (qa) return 'game';
    const tab = q.get('tab');
    return tab === 'play' || tab === 'learn' || tab === 'tables' || tab === 'settings' || tab === 'game' || tab === 'chat'
      ? tab : 'home'; // opening the link lands on a respectable home page
  } catch { return 'home'; }
})();
let menuOpen = (() => {
  try { return new URLSearchParams(window.location.search).get('menu') === '1'; }
  catch { return false; }
})();
let stripExpanded = false;

interface ChatMsg { from: 'me' | 'them'; name: string; text: string; country?: string; pending?: boolean; failed?: boolean; clientMsgId?: string; errorNote?: string; senderId?: string }

const MUTED_KEY = 'keshat-muted-players-v1';
const mutedPlayers = new Set<string>(
  (() => {
    try {
      const raw = localStorage.getItem(MUTED_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [];
    } catch { return []; }
  })(),
);
function saveMutedPlayers(): void {
  try { localStorage.setItem(MUTED_KEY, JSON.stringify([...mutedPlayers])); } catch { /* ignore */ }
}
function opponentOnlineId(): string | null {
  if (!online) return null;
  const seat = mySeatColor();
  if (!seat) return null;
  const oppSeat: SeatColor = seat === 'w' ? 'black' : 'white';
  return online.table?.seats[oppSeat]?.id ?? null;
}
const chatMsgs: ChatMsg[] = [];

/* ---------------- online (Phase 2) state ----------------
   Choice notes:
   - Auto-ready: sitting at a table readies you immediately (invite
     link, quick match and lobby joins are all one-tap). No «جاهز»
     button to hunt for; the banner says so plainly.
   - Optimistic moves: your move shows instantly, then the server's
     move_applied confirms it. On a server error we roll back to the
     last server GameState. Premove stays bot-only (online premove
     against a human clock needs more care than this phase allows). */
interface OnlineState {
  code: string;
  conn: TableConnection | null;
  status: ConnectionStatus | 'failed';
  failReason: 'offline' | 'replaced' | 'generic' | null;
  table: TableInfo | null;
  game: OnlineGame | null;
  mySeat: Seat | null;
  myUserId: string | null;
  /** serverTime - Date.now(), refreshed on snapshot/pong */
  serverOffsetMs: number;
  drawOfferBy: SeatColor | null;
  drawOfferMine: boolean;
  rematchMine: boolean;
  rematchTheirs: boolean;
  readySent: boolean;
  startedToastShown: boolean;
  pendingMove: { id: string; to: Square; frozenClocks: Record<Color, number> | null } | null;
  serverPgn: string | null;
  isQuickmatch?: boolean;
  quickmatchSlow?: boolean;
  voice: VoiceCall | null;
  opponentAudioMuted: boolean;
  voiceState: VoiceState;
  voiceFailure: VoiceFailure;
  voiceMuted: boolean;
  remoteMuted: boolean;
  opponentVoiceWaiting: boolean;
  pendingVoiceSignals: VoiceSignal[];
  speakingSelf: boolean;
  speakingRemote: boolean;
}
let online: OnlineState | null = null;
const onlineChat: ChatMsg[] = [];
let chatDraft = '';

const isOnline = (): boolean => gameMode === 'online' && online !== null;
const mySeatColor = (): Color | null =>
  online?.mySeat === 'white' ? 'w' : online?.mySeat === 'black' ? 'b' : null;
const seatToColor = (seat: SeatColor): Color => (seat === 'white' ? 'w' : 'b');
const colorToSeat = (color: Color): SeatColor => (color === 'w' ? 'white' : 'black');
const tableState = (): string => (online?.table?.state ?? '').toLowerCase();
const onlinePlaying = (): boolean =>
  isOnline() && (tableState() === 'playing' || online?.game?.status === 'active');

const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => {
  const el = document.querySelector(sel);
  if (!el) throw new Error(`missing element ${sel}`);
  return el as T;
};
const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

function tcLabel(tc: TcPreset): string {
  if (tc.minutes === null) return L('noClock');
  return tc.increment > 0 ? `${tc.minutes}+${tc.increment}` : `${tc.minutes} ${L('minutes')}`;
}
function tcShort(tc: TcPreset): string {
  return tc.minutes === null ? '∞' : `${tc.minutes}+${tc.increment}`;
}
function displayName(): string {
  return profile?.name?.trim() ? profile.name.trim() : L('guest');
}
/** Arabic-Indic numerals in Arabic UI, western numerals in English. */
function fmtNum(n: number): string {
  return settings.lang === 'ar'
    ? String(n).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)])
    : String(n);
}
/* ---- unified rating / automatic flag / default avatar ---- */
/** The one displayed rating: online overall when known, else local overall. */
function myOverallRating(): number {
  const ou = storedUser();
  if (ou) {
    if (typeof ou.rating === 'number') return ou.rating;
    if (typeof ou.ratings?.overall === 'number') return ou.ratings.overall;
  }
  return profile?.overall.rating ?? 1500;
}
/** Automatic flag from the server only — local profile country is not trusted. */
function myCountry(): string {
  return storedUser()?.country ?? '';
}
function currentExperience(): ExperienceLevel | null {
  return profile?.experience ?? storedExperience();
}
/**
 * Everyone gets the default Keshat avatar; a Google photo (avatarUrl)
 * replaces it when present. No avatar picker anymore.
 */
function defaultAvatarHtml(avatarUrl?: string | null): string {
  const src = avatarUrl && /^https:\/\//.test(avatarUrl) ? avatarUrl : '/icons/logo-identity.png';
  return `<span class="default-avatar" aria-hidden="true"><img src="${esc(src)}" alt="" referrerpolicy="no-referrer" /></span>`;
}
function myAvatarHtml(): string {
  return defaultAvatarHtml(storedUser()?.avatarUrl);
}
const EXPERIENCE_OPTIONS: { value: ExperienceLevel; titleKey: 'expBeginner' | 'expIntermediate' | 'expAdvanced'; descKey: 'expBeginnerDesc' | 'expIntermediateDesc' | 'expAdvancedDesc' }[] = [
  { value: 'beginner', titleKey: 'expBeginner', descKey: 'expBeginnerDesc' },
  { value: 'intermediate', titleKey: 'expIntermediate', descKey: 'expIntermediateDesc' },
  { value: 'advanced', titleKey: 'expAdvanced', descKey: 'expAdvancedDesc' },
];
function expOptionsHtml(selected: ExperienceLevel): string {
  return `<div class="field"><label>${esc(L('expTitle'))}</label>
    <div class="exp-options" role="group" aria-label="${esc(L('expTitle'))}">
      ${EXPERIENCE_OPTIONS.map((o) => `
      <button type="button" class="exp-option ${o.value === selected ? 'active' : ''}"
              data-exp="${o.value}" aria-pressed="${o.value === selected}">
        <span class="exp-title">${esc(L(o.titleKey))}</span>
        <span class="exp-desc">${esc(L(o.descKey))}</span>
        <span class="exp-desc">${esc(L('expStartingRating'))} ${fmtNum(EXPERIENCE_INITIAL_RATING[o.value])}</span>
      </button>`).join('')}
    </div>
    <p class="field-note">${esc(L('expNote'))}</p>
  </div>`;
}
function wireExpOptions(root: HTMLElement, onPick: (exp: ExperienceLevel) => void): void {
  root.querySelectorAll<HTMLButtonElement>('[data-exp]').forEach((b) => {
    b.addEventListener('click', () => {
      const exp = b.dataset.exp as ExperienceLevel;
      root.querySelectorAll<HTMLButtonElement>('[data-exp]').forEach((x) => {
        const active = x.dataset.exp === exp;
        x.classList.toggle('active', active);
        x.setAttribute('aria-pressed', String(active));
      });
      onPick(exp);
    });
  });
}
async function saveChosenExperience(exp: ExperienceLevel): Promise<void> {
  saveExperience(exp);
  profile = await store.updateExperience(exp);
}
function botDisplayName(): string {
  const lvl = gameLevel === 'easy' ? L('easy') : gameLevel === 'medium' ? L('medium') : L('hard');
  return `${L('botName')} (${lvl})`;
}
function isHumanTurn(): boolean {
  if (gameOver) return false;
  if (gameMode === 'local') return true;
  if (gameMode === 'online') {
    const mine = mySeatColor();
    return !!mine && onlinePlaying() && game.turn() === mine
      && !online?.pendingMove && online?.status === 'open';
  }
  return game.turn() === humanColor;
}
function inProgress(): boolean {
  if (isOnline()) return onlinePlaying() && !gameOver;
  return !gameOver && game.history().length > 0;
}

/* ---------------- toast & modal ---------------- */
let toastTimer: number | null = null;
function toast(text: string): void {
  let box = document.querySelector('.toast');
  if (!box) {
    box = document.createElement('div');
    box.className = 'toast';
    document.body.appendChild(box);
  }
  box.innerHTML = `<div>${esc(text)}</div>`;
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { if (box) box.innerHTML = ''; }, 4200);
}

function confirmModal(text: string, yesLabel?: string, noLabel?: string): Promise<boolean> {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `
      <div class="modal" role="alertdialog" aria-modal="true">
        <p>${esc(text)}</p>
        <div class="row">
          <button class="btn primary" data-yes>${esc(yesLabel ?? L('yes'))}</button>
          <button class="btn" data-no>${esc(noLabel ?? L('cancel'))}</button>
        </div>
      </div>`;
    document.body.appendChild(back);
    const done = (v: boolean): void => { back.remove(); resolve(v); };
    back.querySelector('[data-yes]')?.addEventListener('click', () => done(true));
    back.querySelector('[data-no]')?.addEventListener('click', () => done(false));
    back.addEventListener('click', (e) => { if (e.target === back) done(false); });
  });
}

/* ---------------- app skeleton ---------------- */
function styleName(style: BoardStyle): string {
  return style === 'majlis' ? L('styleMajlis') : style === 'desert' ? L('styleDesert') : L('styleAndalus');
}

/* inline SVG icons (stroke=currentColor, drawn for this app) */
const ICONS: Record<string, string> = {
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 6h9M16 6h5M3 12h3M10 12h11M3 18h11M18 18h3"/><circle cx="14" cy="6" r="2.3" fill="#262421"/><circle cx="8" cy="12" r="2.3" fill="#262421"/><circle cx="16" cy="18" r="2.3" fill="#262421"/></svg>',
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/></svg>',
  micOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5.5A3 3 0 0 1 15 6v3M9 10v1a3 3 0 0 0 5.2 2M5.5 11a6.5 6.5 0 0 0 10.6 5M18.5 11a6.5 6.5 0 0 1-.7 2.7M12 17.5V21M8.5 21h7M4 4l16 16"/></svg>',
  chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-8 8H4l2.3-2.9A8 8 0 1 1 21 12z"/></svg>',
  flag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 21V4"/><path d="M5 4h12l-2.5 4L17 12H5"/></svg>',
  dots: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  flip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 4v13M7 4L4 7M7 4l3 3M17 20V7M17 20l3-3M17 20l-3-3"/></svg>',
  bulb: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18h6M10 21h4M12 3a6 6 0 0 1 3.5 10.9c-.7.5-1 1.2-1 2.1h-5c0-.9-.3-1.6-1-2.1A6 6 0 0 1 12 3z"/></svg>',
  invite: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M3 20c.8-3.2 3.2-5 6-5s5.2 1.8 6 5M18.5 5v6M15.5 8h6"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.2 10.8l7.6-3.6M8.2 13.2l7.6 3.6"/></svg>',
  focus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
  sound: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10v4h3.5L12 18V6l-4.5 4H4z"/><path d="M15.5 9.5a4 4 0 0 1 0 5M18 7a7.5 7.5 0 0 1 0 10"/></svg>',
  tables: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="3.5" y="3.5" width="7.5" height="7.5" rx="1.5"/><rect x="13" y="3.5" width="7.5" height="7.5" rx="1.5"/><rect x="3.5" y="13" width="7.5" height="7.5" rx="1.5"/><rect x="13" y="13" width="7.5" height="7.5" rx="1.5"/></svg>',
  profile: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.8"/><path d="M4.5 20.5c1-3.8 4-6 7.5-6s6.5 2.2 7.5 6"/></svg>',
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 11.5 12 4l8 7.5M6.5 9.5V20h11V9.5"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>',
  takeback: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 6 4.5 10l4 4"/><path d="M4.5 10H14a5.5 5.5 0 0 1 0 11h-3"/></svg>',
  learn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 18V5.5M20 18H6.5A2.5 2.5 0 0 0 4 20.5"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11M7.5 11 12 15.5 16.5 11M5 20h14"/></svg>',
  globe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.7 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3z"/></svg>',
};

function buildApp(): void {
  document.documentElement.lang = settings.lang;
  document.documentElement.dir = settings.lang === 'ar' ? 'rtl' : 'ltr';
  applyTheme(settings.theme);
  document.title = settings.lang === 'ar' ? `${BRAND.nameAr} | ${BRAND.nameEn}` : `${BRAND.nameEn} | ${BRAND.nameAr}`;

  const menuItem = (id: string, icon: string, label: string): string =>
    `<button id="${id}"><span class="mi">${ICONS[icon]}</span>${esc(label)}</button>`;

  $('#app').innerHTML = `
  <div class="wrap">
    <header class="top">
      <div class="brand">
        <div class="mark" aria-hidden="true"><img src="/icons/logo-identity.png" alt="" width="25" height="40" /></div>
        <h1>${esc(L('appName'))}</h1>
      </div>
      <div class="top-actions">
        <button id="install-btn" class="install-btn" hidden>${ICONS.download}<span>${esc(L('installApp'))}</span></button>
        <button class="icon-btn" id="btn-invite-top" aria-label="${esc(L('invite'))}" title="${esc(L('invite'))}">${ICONS.invite}</button>
      </div>
    </header>

    <div class="layout">
      <section class="board-col" aria-label="${esc(L('appName'))}">
        <div class="move-strip" id="move-strip" dir="ltr" aria-label="${esc(L('moves'))}"></div>
        <div class="online-banner" id="online-banner" hidden></div>
        <div class="player-bar" id="bar-top"></div>
        <div class="board-row">
          <div class="eval-bar" id="eval-bar" role="meter" aria-label="${esc(L('evalLabel'))}"
               aria-valuemin="0" aria-valuemax="100" aria-valuenow="50" ${settings.evalBar ? '' : 'hidden'}>
            <div class="eval-white" id="eval-white"></div>
            <span class="eval-num" id="eval-num"></span>
          </div>
          <div class="board-frame">
            <div class="board style-${settings.style}${settings.coordinates ? '' : ' no-coords'}" id="board"
                 tabindex="0" role="group" aria-label="${esc(L('boardLabel'))}"></div>
          </div>
        </div>
        <div class="player-bar" id="bar-bottom"></div>

        <button class="strip" id="strip" aria-expanded="${stripExpanded}" aria-label="${esc(L('moves'))}">
          <span class="strip-status" id="strip-status" role="status"></span>
          <span class="strip-opening" id="strip-opening"></span>
          <span class="chev" aria-hidden="true">${stripExpanded ? '▴' : '▾'}</span>
        </button>
        <div class="strip-moves-full moves" id="strip-moves-full" ${stripExpanded ? '' : 'hidden'}></div>

        <div class="action-wrap">
          <div class="more-menu" id="more-menu" role="menu" ${menuOpen ? '' : 'hidden'}>
            ${menuItem('btn-new', 'plus', L('newGame'))}
            ${menuItem('btn-draw-menu', 'flag', L('drawOffer'))}
            ${menuItem('btn-hint', 'bulb', L('hint'))}
            ${menuItem('btn-flip', 'flip', L('flip'))}
            <div class="menu-sep"></div>
            ${menuItem('btn-copy-pgn-menu', 'copy', L('copyPgn'))}
            ${menuItem('btn-share-card-menu', 'share', L('shareCard'))}
            <div class="menu-sep"></div>
            ${menuItem('btn-home-menu', 'home', L('home'))}
          </div>
          <div class="action-bar">
            <button class="action-btn" id="btn-more" aria-haspopup="menu" aria-expanded="${menuOpen}" aria-label="${esc(L('more'))}">${ICONS.dots}<span>${esc(L('more'))}</span></button>
            <button class="action-btn" id="btn-chat">${ICONS.chat}<span>${esc(L('chat'))}</span></button>
            <button class="action-btn voice-centre" id="btn-voice">${ICONS.mic}<span>${esc(L('voiceTitle'))}</span></button>
            <button class="action-btn" id="btn-takeback">${ICONS.takeback}<span>${esc(L('takeback'))}</span></button>
            <button class="action-btn" id="btn-resign">${ICONS.flag}<span>${esc(L('resign'))}</span></button>
          </div>
        </div>
      </section>

      <aside class="panel" id="panel">
        <div class="sheet-head">
          <button class="btn sheet-back" id="btn-sheet-back">${settings.lang === 'ar' ? '→' : '←'} ${esc(L('backToGame'))}</button>
          <h2 id="sheet-title"></h2>
        </div>
        <div class="tab-body" id="tab-body"></div>
      </aside>
    </div>
    <button class="btn zen-exit" id="btn-zen-exit" ${zenMode ? '' : 'hidden'}>${esc(L('zenExit'))}</button>
    <nav class="bottom-nav" aria-label="${esc(L('appName'))}">
      ${(['home', 'play', 'learn', 'tables', 'settings'] as Tab[]).map((tab) =>
        `<button data-tab="${tab}" class="${tab === activeTab ? 'active' : ''}" aria-current="${tab === activeTab}">${ICONS[tab === 'home' ? 'home' : tab === 'play' ? 'play' : tab === 'learn' ? 'learn' : tab === 'tables' ? 'tables' : 'gear']}<span>${esc(L(tab as 'home' | 'play' | 'learn' | 'tables' | 'settings'))}</span></button>`).join('')}
    </nav>
  </div>`;

  const closeMenu = (): void => {
    menuOpen = false;
    const menu = document.querySelector<HTMLElement>('#more-menu');
    if (menu) menu.hidden = true;
    document.querySelector('#btn-more')?.setAttribute('aria-expanded', 'false');
  };
  const on = (sel: string, fn: () => void): void => {
    document.querySelector(sel)?.addEventListener('click', () => { closeMenu(); fn(); });
  };
  on('#btn-new', () => void requestNewGame());
  on('#btn-flip', () => {
    orientation = orientation === 'w' ? 'b' : 'w';
    renderBoard(true);
    renderBars();
    renderEval();
  });
  on('#btn-hint', () => showHint());
  on('#btn-copy-pgn-menu', () => void copyPgn());
  on('#btn-share-card-menu', () => void shareGameCard());
  on('#btn-draw-menu', () => requestDraw());
  on('#btn-home-menu', () => goTab('home'));
  $('#btn-sheet-back').addEventListener('click', () => closeSheet());
  document.querySelector('#btn-zen-exit')?.addEventListener('click', () => {
    settings.focus = false;
    saveSettings();
    setZen(false);
  });
  $('#btn-invite-top').addEventListener('click', () => void invite());
  document.querySelector('#install-btn')?.addEventListener('click', () => void onInstallButton());
  renderInstallButton();
  $('#btn-voice').addEventListener('click', () => onVoiceButton());
  $('#btn-chat').addEventListener('click', () => goTab('chat'));
  $('#btn-resign').addEventListener('click', () => void requestResign());
  $('#btn-takeback').addEventListener('click', () => void requestTakeback());
  $('#btn-more').addEventListener('click', (e) => {
    e.stopPropagation();
    menuOpen = !menuOpen;
    const menu = $('#more-menu');
    menu.hidden = !menuOpen;
    $('#btn-more').setAttribute('aria-expanded', String(menuOpen));
  });
  document.addEventListener('click', (e) => {
    if (menuOpen && !(e.target as HTMLElement).closest('.action-wrap')) closeMenu();
  });
  $('#strip').addEventListener('click', () => {
    stripExpanded = !stripExpanded;
    const full = $('#strip-moves-full');
    full.hidden = !stripExpanded;
    $('#strip').setAttribute('aria-expanded', String(stripExpanded));
    const chev = document.querySelector<HTMLElement>('#strip .chev');
    if (chev) chev.textContent = stripExpanded ? '▴' : '▾';
    if (stripExpanded) renderMovesInto(full);
  });
  document.body.classList.toggle('zen', zenMode);
  const hintBtnInit = document.querySelector<HTMLElement>('#btn-hint');
  if (hintBtnInit) hintBtnInit.hidden = !settings.hint;
  syncView();
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => {
    b.addEventListener('click', () => goTab(b.dataset.tab as Tab));
  });

  attachBoardPointer();
  renderTab();
}

/* ---------------- board rendering ---------------- */
interface PieceEl { type: PieceSymbol; color: Color; square: Square; el: HTMLDivElement }
let pieceEls: PieceEl[] = [];

function squareXY(sq: Square): { col: number; row: number } {
  const file = sq.charCodeAt(0) - 97;
  const rank = sq.charCodeAt(1) - 49; // 0 = rank1
  return orientation === 'w'
    ? { col: file, row: 7 - rank }
    : { col: 7 - file, row: rank };
}
function xySquare(col: number, row: number): Square {
  const file = orientation === 'w' ? col : 7 - col;
  const rank = orientation === 'w' ? 7 - row : row;
  return `${'abcdefgh'[file]}${rank + 1}` as Square;
}
function placePiece(p: PieceEl): void {
  const { col, row } = squareXY(p.square);
  p.el.style.transform = `translate(${col * 100}%, ${row * 100}%)`;
}

function renderBoard(rebuild = false): void {
  const board = $('#board');
  board.className = `board style-${settings.style}${settings.coordinates ? '' : ' no-coords'}`;

  if (rebuild || !board.querySelector('.sq')) {
    board.querySelectorAll('.sq').forEach((e) => e.remove());
    pieceEls = [];
    board.querySelectorAll('.piece').forEach((e) => e.remove());
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const sq = xySquare(col, row);
        const file = sq.charCodeAt(0) - 97;
        const rank = sq.charCodeAt(1) - 49;
        const div = document.createElement('div');
        div.className = `sq ${(file + rank) % 2 === 1 ? 'light' : 'dark'}`;
        div.dataset.square = sq;
        div.style.left = `${col * 12.5}%`;
        div.style.top = `${row * 12.5}%`;
        let coords = '';
        if (col === 0) coords += `<span class="coord rank">${rank + 1}</span>`;
        if (row === 7) coords += `<span class="coord file">${'abcdefgh'[file]}</span>`;
        div.innerHTML = coords;
        board.appendChild(div);
      }
    }
  }

  // highlights
  const checkSquare = game.isCheck()
    ? (game.board().flat().find((s) => s && s.type === 'k' && s.color === game.turn())?.square ?? null)
    : null;
  board.querySelectorAll<HTMLElement>('.sq').forEach((div) => {
    const sq = div.dataset.square as Square;
    div.classList.toggle('last', !!lastMove && (sq === lastMove.from || sq === lastMove.to));
    div.classList.toggle('selected', sq === selected);
    div.classList.toggle('check', sq === checkSquare);
    div.classList.toggle('hint-sq', !!hintMove && (sq === hintMove.from || sq === hintMove.to));
    div.classList.toggle('premove-sq',
      (!!premove && (sq === premove.from || sq === premove.to)) || sq === premoveSelected);
    div.classList.toggle('premove-target', premoveTargets.includes(sq));
    div.querySelector('.dot')?.remove();
    const target = legalTargets.find((m) => m.to === sq);
    if (target) {
      const dot = document.createElement('span');
      dot.className = `dot${target.captured ? ' capture' : ''}`;
      dot.innerHTML = '<i></i>';
      div.appendChild(dot);
    }
  });

  board.querySelector('.hint-arrow')?.remove();
  if (hintMove) {
    const a = squareXY(hintMove.from);
    const b = squareXY(hintMove.to);
    const arrow = document.createElement('div');
    arrow.className = 'hint-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.innerHTML = `<svg viewBox="0 0 800 800" preserveAspectRatio="none">
      <defs><marker id="hint-head" markerWidth="4" markerHeight="4" refX="2.2" refY="2" orient="auto">
        <path d="M0 0 L4 2 L0 4 Z" fill="#f0d48a"/></marker></defs>
      <line x1="${a.col * 100 + 50}" y1="${a.row * 100 + 50}" x2="${b.col * 100 + 50}" y2="${b.row * 100 + 50}"
        stroke="#f0d48a" stroke-width="26" stroke-linecap="round" opacity="0.85" marker-end="url(#hint-head)"/>
    </svg>`;
    board.appendChild(arrow);
  }

  // pieces: diff against previous so moves slide instead of jumping
  const wanted: { type: PieceSymbol; color: Color; square: Square }[] = [];
  for (const row of game.board()) {
    for (const s of row) if (s) wanted.push({ type: s.type, color: s.color, square: s.square });
  }
  const used = new Set<PieceEl>();
  const next: PieceEl[] = [];
  // exact-square matches first, then nearest same piece (the mover)
  const match = (w: (typeof wanted)[number], exactOnly: boolean): PieceEl | undefined => {
    let best: PieceEl | undefined;
    let bestDist = Infinity;
    for (const p of pieceEls) {
      if (used.has(p) || p.type !== w.type || p.color !== w.color) continue;
      if (exactOnly && p.square !== w.square) continue;
      const a = squareXY(p.square);
      const b = squareXY(w.square);
      const d = Math.abs(a.col - b.col) + Math.abs(a.row - b.row);
      if (d < bestDist) { bestDist = d; best = p; }
    }
    return best;
  };
  const unmatched: typeof wanted = [];
  for (const w of wanted) {
    const p = match(w, true);
    if (p) { used.add(p); p.square = w.square; next.push(p); }
    else unmatched.push(w);
  }
  for (const w of unmatched) {
    // promotion: a pawn element may become the promoted piece
    let p = match(w, false);
    if (!p) {
      const pawn = pieceEls.find((x) => !used.has(x) && x.type === 'p' && x.color === w.color);
      if (pawn) { p = pawn; p.type = w.type; p.el.innerHTML = svgPiece(w.color, w.type); }
    }
    if (p) {
      used.add(p);
      p.square = w.square;
      next.push(p);
    } else {
      const el = document.createElement('div');
      el.className = `piece ${w.color === 'w' ? 'white' : 'black'}`;
      el.innerHTML = svgPiece(w.color, w.type);
      el.setAttribute('aria-hidden', 'true');
      el.dataset.square = w.square;
      board.appendChild(el);
      const created: PieceEl = { type: w.type, color: w.color, square: w.square, el };
      placePiece(created);
      next.push(created);
    }
  }
  for (const p of pieceEls) {
    if (used.has(p)) continue;
    // captured piece fades/scales out under the capturer; others vanish
    if (lastMove && p.square === lastMove.to && !rebuild) {
      p.el.classList.add('captured-out');
      const el = p.el;
      window.setTimeout(() => el.remove(), 210);
    } else {
      p.el.remove();
    }
  }
  pieceEls = next;
  const pendingSq = online?.pendingMove?.to ?? null;
  for (const p of pieceEls) {
    p.el.dataset.square = p.square;
    p.el.classList.toggle('lifted', p.square === selected);
    p.el.classList.toggle('pending', pendingSq !== null && p.square === pendingSq);
    p.el.classList.toggle('mine', isHumanTurn() && p.color === game.turn());
    if (!p.el.classList.contains('dragging')) placePiece(p);
  }
  renderPromotion();
}

function renderPromotion(): void {
  const board = $('#board');
  board.querySelector('.promo-overlay')?.remove();
  if (!pendingPromotion) return;
  const color = game.turn();
  const overlay = document.createElement('div');
  overlay.className = 'promo-overlay';
  overlay.innerHTML = `
    <h2>${esc(L('promotion'))}</h2>
    <div class="promo-row">
      ${(['q', 'r', 'b', 'n'] as PieceSymbol[]).map((p) =>
        `<button data-promo="${p}" aria-label="${esc(pieceName(p))}">${svgPiece(color, p)}</button>`).join('')}
    </div>
    <button class="btn" data-promo-cancel>${esc(L('cancel'))}</button>`;
  board.appendChild(overlay);
  overlay.querySelectorAll<HTMLButtonElement>('[data-promo]').forEach((b) => {
    b.addEventListener('click', () => {
      const promo = b.dataset.promo as PieceSymbol;
      const pending = pendingPromotion;
      pendingPromotion = null;
      if (pending) doMove(pending.from, pending.to, promo);
    });
  });
  overlay.querySelector('[data-promo-cancel]')?.addEventListener('click', () => {
    pendingPromotion = null;
    clearSelection();
    renderBoard();
  });
}

function clearSelection(): void {
  selected = null;
  legalTargets = [];
}
function selectSquare(sq: Square): void {
  selected = sq;
  legalTargets = game.moves({ square: sq, verbose: true });
  playSound('select');
}

/** Legal targets if it were the human's turn now (for premove queueing). */
function premoveTargetsFor(sq: Square): Square[] {
  const parts = game.fen().split(' ');
  parts[1] = humanColor;
  parts[3] = '-'; // en passant cannot be premoved reliably
  try {
    const clone = new Chess(parts.join(' '));
    return [...new Set(clone.moves({ square: sq, verbose: true }).map((m) => m.to))];
  } catch {
    return [];
  }
}
function clearPremove(notify = false): void {
  if (premove && notify) toast(L('premoveCancelled'));
  premove = null;
  premoveSelected = null;
  premoveTargets = [];
}
function canPremove(): boolean {
  return gameMode === 'bot' && !gameOver && !pendingPromotion && game.turn() !== humanColor;
}

/* pointer: tap-to-move + drag (+ tap-tap premove while the bot thinks) */
function attachBoardPointer(): void {
  const board = $('#board');
  let drag: { from: Square; piece: PieceEl; startX: number; startY: number; active: boolean } | null = null;

  const squareAt = (e: PointerEvent): Square | null => {
    const rect = board.getBoundingClientRect();
    const col = Math.floor(((e.clientX - rect.left) / rect.width) * 8);
    const row = Math.floor(((e.clientY - rect.top) / rect.height) * 8);
    if (col < 0 || col > 7 || row < 0 || row > 7) return null;
    return xySquare(col, row);
  };

  board.addEventListener('contextmenu', (e) => {
    if (premove || premoveSelected) {
      e.preventDefault();
      clearPremove(true);
      renderBoard();
    }
  });

  board.addEventListener('pointerdown', (e) => {
    if (pendingPromotion) return;
    const sq = squareAt(e);
    if (!sq) return;
    if (!isHumanTurn()) {
      // premove: tap own piece, then tap its destination
      if (!canPremove()) return;
      if (premoveSelected && premoveTargets.includes(sq)) {
        premove = { from: premoveSelected, to: sq };
        premoveSelected = null;
        premoveTargets = [];
        playSound('select');
        toast(L('premoveSet'));
        renderBoard();
        return;
      }
      const piece = game.get(sq);
      if (piece && piece.color === humanColor) {
        premove = null;
        premoveSelected = sq;
        premoveTargets = premoveTargetsFor(sq);
        playSound('select');
      } else {
        clearPremove();
      }
      renderBoard();
      return;
    }
    hintMove = null;
    if (selected && legalTargets.some((m) => m.to === sq)) {
      attemptMove(selected, sq);
      return;
    }
    const piece = game.get(sq);
    if (piece && piece.color === game.turn()) {
      selectSquare(sq);
      renderBoard();
      const el = pieceEls.find((p) => p.square === sq);
      if (el) {
        drag = { from: sq, piece: el, startX: e.clientX, startY: e.clientY, active: false };
        board.setPointerCapture(e.pointerId);
      }
    } else if (selected) {
      clearSelection();
      renderBoard();
    }
  });

  board.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.active && Math.hypot(dx, dy) < 8) return;
    drag.active = true;
    const rect = board.getBoundingClientRect();
    const size = rect.width / 8;
    drag.piece.el.classList.add('dragging');
    drag.piece.el.style.transform =
      `translate(${e.clientX - rect.left - size / 2}px, ${e.clientY - rect.top - size / 2}px)`;
  });

  const finish = (e: PointerEvent): void => {
    if (!drag) return;
    const wasDrag = drag.active;
    const from = drag.from;
    drag.piece.el.classList.remove('dragging');
    drag = null;
    if (wasDrag) {
      const sq = squareAt(e);
      if (sq && sq !== from && legalTargets.some((m) => m.to === sq)) {
        attemptMove(from, sq);
      } else {
        renderBoard(); // snap back
      }
    }
  };
  board.addEventListener('pointerup', finish);
  board.addEventListener('pointercancel', finish);
}

function attemptMove(from: Square, to: Square): void {
  const candidates = game.moves({ square: from, verbose: true }).filter((m) => m.to === to);
  if (candidates.length === 0) {
    playSound('illegal');
    clearSelection();
    renderBoard();
    return;
  }
  if (candidates.some((m) => m.promotion)) {
    pendingPromotion = { from, to };
    renderBoard();
    return;
  }
  doMove(from, to);
}

function doMove(from: Square, to: Square, promotion?: PieceSymbol): void {
  if (isOnline()) {
    doOnlineMove(from, to, promotion);
    return;
  }
  let move: Move;
  try {
    move = game.move({ from, to, promotion });
  } catch {
    playSound('illegal');
    clearSelection();
    renderBoard();
    return;
  }
  afterMove(move);
}

function afterMove(move: Move): void {
  lastMove = { from: move.from, to: move.to };
  clearSelection();
  if (clocks) {
    clocks[move.color] += gameTc.increment * 1000;
    clockStarted = true;
    lastTickAt = performance.now();
  }
  if (game.isCheckmate()) playSound('checkmate');
  else if (game.isDraw() || game.isStalemate()) playSound('draw');
  else if (game.isCheck()) playSound('check');
  else if (move.promotion) playSound('promotion');
  else if (move.flags.includes('k') || move.flags.includes('q') || move.san.startsWith('O-O')) playSound('castle');
  else if (move.captured) playSound('capture');
  else playSound('move');
  renderAll();
  if (!checkGameEnd()) {
    maybeBotMove(move);
    if (premove && isHumanTurn()) {
      const queued = premove;
      clearPremove();
      window.setTimeout(() => {
        if (gameOver || !isHumanTurn()) return;
        if (game.get(queued.from)?.color !== game.turn()) { renderBoard(); return; }
        const candidates = game.moves({ square: queued.from, verbose: true })
          .filter((m) => m.to === queued.to);
        if (candidates.length === 0) { renderBoard(); return; } // no longer legal
        doMove(queued.from, queued.to, candidates.some((m) => m.promotion) ? 'q' : undefined);
      }, 90);
    }
  } else {
    clearPremove();
  }
}

function maybeBotMove(last?: Move): void {
  if (gameMode !== 'bot' || gameOver || game.turn() === humanColor) return;
  renderStatus();
  if (botTimer) window.clearTimeout(botTimer);
  botTimer = window.setTimeout(() => {
    botTimer = null;
    if (gameOver || gameMode !== 'bot' || game.turn() === humanColor) return;
    const choice = chooseBotMove(game.fen(), gameLevel);
    if (!choice) return;
    const move = game.move({ from: choice.from, to: choice.to, promotion: choice.promotion });
    // occasional friendly banter after a capture or check
    if ((move.captured || game.isCheck()) && Math.random() < 0.3) {
      const replies = list(settings.lang, 'botReplies');
      pushChat('them', botDisplayName(), replies[Math.floor(Math.random() * replies.length)]);
    }
    void last;
    afterMove(move);
  }, 420 + Math.random() * 450);
}

/* ---------------- game flow ---------------- */
function startGame(): void {
  if (online) leaveOnlineTable(false);
  closeResultDialog();
  if (botTimer) { window.clearTimeout(botTimer); botTimer = null; }
  game = new Chess();
  gameMode = settings.mode;
  gameLevel = settings.level;
  gameTc = TC_PRESETS[settings.tcIndex];
  humanColor = colorOverride ?? (settings.colorChoice === 'random'
    ? (Math.random() < 0.5 ? 'w' : 'b')
    : settings.colorChoice);
  colorOverride = null;
  orientation = gameMode === 'bot' ? humanColor : 'w';
  clocks = gameTc.minutes === null
    ? null
    : { w: gameTc.minutes * 60_000, b: gameTc.minutes * 60_000 };
  clockStarted = false;
  gameOver = false;
  recorded = false;
  endHeadline = '';
  endSub = '';
  endKind = null;
  endReason = '';
  endWinner = null;
  ratingDelta = null;
  lastMove = null;
  pendingPromotion = null;
  hintMove = null;
  endResult = '*';
  clearPremove();
  clearSelection();
  renderBoard(true);
  renderAll();
  maybeBotMove();
}

async function requestNewGame(): Promise<void> {
  if (inProgress() && !(await confirmModal(L('confirmNew')))) return;
  startGame();
  showGame();
}

function closeResultDialog(): void {
  document.querySelector('#result-back')?.remove();
}

function showResultDialog(): void {
  closeResultDialog();
  const me: Color = gameMode === 'bot' ? humanColor
    : gameMode === 'online' ? (mySeatColor() ?? orientation) : orientation;
  const opp: Color = me === 'w' ? 'b' : 'w';
  const playerCard = (color: Color): string => {
    const info = playerInfo(color);
    const won = endWinner === color;
    return `<div class="result-player">
      <div class="result-avatar${won ? ' winner' : ''}">${info.avatarHtml}</div>
      <div class="result-name"><span dir="auto">${esc(info.name)}</span>${flagHtml(info.country, settings.lang)}</div>
    </div>`;
  };
  const delta = ratingDelta ? ratingDelta.after - ratingDelta.before : null;
  const ratingHtml = gameMode === 'bot' || (gameMode === 'online' && ratingDelta) ? `
    <div class="result-rating" id="result-rating">
      <span class="rr-num" id="rr-num">${fmtNum(ratingDelta?.after ?? myOverallRating())}</span>
      <span class="rr-delta ${delta === null ? '' : delta > 0 ? 'up' : delta < 0 ? 'down' : ''}" id="rr-delta" dir="ltr">${
        delta === null ? '' : `${delta > 0 ? '+' : delta < 0 ? '−' : ''}${fmtNum(Math.abs(delta))}`}</span>
      <div class="rr-label">${esc(L('eloLabel'))}</div>
    </div>` : '';
  const line = endKind === 'win' ? L('winLine') : endKind === 'loss' ? L('lossLine') : L('drawLine');
  const back = document.createElement('div');
  back.className = 'result-back';
  back.id = 'result-back';
  back.innerHTML = `
    <div class="result-top">
      <button class="result-icon-btn" id="result-share" aria-label="${esc(L('shareCard'))}">${ICONS.share}</button>
      <button class="result-icon-btn" id="result-close" aria-label="${esc(L('close'))}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19"/></svg>
      </button>
    </div>
    <div class="result-card" role="alertdialog" aria-modal="true" aria-label="${esc(L('gameOver'))}">
      <h2 class="result-headline">${esc(endHeadline)}</h2>
      <p class="result-reason" id="result-sub">${esc(endReason || endSub)}</p>
      <div class="result-vs">
        ${playerCard(me)}
        <div class="result-vs-word" aria-hidden="true">${esc(L('vs'))}</div>
        ${playerCard(opp)}
      </div>
      <div class="result-actions">
        <button class="btn result-btn" id="result-rematch">${esc(online?.rematchTheirs && !online?.rematchMine ? L('onlineRematchAccept') : L('rematch'))}</button>
        <button class="btn result-btn" id="result-new">${esc(L('newGame'))}</button>
      </div>
      ${ratingHtml}
      <p class="result-line">${esc(line)}</p>
    </div>`;
  document.body.appendChild(back);
  hydrateFlags(back);
  back.querySelector('#result-rematch')?.addEventListener('click', () => {
    if (isOnline() && online) {
      // Server rematch: colours swap there; we wait for the opponent.
      if (!mySeatColor()) { closeResultDialog(); return; }
      online.rematchMine = true;
      online.conn?.send('rematch', {});
      const btn = back.querySelector<HTMLButtonElement>('#result-rematch');
      if (btn) { btn.disabled = true; btn.textContent = L('onlineRematchWaiting'); }
      renderOnlineBanner();
      return;
    }
    // rematch swaps colours, like sitting across the majlis
    if (gameMode === 'bot') colorOverride = humanColor === 'w' ? 'b' : 'w';
    closeResultDialog();
    startGame();
  });
  back.querySelector('#result-new')?.addEventListener('click', () => {
    closeResultDialog();
    startGame();
  });
  back.querySelector('#result-close')?.addEventListener('click', closeResultDialog);
  back.querySelector('#result-share')?.addEventListener('click', () => void shareGameCard());
  back.addEventListener('click', (e) => { if (e.target === back) closeResultDialog(); });
}

function finishGame(
  headline: string, sub: string, humanResult: GameResult | null, resultTag = '*',
  winner: Color | null = null, reason = '',
): void {
  if (gameOver) return;
  gameOver = true;
  endResult = resultTag;
  endWinner = winner;
  endKind = humanResult ?? (winner === null ? 'draw' : null);
  endReason = reason;
  ratingDelta = null;
  clearPremove();
  hintMove = null;
  endHeadline = headline;
  endSub = sub;
  if (botTimer) { window.clearTimeout(botTimer); botTimer = null; }
  if (endKind === 'win') playSound('victory');
  else if (endKind === 'loss') playSound('defeat');
  else if (endKind === 'draw') playSound('draw');
  else playSound('end');
  clearSelection();
  renderAll();
  showResultDialog();
  if (gameMode === 'bot' && humanResult && !recorded) {
    recorded = true;
    void store.recordGame({
      opponent: botDisplayName(),
      opponentRating: BOT_RATINGS[gameLevel],
      result: humanResult,
      timeControl: tcShort(gameTc),
      category: categoryFor(gameTc.minutes),
      moves: Math.ceil(game.history().length / 2),
    }).then(async (entry) => {
      profile = await store.getProfile();
      ratingDelta = { before: entry.ratingBefore, after: entry.ratingAfter };
      endSub = `${sub} · ${L('ratingChange')} ${entry.ratingBefore} → ${entry.ratingAfter}`;
      renderStatus();
      const numEl = document.querySelector<HTMLElement>('#rr-num');
      const deltaEl = document.querySelector<HTMLElement>('#rr-delta');
      if (numEl) numEl.textContent = fmtNum(entry.ratingAfter);
      if (deltaEl) {
        const d = entry.ratingAfter - entry.ratingBefore;
        deltaEl.textContent = `${d > 0 ? '+' : d < 0 ? '−' : ''}${fmtNum(Math.abs(d))}`;
        deltaEl.classList.toggle('up', d > 0);
        deltaEl.classList.toggle('down', d < 0);
      }
      if (activeTab === 'settings' || activeTab === 'home') renderTab();
    });
  }
}

function checkGameEnd(): boolean {
  if (isOnline()) return gameOver; // the server adjudicates online endings
  if (gameOver) return true;
  const humanWon = (winner: Color): GameResult | null =>
    gameMode === 'bot' ? (winner === humanColor ? 'win' : 'loss') : null;
  if (game.isCheckmate()) {
    const winner: Color = game.turn() === 'w' ? 'b' : 'w';
    const headline = gameMode === 'bot'
      ? (winner === humanColor ? L('youWonBig') : L('youLostBig'))
      : (winner === 'w' ? L('whiteWins') : L('blackWins'));
    finishGame(headline, L('checkmate'), humanWon(winner), winner === 'w' ? '1-0' : '0-1', winner, L('byCheckmate'));
    return true;
  }
  if (game.isStalemate()) { finishGame(L('draw'), L('stalemate'), 'draw', '1/2-1/2', null, L('stalemate')); return true; }
  if (game.isDraw()) { finishGame(L('draw'), L('drawAgreed'), 'draw', '1/2-1/2', null, L('drawAgreed')); return true; }
  return false;
}

async function requestResign(): Promise<void> {
  if (isOnline()) {
    if (!mySeatColor() || gameOver || !onlinePlaying()) return;
    if (!(await confirmModal(L('confirmResign')))) return;
    online?.conn?.send('resign', {});
    return;
  }
  if (gameOver || game.history().length === 0) return;
  if (!(await confirmModal(L('confirmResign')))) return;
  const loser: Color = gameMode === 'bot' ? humanColor : game.turn();
  const winner: Color = loser === 'w' ? 'b' : 'w';
  const headline = gameMode === 'bot'
    ? L('youLostBig')
    : (winner === 'w' ? L('whiteWins') : L('blackWins'));
  const loserName = loser === 'w' ? L('playerWhite') : L('playerBlack');
  finishGame(headline, `${loserName} ${L('resigned')}`,
    gameMode === 'bot' ? 'loss' : null, winner === 'w' ? '1-0' : '0-1', winner,
    gameMode === 'bot' ? L('youResigned') : `${loserName} ${L('resigned')}`);
}

function requestDraw(): void {
  if (isOnline()) {
    if (!mySeatColor() || gameOver || !onlinePlaying()) return;
    const mine = colorToSeat(mySeatColor() as Color);
    if (online && online.drawOfferBy && online.drawOfferBy !== mine) {
      online.conn?.send('draw_accept', {});
    } else if (online && !online.drawOfferMine) {
      online.drawOfferMine = true;
      online.conn?.send('draw_offer', {});
      toast(L('onlineDrawSent'));
      renderOnlineBanner();
    }
    return;
  }
  if (gameOver || game.history().length === 0) return;
  if (gameMode === 'local') {
    finishGame(L('draw'), L('drawAgreed'), null, '1/2-1/2', null, L('drawAgreed'));
    return;
  }
  const botColor: Color = humanColor === 'w' ? 'b' : 'w';
  // Bot accepts when it is not clearly better (<= ~0.8 pawns ahead).
  if (botAdvantage(game.fen(), botColor) <= 80) {
    finishGame(L('draw'), L('drawAgreed'), 'draw', '1/2-1/2', null, L('drawAgreed'));
  } else {
    toast(L('drawDeclined'));
  }
}

/* takeback (تراجع): undo a mistaken move, by consent online */
let takebackPending = false;
async function requestTakeback(): Promise<void> {
  if (gameOver || game.history().length === 0) { toast(L('takebackNone')); return; }
  if (isOnline()) {
    if (!mySeatColor() || !onlinePlaying() || takebackPending) return;
    takebackPending = true;
    online?.conn?.send('takeback_offer', {});
    toast(L('takebackSent'));
    return;
  }
  if (gameMode === 'local') {
    if (!(await confirmModal(L('confirmTakeback')))) return;
    game.undo();
  } else {
    // vs computer: undo the full round (bot reply + your move) so it is
    // your turn again at the position before the mistake.
    if (botTimer) { window.clearTimeout(botTimer); botTimer = null; }
    if (game.turn() === humanColor) { game.undo(); game.undo(); }
    else game.undo();
    if (game.history().length === 0) clockStarted = false;
  }
  const hist = game.history({ verbose: true });
  const last = hist[hist.length - 1];
  lastMove = last ? { from: last.from, to: last.to } : null;
  hintMove = null;
  clearPremove();
  clearSelection();
  playSound('move');
  renderBoard(true);
  renderAll();
  toast(L('takebackDone'));
}

/* clocks */
window.setInterval(() => {
  if (isOnline()) {
    if (clocks && !gameOver) {
      clocks = onlineClocksNow();
      renderClocks();
    }
    return;
  }
  if (!clocks || gameOver || !clockStarted) return;
  const now = performance.now();
  const elapsed = now - lastTickAt;
  lastTickAt = now;
  const turn = game.turn();
  clocks[turn] -= elapsed;
  if (clocks[turn] <= 0) {
    clocks[turn] = 0;
    const winner: Color = turn === 'w' ? 'b' : 'w';
    const headline = gameMode === 'bot'
      ? (winner === humanColor ? L('youWonBig') : L('youLostBig'))
      : (winner === 'w' ? L('whiteWins') : L('blackWins'));
    finishGame(headline, L('flagFall'),
      gameMode === 'bot' ? (winner === humanColor ? 'win' : 'loss') : null,
      winner === 'w' ? '1-0' : '0-1', winner, L('byTime'));
    return;
  }
  renderClocks();
}, 100);

function formatClock(ms: number): string {
  const totalSec = Math.max(0, ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = Math.floor(totalSec % 60);
  if (totalSec < 20) return `${m}:${String(s).padStart(2, '0')}.${Math.floor((totalSec % 1) * 10)}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/* ---------------- bars / status / moves ---------------- */
function capturedBy(color: Color): { pieces: PieceSymbol[]; enemy: Color; material: number } {
  const initial: Record<PieceSymbol, number> = { p: 8, n: 2, b: 2, r: 2, q: 1, k: 1 };
  const present: Record<Color, Record<PieceSymbol, number>> = {
    w: { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 },
    b: { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 },
  };
  for (const row of game.board()) for (const s of row) if (s) present[s.color][s.type] += 1;
  const enemy: Color = color === 'w' ? 'b' : 'w';
  const order: PieceSymbol[] = ['q', 'r', 'b', 'n', 'p'];
  const pieces: PieceSymbol[] = [];
  let material = 0;
  for (const p of order) {
    const missing = Math.max(0, initial[p] - present[enemy][p]);
    // promotions can make "missing" negative for pieces; pawns cover it roughly
    for (let i = 0; i < missing; i++) pieces.push(p);
    material += missing * PIECE_VALUES[p];
    const mineMissing = Math.max(0, initial[p] - present[color][p]);
    material -= mineMissing * PIECE_VALUES[p];
  }
  return { pieces, enemy, material };
}

interface PlayerBarInfo {
  name: string; avatarHtml: string; rating: number | null; country: string;
  connected: boolean | null; speaking: boolean;
}
function playerInfo(color: Color): PlayerBarInfo {
  if (gameMode === 'online' && online) {
    const seat = online.table?.seats[colorToSeat(color)] ?? null;
    const mine = mySeatColor() === color;
    const speaking = mine ? online.speakingSelf
      : mySeatColor() !== null && online.speakingRemote;
    if (!seat) {
      return {
        name: L('waiting'), avatarHtml: defaultAvatarHtml(),
        rating: null, country: '', connected: null, speaking: false,
      };
    }
    return {
      name: seat.name,
      avatarHtml: mine ? myAvatarHtml() : defaultAvatarHtml(seat.avatarUrl),
      rating: typeof seat.rating === 'number' ? seat.rating : null,
      country: seat.country ?? '',
      connected: seat.connected !== false,
      speaking,
    };
  }
  if (gameMode === 'local') {
    return {
      name: color === 'w' ? L('playerWhite') : L('playerBlack'),
      avatarHtml: defaultAvatarHtml(),
      rating: null,
      country: '',
      connected: null, speaking: false,
    };
  }
  if (color === humanColor) {
    return {
      name: displayName(),
      avatarHtml: myAvatarHtml(),
      rating: myOverallRating(),
      country: myCountry(),
      connected: null, speaking: false,
    };
  }
  return {
    name: L('botName'), avatarHtml: defaultAvatarHtml(),
    rating: BOT_RATINGS[gameLevel], country: '', connected: null, speaking: false,
  };
}

function renderBars(): void {
  const top: Color = orientation === 'w' ? 'b' : 'w';
  const bottom: Color = orientation;
  for (const [id, color] of [['#bar-top', top], ['#bar-bottom', bottom]] as const) {
    const info = playerInfo(color);
    const cap = capturedBy(color);
    const mat = cap.material > 0 ? `<span class="mat" dir="ltr">+${fmtNum(cap.material)}</span>` : '';
    const capturedHtml = cap.pieces.map((pc) => svgPiece(cap.enemy, pc)).join('');
    $(id).dataset.color = color;
    const presence = info.connected === null ? ''
      : `<span class="presence ${info.connected ? 'on' : 'off'}" title="${esc(info.connected ? L('on') : L('onlineOpponentDisconnected'))}" aria-hidden="true"></span>`;
    const oppMuteBtn = gameMode === 'online' && online?.voice && mySeatColor() !== null && mySeatColor() !== color
      ? `<button type="button" class="opp-voice-mute${online.opponentAudioMuted ? ' muted' : ''}" id="btn-mute-opp-audio" aria-pressed="${online.opponentAudioMuted}" aria-label="${esc(online.opponentAudioMuted ? L('voiceUnmuteOpponent') : L('voiceMuteOpponent'))}" title="${esc(online.opponentAudioMuted ? L('voiceUnmuteOpponent') : L('voiceMuteOpponent'))}">${online.opponentAudioMuted ? ICONS.micOff : ICONS.sound}</button>`
      : '';
    $(id).innerHTML = `
      <span class="avatar${info.speaking ? ' speaking' : ''}" aria-hidden="true">${info.avatarHtml}</span>
      <span class="who">
        <span class="name-line">
          ${presence}<span class="name" dir="auto" title="${esc(info.name)}">${esc(info.name)}</span>${flagHtml(info.country, settings.lang)}${oppMuteBtn}
        </span>
        <span class="captured" role="img" aria-label="${esc(L('capturedLabel'))}: ${cap.pieces.length}">${capturedHtml}${mat}${info.rating !== null ? `<span class="rating-tag">${esc(L('eloLabel'))} ${fmtNum(info.rating)}</span>` : ''}</span>
      </span>
      <span class="clock ${clocks ? '' : 'none'}" data-clock="${color}">${clocks ? formatClock(clocks[color]) : '∞'}</span>`;
  }
  hydrateFlags();
  document.querySelector('#btn-mute-opp-audio')?.addEventListener('click', () => {
    if (!online?.voice) return;
    online.opponentAudioMuted = online.voice.toggleOpponentAudioMuted();
    toast(online.opponentAudioMuted ? L('voiceOpponentMutedLocal') : L('voiceUnmuteOpponent'));
    renderBars();
  });
  renderClocks();
}

function renderClocks(): void {
  if (!clocks) return;
  document.querySelectorAll<HTMLElement>('[data-clock]').forEach((el) => {
    const color = el.dataset.clock as Color;
    const ms = clocks ? clocks[color] : 0;
    el.textContent = formatClock(ms);
    el.classList.toggle('running', !gameOver && (isOnline() ? onlinePlaying() : clockStarted) && game.turn() === color);
    el.classList.toggle('low', ms < 30_000);
  });
}

function renderStatus(): void {
  const statusEl = document.querySelector<HTMLElement>('#strip-status');
  const openingEl = document.querySelector<HTMLElement>('#strip-opening');
  const movesEl = document.querySelector<HTMLElement>('#move-strip');
  if (!statusEl || !openingEl || !movesEl) return;
  if (gameOver) {
    statusEl.textContent = endHeadline;
    openingEl.textContent = endSub;
  } else {
    let main: string;
    if (gameMode === 'online') {
      const mine = mySeatColor();
      if (!mine) main = L('onlineSpectating');
      else if (!onlinePlaying()) main = online?.table?.seats.white && online?.table?.seats.black
        ? L('onlineWaitingStart') : L('waiting');
      else main = game.turn() === mine ? L('yourTurn') : L('onlineOpponentTurn');
    } else if (gameMode === 'bot') {
      main = game.turn() === humanColor ? L('yourTurn') : L('botThinking');
    } else {
      main = game.turn() === 'w' ? L('whiteToMove') : L('blackToMove');
    }
    if (game.isCheck()) main += ` — ${L('check')}`;
    statusEl.textContent = main;
    const op = openingFor(game.history());
    openingEl.textContent = op
      ? `${settings.lang === 'ar' ? op.nameAr : op.nameEn} · ${op.eco}`
      : `${tcLabel(gameTc)}`;
  }
  const hist = game.history();
  const glyphFor = (san: string, color: Color): string => {
    const letter = san.startsWith('O') ? 'k' : san[0].toLowerCase();
    const type = (['k', 'q', 'r', 'b', 'n'].includes(letter) ? letter : 'p') as PieceSymbol;
    return svgPiece(color, type);
  };
  movesEl.innerHTML = hist.map((san, i) => {
    const color: Color = i % 2 === 0 ? 'w' : 'b';
    const num = i % 2 === 0 ? `<span class="ms-num">${i / 2 + 1}.</span>` : '';
    const cur = i === hist.length - 1 ? ' cur' : '';
    return `<span class="ms-move${cur}">${num}<span class="ms-piece" aria-hidden="true">${glyphFor(san, color)}</span>${esc(san)}</span>`;
  }).join('');
  movesEl.scrollLeft = movesEl.scrollWidth;
  const drawBtn = document.querySelector<HTMLButtonElement>('#btn-draw');
  const resignBtn = document.querySelector<HTMLButtonElement>('#btn-resign');
  const started = isOnline()
    ? !!mySeatColor() && onlinePlaying() && !gameOver
    : hist.length > 0 && !gameOver;
  if (drawBtn) drawBtn.disabled = !started;
  if (resignBtn) resignBtn.disabled = !started;
  const full = document.querySelector<HTMLElement>('#strip-moves-full');
  if (full && stripExpanded) renderMovesInto(full);
}

function renderMovesInto(container: HTMLElement): void {
  const hist = game.history();
  if (hist.length === 0) {
    container.innerHTML = `<div class="empty">${esc(L('noMovesYet'))}</div>`;
    return;
  }
  let rows = '';
  for (let i = 0; i < hist.length; i += 2) {
    const curW = i === hist.length - 1 ? ' class="cur"' : '';
    const curB = i + 1 === hist.length - 1 ? ' class="cur"' : '';
    rows += `<tr><td class="num">${i / 2 + 1}.</td><td${curW}>${esc(hist[i])}</td><td${curB}>${esc(hist[i + 1] ?? '')}</td></tr>`;
  }
  container.innerHTML = `<table>${rows}</table>`;
  container.scrollTop = container.scrollHeight;
}

function renderEval(): void {
  const bar = document.querySelector<HTMLElement>('#eval-bar');
  const fill = document.querySelector<HTMLElement>('#eval-white');
  const num = document.querySelector<HTMLElement>('#eval-num');
  if (!bar || !fill || !num) return;
  bar.hidden = !settings.evalBar || isOnline();
  if (!settings.evalBar || isOnline()) return;
  let cp = evaluateFen(game.fen());
  if (game.isCheckmate()) cp = game.turn() === 'w' ? -100_000 : 100_000;
  else if (game.isDraw() || game.isStalemate()) cp = 0;
  const winPct = 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
  fill.style.height = `${winPct.toFixed(1)}%`;
  fill.style.top = orientation === 'w' ? 'auto' : '0';
  fill.style.bottom = orientation === 'w' ? '0' : 'auto';
  num.textContent = Math.abs(cp) >= 100_000 ? '#' : `${cp >= 0 ? '+' : ''}${(cp / 100).toFixed(1)}`;
  bar.setAttribute('aria-valuenow', String(Math.round(winPct)));
  bar.title = `${L('evalLabel')}: ${num.textContent} — ${L('evalNote')}`;
}

function renderAll(): void {
  renderOnlineBanner();
  renderVoiceButton();
  renderBoard();
  renderBars();
  renderStatus();
  renderEval();
  const movesEl = document.querySelector<HTMLElement>('#moves-list');
  if (movesEl) renderMovesInto(movesEl);
}

/* ---------------- hint / zen ---------------- */
function showHint(): void {
  if (!settings.hint) { toast(L('hintNone')); return; }
  if (isOnline()) { toast(L('hintNone')); return; }
  if (gameOver || !isHumanTurn()) { toast(L('hintNone')); return; }
  const best = bestMove(game.fen());
  if (!best) { toast(L('hintNone')); return; }
  hintMove = { from: best.from, to: best.to };
  const san = new Chess(game.fen()).move({
    from: best.from, to: best.to, promotion: best.promotion,
  }).san;
  playSound('select');
  toast(`${L('hintIs')}: ${san} — ${L('evalNote')}`);
  renderBoard();
}

function setZen(on: boolean): void {
  zenMode = on;
  document.body.classList.toggle('zen', on);
  const exit = document.querySelector<HTMLButtonElement>('#btn-zen-exit');
  if (exit) exit.hidden = !on;
  const zenBtn = document.querySelector<HTMLButtonElement>('#btn-zen');
  if (zenBtn) zenBtn.setAttribute('aria-pressed', String(on));
  if (on) window.scrollTo({ top: 0 });
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (menuOpen) {
    menuOpen = false;
    const menu = document.querySelector<HTMLElement>('#more-menu');
    if (menu) menu.hidden = true;
    document.querySelector('#btn-more')?.setAttribute('aria-expanded', 'false');
    return;
  }
  if (activeTab === 'chat') { showGame(); return; }
  if (zenMode) { setZen(false); return; }
  if (premove || premoveSelected) {
    clearPremove(true);
    renderBoard();
  } else if (hintMove) {
    hintMove = null;
    renderBoard();
  }
});

/* ---------------- PGN + share card ---------------- */
function pgnText(): string {
  if (isOnline() && online?.serverPgn) return online.serverPgn;
  const white = isOnline() ? (online?.table?.seats.white?.name ?? L('playerWhite'))
    : gameMode === 'local' ? L('playerWhite')
    : humanColor === 'w' ? displayName() : botDisplayName();
  const black = isOnline() ? (online?.table?.seats.black?.name ?? L('playerBlack'))
    : gameMode === 'local' ? L('playerBlack')
    : humanColor === 'b' ? displayName() : botDisplayName();
  const op = openingFor(game.history());
  const headers = [
    `[Event "${BRAND.nameEn}"]`,
    `[Date "${new Date().toISOString().slice(0, 10)}"]`,
    `[White "${white.replace(/"/g, '')}"]`,
    `[Black "${black.replace(/"/g, '')}"]`,
    `[Result "${endResult}"]`,
    ...(op ? [`[ECO "${op.eco}"]`, `[Opening "${op.nameEn}"]`] : []),
  ].join('\n');
  // chess.js pgn() carries its own default headers + result token — strip both
  const body = game.pgn()
    .replace(/^\[.*\]\s*$/gm, '')
    .replace(/(?:\s|^)(?:1-0|0-1|1\/2-1\/2|\*)\s*$/, '')
    .trim();
  return `${headers}\n\n${body}${body ? ' ' : ''}${endResult}\n`;
}

async function copyPgn(): Promise<void> {
  try {
    await navigator.clipboard.writeText(pgnText());
    toast(L('pgnCopied'));
  } catch {
    toast(L('shareFailed'));
  }
}

function svgImage(svg: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
}

/** Canvas game card (PNG): final board with our SVG pieces + result/opening. */
async function shareGameCard(): Promise<void> {
  const W = 1200;
  const H = 630;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) { await copyPgn(); return; }
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, BRAND.themeColor);
  grad.addColorStop(1, BRAND.themeColor);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#c9a24b';
  ctx.lineWidth = 6;
  ctx.strokeRect(18, 18, W - 36, H - 36);

  // board (orientation as on screen)
  const bs = 510;
  const bx = settings.lang === 'ar' ? W - bs - 60 : 60;
  const by = 60;
  const sq = bs / 8;
  const lightSq = settings.style === 'desert' ? '#e8d5ae' : settings.style === 'majlis' ? '#efe3c2' : '#f0dcba';
  const darkSq = settings.style === 'desert' ? '#5b4a8a' : settings.style === 'majlis' ? '#1d6a4f' : '#a9714a';
  const images = new Map<string, HTMLImageElement>();
  await Promise.all((['w', 'b'] as Color[]).flatMap((c) =>
    (['k', 'q', 'r', 'b', 'n', 'p'] as PieceSymbol[]).map(async (t) => {
      images.set(`${c}${t}`, await svgImage(svgPiece(c, t)));
    })));
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const square = xySquare(col, row);
      const file = square.charCodeAt(0) - 97;
      const rank = square.charCodeAt(1) - 49;
      ctx.fillStyle = (file + rank) % 2 === 1 ? lightSq : darkSq;
      ctx.fillRect(bx + col * sq, by + row * sq, sq, sq);
      const piece = game.get(square);
      if (piece) {
        const img = images.get(`${piece.color}${piece.type}`);
        if (img) ctx.drawImage(img, bx + col * sq + 3, by + row * sq + 3, sq - 6, sq - 6);
      }
    }
  }
  ctx.strokeStyle = '#c9a24b';
  ctx.lineWidth = 4;
  ctx.strokeRect(bx, by, bs, bs);

  // text block on the opposite side
  const tx = settings.lang === 'ar' ? W - bs - 110 : bs + 110;
  ctx.fillStyle = '#ece9e2';
  ctx.textAlign = settings.lang === 'ar' ? 'right' : 'left';
  ctx.direction = settings.lang === 'ar' ? 'rtl' : 'ltr';
  ctx.font = '800 54px system-ui, sans-serif';
  ctx.fillText(L('appName'), tx, 140, 500);
  ctx.font = '700 34px system-ui, sans-serif';
  ctx.fillStyle = '#e3c878';
  const headline = gameOver ? endHeadline : `${tcLabel(gameTc)} · ${gameMode === 'bot' ? botDisplayName() : gameMode === 'online' ? L('tables') : L('modeLocal')}`;
  ctx.fillText(headline, tx, 205, 500);
  ctx.fillStyle = '#ece9e2';
  ctx.font = '600 30px system-ui, sans-serif';
  const op = openingFor(game.history());
  let y = 265;
  if (op) {
    ctx.fillText(`${L('opening')}: ${settings.lang === 'ar' ? op.nameAr : op.nameEn} · ${op.eco}`, tx, y, 500);
    y += 52;
  }
  ctx.fillText(`${Math.ceil(game.history().length / 2)} ${L('movesCount')} · ${endResult}`, tx, y, 500);
  y += 52;
  ctx.font = '500 25px system-ui, sans-serif';
  ctx.fillStyle = '#b3aea4';
  const firstMoves = game.history().slice(0, 12).join(' ');
  if (firstMoves) ctx.fillText(firstMoves, tx, y, 500);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) { await copyPgn(); return; }
  const file = new File([blob], 'keshat-game.png', { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: L('appName') });
      return;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'keshat-game.png';
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast(L('cardDownloaded'));
}

/* ---------------- invite & QR modal ---------------- */
let authConfigPromise: Promise<AuthConfig> | null = null;
let googleScriptPromise: Promise<boolean> | null = null;
let quickmatchTimer: number | null = null;

function clearQuickmatchTimer(): void {
  if (quickmatchTimer !== null) {
    window.clearTimeout(quickmatchTimer);
    quickmatchTimer = null;
  }
}

function getAuthConfig(): Promise<AuthConfig> {
  if (!authConfigPromise) authConfigPromise = fetchAuthConfig();
  return authConfigPromise;
}

function loadGoogleIdentityScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if ((window as unknown as { google?: { accounts?: { id?: unknown } } }).google?.accounts?.id) {
    return Promise.resolve(true);
  }
  if (!googleScriptPromise) {
    googleScriptPromise = new Promise<boolean>((resolve) => {
      const existing = document.querySelector<HTMLScriptElement>('script[data-keshat-gis="1"]');
      if (existing) {
        existing.addEventListener('load', () => resolve(true), { once: true });
        existing.addEventListener('error', () => resolve(false), { once: true });
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.dataset.keshatGis = '1';
      script.addEventListener('load', () => resolve(true), { once: true });
      script.addEventListener('error', () => resolve(false), { once: true });
      document.head.appendChild(script);
    });
  }
  return googleScriptPromise;
}

function handleGoogleCredential(
  credential: string,
  onDone?: () => void,
  experience?: ExperienceLevel | null,
): void {
  void signInWithGoogle(credential, experience ?? currentExperience())
    .then(async (res) => {
      const exp = experience ?? currentExperience();
      if (exp) await saveChosenExperience(exp);
      if (profile && res.user.name && res.user.name !== profile.name) {
        void store.updateName(res.user.name).then((u) => { profile = u; renderBars(); });
      }
      if (res.existingAccountConflict) {
        const prev = res.previousGuestRating !== null ? ` (${fmtNum(res.previousGuestRating)})` : '';
        toast(`${L('googleConflictNote')}${prev}`);
      } else if (res.claimed) {
        toast(L('guestClaimedSuccess'));
      } else {
        toast(L('saved'));
      }
      renderBars();
      renderTab();
      onDone?.();
    })
    .catch(() => {
      toast(L('googleSignInFailed'));
    });
}

async function mountGoogleButton(
  container: HTMLElement,
  noteEl: HTMLElement | null,
  onSignedIn?: () => void,
  getExperience?: () => ExperienceLevel | null,
): Promise<void> {
  const cfg = await getAuthConfig();
  if (!container.isConnected) return;
  if (!cfg.googleConfigured || !cfg.googleClientId) {
    container.innerHTML = '';
    if (noteEl) {
      noteEl.hidden = false;
      noteEl.textContent = L('googleNotConfigured');
    }
    return;
  }
  const ok = await loadGoogleIdentityScript();
  if (!container.isConnected) return;
  const gis = (window as unknown as {
    google?: {
      accounts?: {
        id?: {
          initialize: (opts: {
            client_id: string;
            callback: (resp: { credential?: string }) => void;
            cancel_on_tap_outside?: boolean;
          }) => void;
          renderButton: (el: HTMLElement, opts: Record<string, unknown>) => void;
        };
      };
    };
  }).google?.accounts?.id;
  if (!ok || !gis) {
    if (noteEl) {
      noteEl.hidden = false;
      noteEl.textContent = L('googleSignInFailed');
    }
    return;
  }
  gis.initialize({
    client_id: cfg.googleClientId,
    callback: (resp) => {
      if (resp?.credential) handleGoogleCredential(resp.credential, onSignedIn, getExperience?.());
      else toast(L('googleCancelled'));
    },
    cancel_on_tap_outside: true,
  });
  container.innerHTML = '';
  gis.renderButton(container, {
    theme: settings.theme === 'dark' ? 'filled_black' : 'outline',
    size: 'large',
    shape: 'pill',
    text: 'continue_with',
    locale: settings.lang === 'ar' ? 'ar' : 'en',
    width: 300,
  });
}

async function triggerProfileGoogleSignIn(): Promise<void> {
  const cfg = await getAuthConfig();
  if (!cfg.googleConfigured || !cfg.googleClientId) {
    toast(L('googleNotConfigured'));
    return;
  }
  const back = document.createElement('div');
  back.className = 'onboard-back';
  back.innerHTML = `
    <div class="onboard-card" role="dialog" aria-modal="true" aria-label="${esc(L('continueGoogle'))}">
      <div class="onboard-head">
        <h2>${esc(L('continueGoogle'))}</h2>
        <p>${esc(L('profileHonest'))}</p>
      </div>
      <div class="onboard-google-slot" id="gis-profile-slot"></div>
      <div class="onboard-google-note" id="gis-profile-note" hidden></div>
      <div class="onboard-close-row">
        <button class="btn small" id="gis-profile-close">${esc(L('close'))}</button>
      </div>
    </div>`;
  document.body.appendChild(back);
  const close = () => back.remove();
  back.querySelector('#gis-profile-close')?.addEventListener('click', close);
  back.addEventListener('click', (e) => { if (e.target === back) close(); });
  const slot = back.querySelector<HTMLElement>('#gis-profile-slot');
  const note = back.querySelector<HTMLElement>('#gis-profile-note');
  if (slot) void mountGoogleButton(slot, note, close);
}

function inviteQrHtml(code: string): string {
  const svg = qrCodeSvg(inviteUrl(code), { size: 152, label: L('scanQr') });
  if (!svg) return '';
  return `<div class="invite-qr-wrap">
    <div class="invite-qr">${svg}</div>
    <span class="invite-qr-label">${esc(L('scanQr'))}</span>
  </div>`;
}

function openInviteModal(code: string): void {
  document.querySelector('.invite-modal-back')?.remove();
  const url = inviteUrl(code);
  const back = document.createElement('div');
  back.className = 'onboard-back invite-modal-back';
  back.innerHTML = `
    <div class="onboard-card invite-modal-card" role="dialog" aria-modal="true" aria-label="${esc(L('inviteModalTitle'))}">
      <div class="onboard-head">
        <h2>${esc(L('inviteModalTitle'))}</h2>
        <p>${esc(L('createTableNote'))}</p>
      </div>
      <div class="invite-code-big">${esc(code)}</div>
      ${inviteQrHtml(code)}
      <div class="invite-link" dir="ltr">${esc(url)}</div>
      <div class="invite-actions">
        <button class="btn small primary" data-inv="copy-link">${esc(L('onlineCopyLink'))}</button>
        <button class="btn small" data-inv="copy-code">${esc(L('copyCode'))}</button>
        <a class="btn small" href="${esc(whatsappShareUrl(code))}" target="_blank" rel="noopener">${esc(L('onlineWhatsApp'))}</a>
        <button class="btn small" data-inv="share">${esc(L('onlineShare'))}</button>
      </div>
      <div class="onboard-close-row">
        <button class="btn small" data-inv="close">${esc(L('close'))}</button>
      </div>
    </div>`;
  document.body.appendChild(back);
  const close = () => back.remove();
  back.addEventListener('click', (e) => { if (e.target === back) close(); });
  back.querySelectorAll<HTMLElement>('[data-inv]').forEach((el) => {
    el.addEventListener('click', () => {
      const act = el.dataset.inv;
      if (act === 'close') close();
      else if (act === 'copy-link') {
        void navigator.clipboard?.writeText(inviteShareText(code))
          .then(() => toast(L('onlineLinkCopied')))
          .catch(() => toast(L('shareFailed')));
      } else if (act === 'copy-code') {
        void navigator.clipboard?.writeText(code)
          .then(() => toast(L('codeCopied')))
          .catch(() => toast(L('shareFailed')));
      } else if (act === 'share') {
        void shareInviteCode(code);
      }
    });
  });
}

async function shareInviteCode(code: string): Promise<void> {
  const url = inviteUrl(code);
  const text = inviteShareText(code);
  if (navigator.share) {
    try {
      await navigator.share({ title: L('appName'), text, url });
      return;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    toast(L('onlineLinkCopied'));
  } catch {
    toast(L('shareFailed'));
  }
}

async function startFriendInvite(): Promise<void> {
  if (isOnline() && online) {
    openInviteModal(online.code);
    return;
  }
  if (tablesUi.busy) return;
  tablesUi.busy = true;
  toast(L('inviteCreating'));
  renderTab();
  try {
    await ensureOnlineGuest();
    const chosen = TC_PRESETS[settings.tcIndex] ?? TC_PRESETS[4]; // default 5+3
    const preset = chosen;
    const { code, table } = await createTable({
      initialMs: preset.minutes === null ? null : preset.minutes * 60_000,
      incrementMs: preset.increment * 1000,
      rated: false, // private friend games default to relaxed casual
      visibility: 'private',
      seat: 'random',
    });
    await joinOnlineTable(code, table.seat ?? 'auto');
  } catch (err) {
    toast(err instanceof OnlineError && err.offline ? L('inviteOfflineNote') : L('onlineErrorGeneric'));
  } finally {
    tablesUi.busy = false;
    if (activeTab === 'tables' || activeTab === 'play' || activeTab === 'home') renderTab();
  }
}

async function invite(): Promise<void> {
  if (isOnline() && online) {
    openInviteModal(online.code);
    return;
  }
  await startFriendInvite();
}

function showOnboardingModal(): void {
  if (document.querySelector('.onboard-back')) return;
  let chosenExp: ExperienceLevel = currentExperience() ?? 'beginner';
  const back = document.createElement('div');
  back.className = 'onboard-back';
  back.innerHTML = `
    <div class="onboard-card" role="dialog" aria-modal="true" aria-labelledby="ob-title">
      <div class="onboard-head">
        <div class="onboard-mark" aria-hidden="true"><img src="/icons/logo-identity.png" alt="" width="30" height="48" /></div>
        <h2 id="ob-title">${esc(L('welcomeTitle'))}</h2>
        <p>${esc(L('welcomeSub'))}</p>
      </div>
      <div id="ob-exp">${expOptionsHtml(chosenExp)}</div>
      <div class="onboard-google-slot" id="ob-google-slot"></div>
      <div class="onboard-google-note" id="ob-google-note" hidden></div>
      <div class="onboard-divider"><span>${esc(settings.lang === 'ar' ? 'أو' : 'or')}</span></div>
      <form class="onboard-guest" id="ob-guest-form">
        <label for="ob-guest-name">${esc(L('playAsGuest'))}</label>
        <input id="ob-guest-name" type="text" maxlength="40" dir="auto" autocomplete="nickname"
               placeholder="${esc(L('guestNamePlaceholder'))}" value="${esc(profile?.name ?? '')}">
        <button type="submit" class="btn primary play-now">${esc(L('enterMajlis'))}</button>
      </form>
      <p class="onboard-note">${esc(L('guestInstantNote'))}</p>
    </div>`;
  document.body.appendChild(back);

  wireExpOptions(back, (exp) => { chosenExp = exp; });
  const slot = back.querySelector<HTMLElement>('#ob-google-slot');
  const note = back.querySelector<HTMLElement>('#ob-google-note');
  if (slot) void mountGoogleButton(slot, note, () => back.remove(), () => chosenExp);

  const form = back.querySelector<HTMLFormElement>('#ob-guest-form');
  const input = back.querySelector<HTMLInputElement>('#ob-guest-name');
  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const raw = (input?.value ?? '').trim();
    markOnboardingComplete();
    void (async () => {
      await saveChosenExperience(chosenExp);
      if (raw) profile = await store.updateName(raw);
      renderBars();
      renderTab();
    })();
    back.remove();
  });
}

function promptInviteGuestName(): Promise<void> {
  return new Promise<void>((resolve) => {
    let chosenExp: ExperienceLevel = currentExperience() ?? 'beginner';
    const back = document.createElement('div');
    back.className = 'onboard-back';
    back.innerHTML = `
      <div class="onboard-card" role="dialog" aria-modal="true" aria-labelledby="inv-ob-title">
        <div class="onboard-head">
          <div class="onboard-mark" aria-hidden="true">${pieceSvg(settings.pieceSet, 'w', 'n')}</div>
          <h2 id="inv-ob-title">${esc(L('inviteJoinTitle'))}</h2>
          <p>${esc(L('inviteJoinSub'))}</p>
        </div>
        <form class="onboard-guest" id="inv-guest-form">
          <input id="inv-guest-name" type="text" maxlength="40" dir="auto" autocomplete="nickname"
                 placeholder="${esc(L('guestNamePlaceholder'))}">
          <div id="inv-exp">${expOptionsHtml(chosenExp)}</div>
          <button type="submit" class="btn primary play-now">${esc(L('inviteJoinBtn'))}</button>
        </form>
      </div>`;
    document.body.appendChild(back);
    wireExpOptions(back, (exp) => { chosenExp = exp; });
    const input = back.querySelector<HTMLInputElement>('#inv-guest-name');
    const form = back.querySelector<HTMLFormElement>('#inv-guest-form');
    form?.addEventListener('submit', (e) => {
      e.preventDefault();
      const raw = (input?.value ?? '').trim();
      markOnboardingComplete();
      void (async () => {
        await saveChosenExperience(chosenExp);
        if (raw) profile = await store.updateName(raw);
        renderBars();
        back.remove();
        resolve();
      })();
    });
  });
}

/* ---------------- online engine ---------------- */

interface TablesUiState {
  status: 'idle' | 'loading' | 'ready' | 'offline' | 'error';
  list: TableSummary[];
  lastFetchAt: number;
  busy: boolean;
}
const tablesUi: TablesUiState = { status: 'idle', list: [], lastFetchAt: 0, busy: false };
const tableForm: {
  tcIndex: number; rated: boolean;
  visibility: 'public' | 'private'; seat: SeatColor | 'random';
} = { tcIndex: settings.tcIndex, rated: true, visibility: 'public', seat: 'white' };
let joinCodeDraft = '';

function tcFromMs(initialMs: number, incrementMs: number): string {
  if (!initialMs) return L('noClock');
  const minutes = initialMs / 60_000;
  const inc = Math.round(incrementMs / 1000);
  const base = Number.isInteger(minutes) ? String(minutes) : minutes.toFixed(1);
  return inc > 0 ? `${base}+${inc}` : `${base} ${L('minutes')}`;
}

/** REST table shapes carry boolean seats; snapshot seats are players. */
function normalizeTable(table: TableInfo | null | undefined): TableInfo | null {
  if (!table) return null;
  const seat = (v: unknown): OnlinePlayer | null =>
    v && typeof v === 'object' && 'name' in (v as Record<string, unknown>)
      ? (v as OnlinePlayer) : null;
  return {
    ...table,
    seats: { white: seat(table.seats?.white), black: seat(table.seats?.black) },
  };
}

function normalizeSeatSet(value: unknown): Set<SeatColor> {
  const out = new Set<SeatColor>();
  if (Array.isArray(value)) {
    for (const v of value) if (v === 'white' || v === 'black') out.add(v);
  } else if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    if (rec.white) out.add('white');
    if (rec.black) out.add('black');
  } else if (value === 'white' || value === 'black') {
    out.add(value);
  }
  return out;
}

function reasonLabel(reason: string): string {
  switch ((reason || '').toLowerCase()) {
    case 'checkmate': return L('reasonCheckmate');
    case 'resignation': case 'resign': return L('reasonResignation');
    case 'timeout': case 'flag': case 'flag_fall': return L('reasonTimeout');
    case 'stalemate': return L('reasonStalemate');
    case 'draw_agreed': case 'draw_agreement': case 'agreement': return L('reasonDrawAgreed');
    case 'insufficient_material': case 'fifty_move': case 'fifty_move_rule':
    case 'threefold_repetition': case 'timeout_vs_insufficient_material':
      return L('reasonDrawRules');
    case 'abandoned': case 'abandon': return L('reasonAbandoned');
    case 'abort': case 'aborted': return L('reasonAborted');
    default: return L('gameOver');
  }
}

function onlineClocksNow(): Record<Color, number> | null {
  if (!online) return clocks;
  if (online.pendingMove?.frozenClocks) return { ...online.pendingMove.frozenClocks };
  const tc = online.table?.timeControl;
  if (tc && !tc.initialMs) return null; // untimed table
  const clock = online.game?.clock;
  if (!clock) {
    const initial = tc?.initialMs ?? 0;
    if (!initial) return clocks;
    return { w: initial, b: initial };
  }
  const out: Record<Color, number> = { w: clock.whiteMs, b: clock.blackMs };
  if (clock.running && clock.lastMoveAtMs && !gameOver) {
    const serverNow = Date.now() + online.serverOffsetMs;
    const elapsed = Math.max(0, serverNow - clock.lastMoveAtMs);
    const side = seatToColor(clock.running);
    out[side] = Math.max(0, out[side] - elapsed);
  }
  return out;
}

/** Render the server's authoritative game; local chess.js is only a view. */
function applyOnlineGame(g: OnlineGame): void {
  if (!online) return;
  online.game = g;
  const replay = new Chess();
  let ok = true;
  for (const m of g.moves ?? []) {
    try {
      replay.move({ from: m.from, to: m.to, promotion: m.promotion as PieceSymbol | undefined });
    } catch {
      try { replay.move(m.san); } catch { ok = false; break; }
    }
  }
  if (ok && replay.fen().split(' ')[0] === (g.fen ?? '').split(' ')[0]) {
    game = replay;
  } else {
    try {
      game = new Chess(g.fen);
    } catch {
      game = replay;
    }
  }
  const last = (g.moves ?? [])[(g.moves ?? []).length - 1];
  lastMove = last ? { from: last.from as Square, to: last.to as Square } : null;
  const tc = online.table?.timeControl;
  if (tc) {
    gameTc = {
      minutes: tc.initialMs ? tc.initialMs / 60_000 : null,
      increment: Math.round((tc.incrementMs ?? 0) / 1000),
    };
  }
  clocks = onlineClocksNow();
  clockStarted = !!g.clock?.running;
  lastTickAt = performance.now();
  online.drawOfferBy = g.drawOfferBy ?? online.table?.drawOfferBy ?? online.drawOfferBy;
  if (online.drawOfferBy && online.drawOfferBy !== (mySeatColor() ? colorToSeat(mySeatColor() as Color) : null)) {
    online.drawOfferMine = false;
  }
  clearSelection();
  clearPremove();
  hintMove = null;
}

function maybeAutoReady(): void {
  if (!online || online.readySent || online.status !== 'open') return;
  if (!mySeatColor()) return;
  const waiting = tableState() === 'waiting' || !online.game || online.game.status === 'waiting';
  if (!waiting || gameOver) return;
  online.readySent = true;
  online.conn?.send('ready', {});
}

function finishOnlineGame(result: string, reason: string): void {
  if (!online) return;
  gameOver = true;
  endResult = result || '*';
  const winner: Color | null = result === '1-0' ? 'w' : result === '0-1' ? 'b' : null;
  endWinner = winner;
  const mine = mySeatColor();
  endKind = winner === null ? 'draw' : mine ? (winner === mine ? 'win' : 'loss') : null;
  endHeadline = winner === null ? L('draw')
    : mine ? (winner === mine ? L('youWonBig') : L('youLostBig'))
      : winner === 'w' ? L('whiteWins') : L('blackWins');
  endReason = reasonLabel(reason);
  endSub = online.table && !online.table.rated ? L('onlineCasualNoRating') : '';
  online.drawOfferBy = null;
  online.drawOfferMine = false;
  online.readySent = false;
  online.startedToastShown = false;
  clearPremove();
  clearSelection();
  if (endKind === 'win') playSound('victory');
  else if (endKind === 'loss') playSound('defeat');
  else if (endKind === 'draw') playSound('draw');
  else playSound('end');
  stopVoice(true); // voice cleans up at game end; rejoin after a rematch
  renderAll();
  showResultDialog();
}

function refreshResultRematchButton(): void {
  const btn = document.querySelector<HTMLButtonElement>('#result-rematch');
  if (!btn || !online) return;
  if (online.rematchMine) {
    btn.disabled = true;
    btn.textContent = L('onlineRematchWaiting');
  } else if (online.rematchTheirs) {
    btn.disabled = false;
    btn.textContent = L('onlineRematchAccept');
  }
}

function applyRatingsDelta(ratings: unknown): void {
  if (!online || !ratings || typeof ratings !== 'object') return;
  const mine = online.mySeat;
  if (mine !== 'white' && mine !== 'black') return;
  const map = ratings as Record<string, unknown>;
  // Ratings payload white/black IS the unified overall rating.
  const direct = map[mine] as { before: number; after: number } | undefined;
  const nested = (map.overall && typeof map.overall === 'object'
    ? (map.overall as Record<string, { before: number; after: number } | undefined>)[mine]
    : undefined);
  const entry = (direct && typeof direct.before === 'number' && typeof direct.after === 'number')
    ? direct
    : nested;
  if (!entry || typeof entry.before !== 'number' || typeof entry.after !== 'number') return;
  ratingDelta = { before: entry.before, after: entry.after };
  // Keep cached unified online rating fresh immediately
  const cached = storedUser();
  if (cached) {
    cached.rating = entry.after;
    cached.ratings = { ...cached.ratings, overall: entry.after };
    saveStoredUser(cached);
  }
  const numEl = document.querySelector<HTMLElement>('#rr-num');
  const deltaEl = document.querySelector<HTMLElement>('#rr-delta');
  if (numEl) numEl.textContent = fmtNum(entry.after);
  if (deltaEl) {
    const d = entry.after - entry.before;
    deltaEl.textContent = `${d > 0 ? '+' : d < 0 ? '−' : ''}${fmtNum(Math.abs(d))}`;
    deltaEl.classList.toggle('up', d > 0);
    deltaEl.classList.toggle('down', d < 0);
  }
}

function chatMsgHtml(m: ChatMsg): string {
  const state = m.pending
    ? `<span class="msg-state pending">${esc(L('chatPending'))}</span>`
    : m.failed
      ? `<span class="msg-state failed">${esc(m.errorNote || L('chatFailed'))} ${m.clientMsgId ? `<button type="button" class="msg-retry" data-retry-msg="${esc(m.clientMsgId)}">${esc(L('chatRetry'))}</button>` : ''}</span>`
      : '';
  return `<div class="msg ${m.from}${m.pending ? ' is-pending' : ''}${m.failed ? ' is-failed' : ''}"${m.clientMsgId ? ` data-cid="${esc(m.clientMsgId)}"` : ''}><span class="from"><span dir="auto">${esc(m.name)}</span>${flagHtml(m.country ?? '', settings.lang)}</span>${esc(m.text)}${state}</div>`;
}
function bindChatRetryButtons(root: ParentNode): void {
  root.querySelectorAll<HTMLButtonElement>('[data-retry-msg]').forEach((b) => {
    b.addEventListener('click', () => {
      const entry = onlineChat.find((m) => m.clientMsgId === b.dataset.retryMsg && m.failed);
      if (!entry || !online?.conn?.isOpen) return;
      entry.failed = false; entry.pending = true; entry.errorNote = undefined;
      online.conn.send('chat', { text: entry.text, clientMsgId: entry.clientMsgId }, entry.clientMsgId);
      if (activeTab === 'chat') renderTab();
    });
  });
}

function pushOnlineChat(entry: OnlineChatEntry): void {
  if (!online) return;
  if (entry.from?.id && entry.from.id === online.myUserId) {
    const optimistic = (entry.clientMsgId
      ? onlineChat.find((m) => m.clientMsgId === entry.clientMsgId)
      : undefined) ?? [...onlineChat].reverse()
      .find((m) => m.pending && m.text === (entry.text ?? ''));
    if (optimistic) {
      optimistic.pending = false;
      optimistic.failed = false;
      if (activeTab === 'chat') renderTab();
      return; // server echo of our optimistic message
    }
  }
  const senderId = entry.from?.id;
  const msg: ChatMsg = {
    from: senderId && senderId === online.myUserId ? 'me' : 'them',
    name: entry.from?.name ?? L('guest'),
    text: entry.text ?? '',
    country: entry.from?.country ?? '',
    senderId,
  };
  onlineChat.push(msg);
  if (msg.from === 'them' && senderId && mutedPlayers.has(senderId)) return;
  if (msg.from === 'them') playSound('notify');
  const log = document.querySelector<HTMLElement>('#chat-log[data-online="1"]');
  if (log) {
    log.insertAdjacentHTML('beforeend', chatMsgHtml(msg));
    hydrateFlags(log);
    bindChatRetryButtons(log);
    log.scrollTop = log.scrollHeight;
  }
}

function handleVoiceSignal(data: Record<string, unknown>): void {
  if (!online) return;
  const kind = data.kind as VoiceSignal['kind'];
  const signal: VoiceSignal = { kind, payload: data.payload };
  if (kind === 'mute') {
    const payload = data.payload as { muted?: boolean } | undefined;
    online.remoteMuted = payload?.muted === true;
    if (online.voice?.active) void online.voice.handleSignal(signal);
    updateVoiceStatusEl();
    return;
  }
  if (online.voice?.active) {
    void online.voice.handleSignal(signal);
    return;
  }
  if (kind === 'offer' || kind === 'ice') {
    // Peer joined voice before us: buffer (offer + ICE) so tapping the
    // mic connects immediately, and tell the player plainly.
    if (online.pendingVoiceSignals.length < 40) online.pendingVoiceSignals.push(signal);
    if (!online.opponentVoiceWaiting && mySeatColor()) {
      online.opponentVoiceWaiting = true;
      toast(L('voicePeerJoined'));
      renderOnlineBanner();
      renderVoiceButton();
      updateVoiceStatusEl();
    }
  } else if (kind === 'bye') {
    if (online.opponentVoiceWaiting) toast(L('voicePeerLeft'));
    online.pendingVoiceSignals = [];
    online.opponentVoiceWaiting = false;
    renderOnlineBanner();
    renderVoiceButton();
    updateVoiceStatusEl();
  }
}

function handleOnlineEvent(state: OnlineState, type: string, data: Record<string, unknown>): void {
  if (online !== state) return;
  const serverTime = typeof data.serverTime === 'number' ? data.serverTime : null;
  if (serverTime !== null) state.serverOffsetMs = serverTime - Date.now();

  switch (type) {
    case 'snapshot': {
      state.table = normalizeTable(data.table as TableInfo) ?? state.table;
      const you = data.you as { id?: string; userId?: string; seat: Seat } | undefined;
      if (you) {
        state.myUserId = you.id ?? you.userId ?? state.myUserId;
        state.mySeat = you.seat ?? state.mySeat;
      }
      const mine = mySeatColor();
      if (mine) {
        humanColor = mine;
        orientation = mine;
      }
      const g = (data.game as OnlineGame | null) ?? null;
      if (g) applyOnlineGame(g);
      else {
        game = new Chess();
        lastMove = null;
        clocks = onlineClocksNow();
      }
      state.drawOfferBy = state.table?.drawOfferBy ?? g?.drawOfferBy ?? null;
      const rematch = normalizeSeatSet(state.table?.rematch ?? g?.rematchOfferBy);
      if (mine) {
        state.rematchMine = rematch.has(colorToSeat(mine));
        state.rematchTheirs = [...rematch].some((seat) => seat !== colorToSeat(mine));
      }
      onlineChat.length = 0;
      for (const entry of (data.chat as OnlineChatEntry[] | undefined) ?? []) {
        onlineChat.push({
          from: entry.from?.id === state.myUserId ? 'me' : 'them',
          name: entry.from?.name ?? L('guest'),
          text: entry.text ?? '',
          country: entry.from?.country ?? '',
        });
      }
      const finished = tableState() === 'finished' || g?.status === 'finished';
      if (finished && !gameOver) {
        const resultObj = g?.result as { winner?: SeatColor | null; reason?: string } | null;
        const result = resultObj?.winner === 'white' ? '1-0'
          : resultObj?.winner === 'black' ? '0-1' : '1/2-1/2';
        finishOnlineGame(result, resultObj?.reason ?? '');
      } else if (!finished) {
        if (gameOver) closeResultDialog(); // rematch / fresh game at this table
        gameOver = false;
        endHeadline = '';
        ratingDelta = null;
        state.serverPgn = null;
      }
      maybeAutoReady();
      renderBoard(true);
      renderAll();
      if (activeTab === 'chat' || activeTab === 'tables') renderTab();
      break;
    }
    case 'presence': {
      if (data.table) state.table = normalizeTable(data.table as TableInfo);
      const seat = data.seat as Seat | undefined;
      const player = (data.player ?? data.user) as OnlinePlayer | undefined;
      if (state.table && (seat === 'white' || seat === 'black')) {
        if (player) {
          state.table.seats[seat] = player;
          if (player.id && player.id !== state.myUserId && !onlinePlaying()) playSound('notify');
        } else if (state.table.seats[seat] && typeof data.connected === 'boolean') {
          (state.table.seats[seat] as OnlinePlayer).connected = data.connected;
        }
      }
      if (typeof data.spectators === 'number' && state.table) {
        state.table.spectators = data.spectators;
      }
      maybeAutoReady();
      // Voice offer may have been dropped before the opponent connected.
      if (state.voice?.active && state.voiceState !== 'connected') state.voice.resendOffer();
      renderBars();
      renderStatus();
      renderOnlineBanner();
      break;
    }
    case 'game_started': {
      clearQuickmatchTimer();
      state.isQuickmatch = false;
      state.quickmatchSlow = false;
      if (data.table) state.table = normalizeTable(data.table as TableInfo);
      else if (state.table) state.table.state = 'playing';
      // Rematch swaps seats server-side: re-derive our seat by identity.
      if (state.table && state.myUserId) {
        if (state.table.seats.white?.id === state.myUserId) state.mySeat = 'white';
        else if (state.table.seats.black?.id === state.myUserId) state.mySeat = 'black';
        const mineNow = mySeatColor();
        if (mineNow) { humanColor = mineNow; orientation = mineNow; }
      }
      gameOver = false;
      endHeadline = '';
      ratingDelta = null;
      state.serverPgn = null;
      state.rematchMine = false;
      state.rematchTheirs = false;
      state.drawOfferBy = null;
      state.drawOfferMine = false;
      state.readySent = false;
      closeResultDialog();
      if (data.game) {
        applyOnlineGame(data.game as OnlineGame);
        renderBoard(true);
      } else {
        state.conn?.send('reconnect', { lastSeenSeq: 0 });
      }
      if (!state.startedToastShown) {
        state.startedToastShown = true;
        toast(L('onlineGameStarted'));
      }
      renderAll();
      break;
    }
    case 'move_applied': {
      state.pendingMove = null;
      if (data.table) state.table = normalizeTable(data.table as TableInfo);
      if (data.drawDeclined) {
        state.drawOfferBy = null;
        state.drawOfferMine = false;
      }
      if (data.game) applyOnlineGame(data.game as OnlineGame);
      else if (data.clocks && state.game) {
        const c = data.clocks as Record<string, unknown>;
        state.game.clock = {
          whiteMs: Number(c.whiteMs ?? state.game.clock.whiteMs),
          blackMs: Number(c.blackMs ?? state.game.clock.blackMs),
          lastMoveAtMs: typeof c.lastMoveAtMs === 'number' ? c.lastMoveAtMs : serverTime,
          running: (c.running as SeatColor | null) ?? state.game.turn,
        };
        clocks = onlineClocksNow();
      }
      const move = data.move as { san?: string; promotion?: string } | undefined;
      const san = move?.san ?? state.game?.moves[state.game.moves.length - 1]?.san ?? '';
      if (san.includes('#')) playSound('checkmate');
      else if (san.includes('+')) playSound('check');
      else if (move?.promotion || san.includes('=')) playSound('promotion');
      else if (san.startsWith('O-O')) playSound('castle');
      else if (san.includes('x')) playSound('capture');
      else playSound('move');
      renderAll();
      break;
    }
    case 'clock_sync': {
      if (data.table) state.table = normalizeTable(data.table as TableInfo);
      if (data.game) applyOnlineGame(data.game as OnlineGame);
      const c = data.clocks as Record<string, unknown> | undefined;
      if (c && state.game) {
        state.game.clock = {
          whiteMs: Number(c.whiteMs ?? state.game.clock.whiteMs),
          blackMs: Number(c.blackMs ?? state.game.clock.blackMs),
          lastMoveAtMs: typeof c.lastMoveAtMs === 'number' ? c.lastMoveAtMs : serverTime,
          running: (c.running as SeatColor | null) ?? state.game.clock.running,
        };
        clocks = onlineClocksNow();
        renderClocks();
      }
      break;
    }
    case 'draw_offered': {
      if (data.table) state.table = normalizeTable(data.table as TableInfo);
      const by = data.by as SeatColor | undefined;
      if (by) state.drawOfferBy = by;
      const mine = mySeatColor();
      if (by && mine && by !== colorToSeat(mine)) {
        playSound('notify');
        toast(L('onlineDrawOfferedYou'));
      }
      if (by && mine && by === colorToSeat(mine)) state.drawOfferMine = true;
      renderOnlineBanner();
      break;
    }
    case 'draw_declined': {
      const wasMine = state.drawOfferMine;
      state.drawOfferBy = null;
      state.drawOfferMine = false;
      if (wasMine) toast(L('onlineDrawDeclinedByOpponent'));
      renderOnlineBanner();
      break;
    }
    case 'takeback_offered': {
      const by = data.by as SeatColor | undefined;
      const mine = mySeatColor();
      if (by && mine && by !== colorToSeat(mine) && !gameOver) {
        void confirmModal(L('takebackAsk'), L('allow'), L('refuse')).then((ok) => {
          state.conn?.send(ok ? 'takeback_accept' : 'takeback_decline', {});
        });
      }
      break;
    }
    case 'takeback_accepted': {
      takebackPending = false;
      if (data.table) state.table = normalizeTable(data.table as TableInfo);
      if (data.game) applyOnlineGame(data.game as OnlineGame);
      else state.conn?.send('reconnect', { lastSeenSeq: 0 });
      clearPremove();
      clearSelection();
      renderBoard(true);
      renderAll();
      toast(L('takebackDone'));
      break;
    }
    case 'takeback_declined': {
      const wasMine = takebackPending;
      takebackPending = false;
      if (wasMine) toast(L('takebackDeclined'));
      break;
    }
    case 'takeback_expired': {
      takebackPending = false;
      break;
    }
    case 'rematch_offered': {
      if (data.table) state.table = normalizeTable(data.table as TableInfo);
      const by = data.by as SeatColor | undefined;
      const mine = mySeatColor();
      if (by && mine && by === colorToSeat(mine)) state.rematchMine = true;
      else {
        state.rematchTheirs = true;
        playSound('notify');
        toast(L('onlineRematchOffered'));
      }
      refreshResultRematchButton();
      renderOnlineBanner();
      break;
    }
    case 'game_over': {
      if (data.table) state.table = normalizeTable(data.table as TableInfo);
      if (data.game) applyOnlineGame(data.game as OnlineGame);
      if (typeof data.pgn === 'string') state.serverPgn = data.pgn;
      state.rematchMine = false;
      state.rematchTheirs = false;
      applyRatingsDelta(data.ratings); // before the dialog renders its rating
      finishOnlineGame(String(data.result ?? '*'), String(data.reason ?? ''));
      break;
    }
    case 'ratings_updated': {
      applyRatingsDelta(data.ratings ?? data);
      break;
    }
    case 'chat': {
      pushOnlineChat(data as unknown as OnlineChatEntry);
      break;
    }
    case 'voice_signal': {
      handleVoiceSignal(data);
      break;
    }
    case 'pong': {
      break; // serverOffsetMs already refreshed above
    }
    case 'error': {
      const code = String(data.code ?? '');
      const refId = typeof data.refId === 'string' ? data.refId : null;
      if (state.pendingMove && (refId === state.pendingMove.id
        || code === 'illegal_move' || code === 'not_your_turn')) {
        state.pendingMove = null;
        if (state.game) applyOnlineGame(state.game); // rollback optimistic move
        playSound('illegal');
        toast(L('onlineMoveRejected'));
        renderAll();
      } else if (code === 'opponent_not_connected' || code === 'not_seated') {
        // Voice relay before the opponent arrives / spectator voice:
        // already explained in the UI, never toast-spam it.
      } else if (code === 'table_closed') {
        state.status = 'failed';
        state.failReason = 'generic';
        renderOnlineBanner();
      } else if (code === 'not_your_turn') {
        toast(L('onlineNotYourTurn'));
      } else if (refId && onlineChat.some((m) => m.clientMsgId === refId)) {
        const entry = onlineChat.find((m) => m.clientMsgId === refId);
        if (entry) {
          entry.pending = false;
          entry.failed = true;
          entry.errorNote = code === 'rate_limited' ? L('chatRateLimited') : L('chatFailed');
        }
        if (activeTab === 'chat') renderTab();
      } else if (code.startsWith('takeback') || code === 'draw_cooldown' || code === 'rate_limited') {
        takebackPending = false;
        state.drawOfferMine = false;
        toast(L('onlineErrorGeneric'));
        renderOnlineBanner();
      } else if (code) {
        toast(L('onlineErrorGeneric'));
      }
      break;
    }
    default:
      break; // unknown additive events are ignored (protocol v1)
  }
}

function doOnlineMove(from: Square, to: Square, promotion?: PieceSymbol): void {
  if (!online) return;
  if (!online.conn?.isOpen) {
    toast(L('onlineReconnecting'));
    return;
  }
  let move: Move;
  try {
    move = game.move({ from, to, promotion });
  } catch {
    playSound('illegal');
    clearSelection();
    renderBoard();
    return;
  }
  // Optimistic: show it now with a subtle pending marker until the server confirms.
  online.pendingMove = { id: '', to: move.to, frozenClocks: clocks ? { ...clocks } : null };
  const id = online.conn.send('move', {
    from, to, ...(promotion ? { promotion } : {}),
  });
  online.pendingMove.id = id;
  lastMove = { from: move.from, to: move.to };
  clearSelection();
  if (game.isCheckmate()) playSound('checkmate');
  else if (game.isCheck()) playSound('check');
  else if (move.promotion) playSound('promotion');
  else if (move.flags.includes('k') || move.flags.includes('q') || move.san.startsWith('O-O')) playSound('castle');
  else if (move.captured) playSound('capture');
  else playSound('move');
  renderAll();
}

async function ensureOnlineGuest() {
  return ensureGuest(displayName(), currentExperience());
}

/**
 * Join a table (invite link, lobby, create, quick match). Seat 'auto'
 * takes a free seat, else spectates. The ?table=CODE param stays in
 * the URL so a refresh rejoins the same seat.
 */
async function joinOnlineTable(code: string, desired: Seat | 'auto'): Promise<void> {
  const cleanCode = code.trim();
  if (!cleanCode) return;
  if (online) leaveOnlineTable(false);
  if (botTimer) { window.clearTimeout(botTimer); botTimer = null; }
  stopMic();

  const state: OnlineState = {
    code: cleanCode,
    conn: null,
    status: 'connecting',
    failReason: null,
    table: null,
    game: null,
    mySeat: desired === 'auto' ? null : desired,
    myUserId: storedUser()?.id ?? null,
    serverOffsetMs: 0,
    drawOfferBy: null,
    drawOfferMine: false,
    rematchMine: false,
    rematchTheirs: false,
    readySent: false,
    startedToastShown: false,
    pendingMove: null,
    serverPgn: null,
    voice: null,
    opponentAudioMuted: false,
    voiceState: 'idle',
    voiceFailure: null,
    voiceMuted: false,
    remoteMuted: false,
    opponentVoiceWaiting: false,
    pendingVoiceSignals: [],
    speakingSelf: false,
    speakingRemote: false,
  };
  online = state;
  gameMode = 'online';
  game = new Chess();
  gameOver = false;
  endHeadline = '';
  ratingDelta = null;
  recorded = false;
  lastMove = null;
  clocks = null;
  clockStarted = false;
  onlineChat.length = 0;
  clearSelection();
  clearPremove();
  closeResultDialog();
  showGame(); // pushes the game entry with ?table=CODE
  renderBoard(true);
  renderAll();
  window.scrollTo({ top: 0 });

  let seat: Seat = desired === 'auto' ? 'white' : desired;
  try {
    const user = await ensureOnlineGuest();
    if (online !== state) return;
    state.myUserId = user.id;
    // Resolve the seat from the table itself when we can: our own seat
    // if the server already seated us (create/quickmatch), else a free
    // seat for 'auto', else spectator.
    try {
      const table = await getTable(cleanCode);
      if (online !== state) return;
      state.table = normalizeTable(table);
      const rawSeats = (table.seats ?? { white: null, black: null }) as
        Record<SeatColor, unknown>;
      const seatId = (v: unknown): string | null =>
        v && typeof v === 'object' && 'id' in (v as Record<string, unknown>)
          ? String((v as Record<string, unknown>).id) : null;
      if (seatId(rawSeats.white) === user.id) seat = 'white';
      else if (seatId(rawSeats.black) === user.id) seat = 'black';
      else if (desired === 'auto') {
        seat = !rawSeats.white ? 'white' : !rawSeats.black ? 'black' : 'spectator';
      } else if ((desired === 'white' || desired === 'black') && rawSeats[desired]) {
        seat = 'spectator';
      }
    } catch (err) {
      if (err instanceof OnlineError && err.offline) throw err;
      if (err instanceof OnlineError && err.status === 404) throw err;
      // Other detail errors: still try the socket; snapshot decides.
    }
  } catch (err) {
    if (online !== state) return;
    state.status = 'failed';
    state.failReason = err instanceof OnlineError && err.offline ? 'offline' : 'generic';
    toast(state.failReason === 'offline' ? L('onlineOffline') : L('onlineFailed'));
    renderAll();
    return;
  }

  state.mySeat = seat;
  const mine = mySeatColor();
  if (mine) {
    humanColor = mine;
    orientation = mine;
  }
  const conn = new TableConnection(cleanCode, seat, {
    onEvent: (type, data) => handleOnlineEvent(state, type, data),
    onStatus: (status, detail) => {
      if (online !== state) return;
      state.status = status;
      if (status === 'open') {
        state.readySent = false; // snapshot/replay will re-ready us
        maybeAutoReady();
      }
      if (status === 'failed') {
        state.failReason = detail?.code === 4000 ? 'replaced' : 'generic';
      }
      renderOnlineBanner();
      renderStatus();
    },
  });
  state.conn = conn;
  conn.connect();
  renderAll();
}

function leaveOnlineTable(startBot: boolean): void {
  const state = online;
  if (!state) return;
  clearQuickmatchTimer();
  online = null;
  stopVoiceOn(state);
  state.conn?.close();
  onlineChat.length = 0;
  gameMode = settings.mode;
  // Drop ?table=CODE from the URL so a refresh does not rejoin.
  if (nav && (nav.current().view === 'game' || nav.current().view === 'chat')) {
    nav.replace({ view: nav.current().view, tableCode: null });
  }
  if (startBot) {
    startGame();
    toast(L('localGameNote'));
  }
}

async function createOnlineTable(input?: {
  initialMs: number | null; incrementMs: number; rated: boolean;
  visibility: 'public' | 'private'; seat: SeatColor | 'random';
}): Promise<void> {
  if (tablesUi.busy) return;
  tablesUi.busy = true;
  renderTab();
  try {
    await ensureOnlineGuest();
    const preset = TC_PRESETS[tableForm.tcIndex];
    const chosen = input ?? {
      initialMs: preset.minutes === null ? null : preset.minutes * 60_000,
      incrementMs: preset.increment * 1000,
      rated: preset.minutes === null ? false : tableForm.rated,
      visibility: tableForm.visibility,
      seat: tableForm.seat,
    };
    const { code, table } = await createTable(chosen);
    toast(L('createTableNote'));
    await joinOnlineTable(code, table.seat ?? (chosen.seat === 'random' ? 'auto' : chosen.seat));
  } catch (err) {
    toast(err instanceof OnlineError && err.offline ? L('onlineOffline') : L('onlineErrorGeneric'));
  } finally {
    tablesUi.busy = false;
    if (activeTab === 'tables') renderTab();
  }
}

async function quickOnlineMatch(): Promise<void> {
  if (tablesUi.busy) return;
  tablesUi.busy = true;
  renderTab();
  try {
    const preset = TC_PRESETS[tableForm.tcIndex];
    if (preset.minutes === null) {
      toast(L('onlineQuickNeedsClock'));
      goTab('tables');
      return;
    }
    await ensureOnlineGuest();
    const { code, matched, seat } = await quickMatch({
      initialMs: preset.minutes * 60_000,
      incrementMs: preset.increment * 1000,
      rated: tableForm.rated,
    });
    await joinOnlineTable(code, seat ?? 'auto');
    if (online && !matched) {
      online.isQuickmatch = true;
      online.quickmatchSlow = false;
      clearQuickmatchTimer();
      quickmatchTimer = window.setTimeout(() => {
        if (online?.isQuickmatch && !onlinePlaying() && !gameOver) {
          online.quickmatchSlow = true;
          renderOnlineBanner();
        }
      }, 25_000);
      renderOnlineBanner();
    }
  } catch (err) {
    toast(err instanceof OnlineError && err.offline ? L('onlineOffline') : L('onlineErrorGeneric'));
  } finally {
    tablesUi.busy = false;
    if (activeTab === 'tables') renderTab();
  }
}

async function fetchTables(force = false): Promise<void> {
  if (tablesUi.status === 'loading') return;
  if (!force && tablesUi.status !== 'idle' && Date.now() - tablesUi.lastFetchAt < 30_000) return;
  tablesUi.status = 'loading';
  tablesUi.lastFetchAt = Date.now();
  if (activeTab === 'tables') renderTab();
  try {
    tablesUi.list = await listTables();
    tablesUi.status = 'ready';
  } catch (err) {
    tablesUi.list = [];
    tablesUi.status = err instanceof OnlineError && err.offline ? 'offline' : 'error';
  }
  if (activeTab === 'tables') renderTab();
}

/* ---------------- voice control ---------------- */

function voiceStatusText(): string {
  if (!isOnline() || !online) return L('voiceOfflineNote');
  if (!mySeatColor()) return L('voiceSpectatorNote');
  if (online.voiceState === 'failed') {
    return online.voiceFailure === 'mic-denied' ? L('micDenied') : L('voiceFailedNetwork');
  }
  if (online.voiceState === 'requesting' || online.voiceState === 'connecting') {
    return online.opponentVoiceWaiting ? L('voiceConnecting') : L('voiceWaitingPeer');
  }
  if (online.voiceState === 'connected') {
    const parts = [L('voiceConnected')];
    if (online.voiceMuted) parts.push(L('voiceYouMuted'));
    if (online.remoteMuted) parts.push(L('voicePeerMuted'));
    return parts.join(' ');
  }
  if (online.voiceState === 'ended') return L('voicePeerLeft');
  if (online.opponentVoiceWaiting) return L('voicePeerJoined');
  return L('voiceIdleNote');
}

function updateVoiceStatusEl(): void {
  const el = document.querySelector<HTMLElement>('#voice-status');
  if (el) el.textContent = voiceStatusText();
  const btn = document.querySelector<HTMLButtonElement>('#btn-voice-chat');
  if (btn && online) {
    btn.textContent = online.voice?.active
      ? (online.voiceMuted ? L('voiceUnmute') : L('voiceMute'))
      : L('voiceJoin');
  }
}

function renderVoiceButton(): void {
  const btn = document.querySelector<HTMLButtonElement>('#btn-voice');
  if (!btn) return;
  btn.classList.remove('voice-live', 'voice-muted', 'voice-waiting');
  const setBtn = (muted: boolean, label: string): void => {
    btn.innerHTML = `${muted ? ICONS.micOff : ICONS.mic}<span>${esc(label)}</span>`;
    btn.setAttribute('aria-pressed', String(muted));
  };
  if (!isOnline() || !online) {
    // Bot/local: pure in-place mute toggle — never navigates anywhere.
    if (localVoiceMuted) btn.classList.add('voice-muted');
    else btn.classList.add('voice-live');
    setBtn(localVoiceMuted, localVoiceMuted ? L('voiceMutedLabel') : L('voiceTitle'));
    btn.setAttribute('aria-label', localVoiceMuted ? L('voiceUnmute') : L('voiceMute'));
    btn.title = L('voiceOfflineNote');
    return;
  }
  if (!mySeatColor()) {
    setBtn(false, L('voiceTitle'));
    btn.setAttribute('aria-label', L('voiceSpectatorNote'));
    btn.title = L('voiceSpectatorNote');
    return;
  }
  if (online.voice?.active) {
    if (online.voiceState === 'connected' && !online.voiceMuted) btn.classList.add('voice-live');
    if (online.voiceMuted) btn.classList.add('voice-muted');
    setBtn(online.voiceMuted, online.voiceMuted ? L('voiceMutedLabel') : L('voiceTitle'));
  } else if (online.opponentVoiceWaiting) {
    btn.classList.add('voice-waiting');
    setBtn(false, L('voiceTitle'));
  } else {
    setBtn(false, L('voiceTitle'));
  }
  btn.setAttribute('aria-label', voiceStatusText());
  btn.title = voiceStatusText();
}
function stopVoiceOn(state: OnlineState): void {
  state.voice?.stop(true);
  state.voice = null;
  state.voiceState = 'idle';
  state.voiceFailure = null;
  state.voiceMuted = false;
  state.speakingSelf = false;
  state.speakingRemote = false;
  state.pendingVoiceSignals = [];
  state.opponentVoiceWaiting = false;
}

function stopVoice(sendBye: boolean): void {
  if (!online) return;
  const wasActive = !!online.voice?.active;
  online.voice?.stop(sendBye);
  online.voice = null;
  online.voiceState = 'idle';
  online.voiceFailure = null;
  online.voiceMuted = false;
  online.speakingSelf = false;
  online.speakingRemote = false;
  if (wasActive) {
    renderBars();
    renderVoiceButton();
    updateVoiceStatusEl();
    renderOnlineBanner();
  }
}

function startVoice(): void {
  if (!online || !mySeatColor()) return;
  const state = online;
  const buffered = state.pendingVoiceSignals;
  state.pendingVoiceSignals = [];
  state.opponentVoiceWaiting = false;
  const call = new VoiceCall({
    // Deterministic initiator: White offers, Black answers.
    isInitiator: state.mySeat === 'white',
    sendSignal: (signal) => {
      state.conn?.send('voice_signal', { kind: signal.kind, payload: signal.payload ?? null });
    },
    onState: (voiceState, failure) => {
      if (online !== state) return;
      state.voiceState = voiceState;
      state.voiceFailure = failure;
      if (voiceState === 'failed') {
        toast(failure === 'mic-denied' ? L('micDenied') : L('voiceFailedNetwork'));
        state.voice = null;
        state.voiceMuted = false;
      } else if (voiceState === 'ended') {
        toast(L('voicePeerLeft'));
        state.voice = null;
        state.voiceMuted = false;
      } else if (voiceState === 'connected') {
        toast(L('voiceConnected'));
      }
      renderVoiceButton();
      updateVoiceStatusEl();
      renderOnlineBanner();
      renderBars();
    },
    onSpeaking: (self, remote) => {
      if (online !== state) return;
      state.speakingSelf = self;
      state.speakingRemote = remote;
      document.querySelectorAll<HTMLElement>('.player-bar[data-color]').forEach((bar) => {
        const color = bar.dataset.color as Color;
        const speaking = mySeatColor() === color ? self : remote;
        bar.querySelector('.avatar')?.classList.toggle('speaking', speaking);
      });
    },
    onRemoteMuted: (muted) => {
      if (online !== state) return;
      state.remoteMuted = muted;
      updateVoiceStatusEl();
    },
  });
  state.voice = call;
  state.voiceMuted = false;
  renderVoiceButton();
  updateVoiceStatusEl();
  void call.start(buffered);
}

function onVoiceButton(): void {
  // One press toggles mute in place; this button NEVER opens another page.
  if (!isOnline() || !online) {
    localVoiceMuted = !localVoiceMuted;
    renderVoiceButton();
    toast(localVoiceMuted ? L('voiceYouMuted') : L('voiceOfflineNote'));
    return;
  }
  if (!mySeatColor()) {
    toast(L('voiceSpectatorNote'));
    return;
  }
  if (online.voice?.active) {
    online.voiceMuted = online.voice.toggleMuted();
    renderVoiceButton();
    updateVoiceStatusEl();
    renderOnlineBanner();
    return;
  }
  startVoice();
}

/* ---------------- online banner ---------------- */

function inviteBoxHtml(code: string): string {
  return `<div class="invite-box">
    <div class="invite-code">${esc(L('onlineTableCode'))}: <strong dir="ltr">${esc(code)}</strong></div>
    <div class="invite-link" dir="ltr">${esc(inviteUrl(code))}</div>
    <div class="invite-actions">
      <button class="btn small primary" data-banner="copy">${esc(L('onlineCopyLink'))}</button>
      <button class="btn small" data-banner="copy-code">${esc(L('copyCode'))}</button>
      <a class="btn small" data-banner="whatsapp" href="${esc(whatsappShareUrl(code))}" target="_blank" rel="noopener">${esc(L('onlineWhatsApp'))}</a>
      <button class="btn small" data-banner="share">${esc(L('onlineShare'))}</button>
    </div>
    ${inviteQrHtml(code)}
  </div>`;
}

function renderOnlineBanner(): void {
  const banner = document.querySelector<HTMLElement>('#online-banner');
  if (!banner) return;
  if (!isOnline() || !online) {
    banner.hidden = true;
    banner.innerHTML = '';
    return;
  }
  const state = online;
  const mine = mySeatColor();
  const oppSeat: SeatColor | null = mine ? (mine === 'w' ? 'black' : 'white') : null;
  const opp = oppSeat ? state.table?.seats[oppSeat] : null;
  let html = '';

  if (state.status === 'failed') {
    html = `<div class="banner-row banner-error">
      <span>${esc(state.failReason === 'replaced' ? L('onlineReplaced')
        : state.failReason === 'offline' ? L('onlineOffline') : L('onlineFailed'))}</span>
      <button class="btn small" data-banner="retry">${esc(L('onlineRefresh'))}</button>
      <button class="btn small primary" data-banner="leave">${esc(L('onlineLeave'))}</button>
    </div>`;
  } else if (state.status === 'connecting') {
    html = `<div class="banner-row"><span class="conn-dot connecting"></span>${esc(L('onlineConnecting'))}</div>`;
  } else if (state.status === 'reconnecting') {
    html = `<div class="banner-row"><span class="conn-dot connecting"></span>${esc(L('onlineReconnecting'))}</div>`;
  } else if (state.status === 'closed') {
    html = `<div class="banner-row banner-error"><span class="conn-dot off"></span>
      <span>${esc(L('onlineDisconnected'))}</span>
      <button class="btn small" data-banner="leave">${esc(L('onlineLeave'))}</button></div>`;
  } else if (state.drawOfferBy && mine && state.drawOfferBy !== colorToSeat(mine) && !gameOver) {
    html = `<div class="banner-row banner-draw">
      <span>${esc(L('onlineDrawOfferedYou'))}</span>
      <button class="btn small primary" data-banner="draw-accept">${esc(L('onlineDrawAccept'))}</button>
      <button class="btn small" data-banner="draw-decline">${esc(L('onlineDrawDecline'))}</button>
    </div>`;
  } else if (!mine && state.table) {
    html = `<div class="banner-row"><span>${esc(L('onlineSpectating'))}</span>
      <button class="btn small" data-banner="leave">${esc(L('onlineLeave'))}</button></div>`;
  } else if (mine && !onlinePlaying() && !gameOver) {
    const bothSeated = !!state.table?.seats.white && !!state.table?.seats.black;
    if (state.isQuickmatch && !bothSeated) {
      html = `<div class="quickmatch-wait">
        <div class="quickmatch-head"><span class="qm-dot" aria-hidden="true"></span>
          <span>${esc(state.quickmatchSlow ? L('quickmatchNoOpponent') : L('quickmatchSearching'))}</span></div>
        <div class="quickmatch-actions">
          <button class="btn small" data-banner="leave">${esc(L('quickmatchCancel'))}</button>
          <button class="btn small primary" data-banner="open-invite">${esc(L('quickmatchFallbackFriend'))}</button>
          ${state.quickmatchSlow ? `<button class="btn small" data-banner="fallback-bot">${esc(L('quickmatchFallbackBot'))}</button>` : ''}
        </div>
      </div>`;
    } else {
      html = `<div class="banner-waiting">
        <div class="banner-row"><span class="conn-dot on"></span>
          <strong>${esc(bothSeated ? L('onlineWaitingStart') : L('onlineWaitingOpponent'))}</strong></div>
        ${bothSeated ? '' : inviteBoxHtml(state.code)}
        <div class="banner-note">${esc(L('onlineYouAreReady'))}</div>
        <div class="banner-row">
          <button class="btn small" data-banner="leave">${esc(L('onlineLeave'))}</button>
        </div>
      </div>`;
    }
  } else if (gameOver && (state.rematchMine || state.rematchTheirs)) {
    html = `<div class="banner-row">
      <span>${esc(state.rematchMine ? L('onlineRematchWaiting') : L('onlineRematchOffered'))}</span>
      ${state.rematchTheirs && !state.rematchMine
        ? `<button class="btn small primary" data-banner="rematch">${esc(L('onlineRematchAccept'))}</button>` : ''}
      <button class="btn small" data-banner="leave">${esc(L('onlineLeave'))}</button>
    </div>`;
  } else if (onlinePlaying() && opp && opp.connected === false) {
    html = `<div class="banner-row"><span class="conn-dot off"></span>${esc(L('onlineOpponentDisconnected'))}</div>`;
  } else if (state.opponentVoiceWaiting && mine) {
    html = `<div class="banner-row"><span>${esc(L('voicePeerJoined'))}</span>
      <button class="btn small primary" data-banner="voice">${esc(L('voiceJoin'))}</button></div>`;
  }

  banner.hidden = !html;
  if (!html) {
    banner.innerHTML = '';
    return;
  }
  banner.innerHTML = html;
  banner.querySelectorAll<HTMLElement>('[data-banner]').forEach((el) => {
    el.addEventListener('click', () => {
      const action = el.dataset.banner;
      if (action === 'leave') leaveOnlineTable(true);
      else if (action === 'fallback-bot') {
        leaveOnlineTable(false);
        settings.mode = 'bot';
        saveSettings();
        startGame();
        showGame();
      } else if (action === 'open-invite') openInviteModal(state.code);
      else if (action === 'retry') void joinOnlineTable(state.code, state.mySeat ?? 'auto');
      else if (action === 'copy') {
        void navigator.clipboard?.writeText(inviteShareText(state.code))
          .then(() => toast(L('onlineLinkCopied')))
          .catch(() => toast(L('shareFailed')));
      } else if (action === 'copy-code') {
        void navigator.clipboard?.writeText(state.code)
          .then(() => toast(L('codeCopied')))
          .catch(() => toast(L('shareFailed')));
      } else if (action === 'share') void shareInviteCode(state.code);
      else if (action === 'draw-accept') state.conn?.send('draw_accept', {});
      else if (action === 'draw-decline') {
        state.drawOfferBy = null;
        state.conn?.send('draw_decline', {});
        renderOnlineBanner();
      } else if (action === 'rematch') {
        state.rematchMine = true;
        state.conn?.send('rematch', {});
        refreshResultRematchButton();
        renderOnlineBanner();
      } else if (action === 'voice') onVoiceButton();
    });
  });
}

/* ---------------- side tabs ---------------- */
function segButtons<T extends string>(
  name: string, options: { value: T; label: string }[], current: T, ariaLabel?: string,
): string {
  return `<div class="seg" role="group" aria-label="${esc(ariaLabel ?? name)}">${options.map((o) =>
    `<button class="btn small ${o.value === current ? 'active' : ''}" data-seg="${esc(name)}" data-value="${esc(o.value)}">${esc(o.label)}</button>`).join('')}</div>`;
}

function applySettingChange(restartIfIdle = true): void {
  saveSettings();
  if (isOnline()) {
    toast(L('nextGameNote'));
    renderTab();
    return;
  }
  if (restartIfIdle && !inProgress()) {
    startGame();
  } else if (inProgress()) {
    toast(L('nextGameNote'));
  }
  renderTab();
}

function renderHomeTab(body: HTMLElement): void {
  const p = profile;
  const ou = storedUser();
  const stats = ou && typeof ou.overallGames === 'number' && ou.overallGames > 0
    ? {
      games: ou.overallGames,
      wins: ou.overallWins ?? 0,
      draws: ou.overallDraws ?? 0,
      losses: ou.overallLosses ?? 0,
    }
    : p
      ? { games: p.overall.games, wins: p.overall.wins, draws: p.overall.draws, losses: p.overall.losses }
      : { games: 0, wins: 0, draws: 0, losses: 0 };
  const resultLabel = (r: GameResult): string =>
    r === 'win' ? L('resultWin') : r === 'loss' ? L('resultLoss') : L('resultDraw');
  body.innerHTML = `
    <div class="home-chip">
      <div class="big-avatar" aria-hidden="true">${myAvatarHtml()}</div>
      <div class="home-chip-text">
        <div class="home-name"><span dir="auto">${esc(displayName())}</span>${flagHtml(myCountry(), settings.lang)}</div>
        <div class="home-rating">${esc(L('ratingOverall'))} ${fmtNum(myOverallRating())}</div>
      </div>
    </div>
    <button class="btn primary play-now home-main" id="home-play">${esc(L('playNow'))}</button>
    <p class="field-note">${esc(L('guestFullPlay'))}</p>
    ${stats.games > 0 ? `
    <div class="section-block">
      <h3>${esc(L('yourStats'))}</h3>
      <div class="home-stats">
        <div><strong>${fmtNum(stats.games)}</strong><span>${esc(L('games'))}</span></div>
        <div><strong>${fmtNum(stats.wins)}</strong><span>${esc(L('wins'))}</span></div>
        <div><strong>${fmtNum(stats.draws)}</strong><span>${esc(L('draws'))}</span></div>
        <div><strong>${fmtNum(stats.losses)}</strong><span>${esc(L('losses'))}</span></div>
      </div>
    </div>` : ''}
    <div class="section-block">
      <h3>${esc(L('previousGames'))}</h3>
      ${!p || p.history.length === 0
        ? `<div class="note">${esc(L('historyEmpty'))}</div>`
        : p.history.slice(0, 15).map((h, i) => `
          <button class="history-row history-btn" data-history="${i}">
            <span class="res ${h.result}">${esc(resultLabel(h.result))}</span>
            <span>${esc(L('vs'))} <span dir="auto">${esc(h.opponent)}</span></span>
            <span dir="ltr">${esc(h.timeControl)}</span>
            <span>${esc(L('eloLabel'))} ${fmtNum(h.ratingAfter)} <span dir="ltr">(${h.ratingAfter - h.ratingBefore >= 0 ? '+' : '−'}${fmtNum(Math.abs(h.ratingAfter - h.ratingBefore))})</span></span>
            <span class="when">${esc(new Date(h.date).toLocaleDateString(settings.lang === 'ar' ? 'ar' : 'en'))}</span>
          </button>`).join('')}
    </div>`;
  body.querySelector('#home-play')?.addEventListener('click', () => goTab('play'));
  body.querySelectorAll<HTMLButtonElement>('[data-history]').forEach((b) => {
    b.addEventListener('click', () => {
      const h = profile?.history[Number(b.dataset.history)];
      if (!h) return;
      toast(`${resultLabel(h.result)} ${L('vs')} ${h.opponent} · ${h.moves} ${L('movesCount')} · ${L('eloLabel')} ${fmtNum(h.ratingBefore)} ← ${fmtNum(h.ratingAfter)}`);
    });
  });
}

function renderPlayTab(body: HTMLElement): void {
  // Clear priority: 1) Play with a friend, 2) Find an opponent, 3) Vs computer, 4) Local / Browse tables.
  const choice = (value: PlayChoice, title: string, desc: string, primary = false): string => `
    <button class="play-choice ${playChoice === value ? 'active' : ''} ${primary ? 'play-card-primary' : ''}" data-play-choice="${value}"
            aria-pressed="${playChoice === value}">
      <span class="pc-title">${esc(title)}</span>
      <span class="pc-desc">${esc(desc)}</span>
    </button>`;
  body.innerHTML = `
    <div class="play-choices" role="group" aria-label="${esc(L('mode'))}">
      ${choice('friend', L('inviteFriend'), L('inviteFriendDesc'), true)}
      ${choice('online', L('findOpponent'), L('playOnlineDesc'))}
      ${choice('bot', L('modeBot'), L('playBotDesc'))}
      ${choice('local', L('modeLocal'), L('playLocalDesc'))}
    </div>
    ${playChoice === 'bot' ? `
    <div class="field"><label>${esc(L('botLevel'))}</label>
      ${segButtons('level', [
        { value: 'easy', label: `${L('easy')} · ${fmtNum(BOT_RATINGS.easy)}` },
        { value: 'medium', label: `${L('medium')} · ${fmtNum(BOT_RATINGS.medium)}` },
        { value: 'hard', label: `${L('hard')} · ${fmtNum(BOT_RATINGS.hard)}` },
      ], settings.level)}
    </div>
    <div class="field"><label>${esc(L('playAs'))}</label>
      ${segButtons('color', [
        { value: 'w', label: L('white') },
        { value: 'b', label: L('black') },
        { value: 'random', label: L('random') },
      ], settings.colorChoice)}
    </div>` : ''}
    ${playChoice === 'online' ? `
    <div class="field"><label>${esc(L('onlineRated'))} / ${esc(L('onlineCasual'))}</label>
      ${segButtons('play-rated', [
        { value: 'rated', label: L('onlineRated') },
        { value: 'casual', label: L('onlineCasual') },
      ], tableForm.rated ? 'rated' : 'casual')}
    </div>` : ''}
    <div class="field"><label for="tc-select">${esc(L('timeControl'))}</label>
      <select id="tc-select">
        ${TC_PRESETS.map((tc, i) =>
          `<option value="${i}" ${i === settings.tcIndex ? 'selected' : ''}>${esc(tcLabel(tc))}${tc.increment ? ` (${tc.increment} ${esc(L('increment'))})` : ''}</option>`).join('')}
      </select>
    </div>
    <button class="btn primary play-now home-main" id="btn-start-game" ${tablesUi.busy ? 'disabled' : ''}>${esc(
      playChoice === 'friend' ? L('inviteFriend')
        : playChoice === 'online' ? L('findOpponent')
          : L('startGame'),
    )}</button>
    <p class="field-note">${esc(L('guestFullPlay'))}</p>`;

  body.querySelectorAll<HTMLButtonElement>('[data-play-choice]').forEach((b) => {
    b.addEventListener('click', () => {
      playChoice = b.dataset.playChoice as PlayChoice;
      if (playChoice === 'bot' || playChoice === 'local') {
        settings.mode = playChoice;
        saveSettings();
      }
      renderTab();
    });
  });
  body.querySelector('#btn-start-game')?.addEventListener('click', () => {
    if (playChoice === 'friend') {
      void startFriendInvite();
    } else if (playChoice === 'online') {
      tableForm.tcIndex = settings.tcIndex;
      void quickOnlineMatch();
    } else {
      settings.mode = playChoice;
      saveSettings();
      void requestNewGame();
    }
  });
  body.querySelectorAll<HTMLButtonElement>('[data-seg]').forEach((b) => {
    b.addEventListener('click', () => {
      const name = b.dataset.seg;
      const value = b.dataset.value as string;
      if (name === 'level') settings.level = value as BotLevel;
      else if (name === 'color') settings.colorChoice = value as ColorChoice;
      else if (name === 'play-rated') tableForm.rated = value === 'rated';
      else return;
      saveSettings();
      renderTab();
    });
  });
  body.querySelector<HTMLSelectElement>('#tc-select')?.addEventListener('change', (e) => {
    settings.tcIndex = Number((e.target as HTMLSelectElement).value);
    saveSettings();
  });
}
function renderSettingsTab(body: HTMLElement): void {
  body.innerHTML = `<div id="settings-profile" class="settings-stack"></div>
    <div id="settings-look" class="settings-stack"></div>`;
  const prof = body.querySelector<HTMLElement>('#settings-profile');
  const look = body.querySelector<HTMLElement>('#settings-look');
  if (prof) renderProfileTab(prof);
  if (!look) return;
  const swatch = (style: BoardStyle, light: string, dark: string): string => `
    <button class="swatch ${settings.style === style ? 'active' : ''}" data-style="${style}">
      <span class="mini">${Array.from({ length: 8 }, (_, i) =>
        `<i style="background:${(Math.floor(i / 4) + i) % 2 === 0 ? light : dark}"></i>`).join('')}</span>
      ${esc(styleName(style))}
    </button>`;
  look.innerHTML = `
    <div class="field"><label>${esc(L('appearance'))}</label>
      ${segButtons('theme', [
        { value: 'dark', label: L('themeDark') },
        { value: 'light', label: L('themeLight') },
      ], settings.theme, L('appearance'))}
    </div>
    <div class="field"><label>${esc(L('boardStyle'))}</label>
      <div class="style-swatches">
        ${swatch('andalus', '#f0dcba', '#a9714a')}
        ${swatch('majlis', '#efe3c2', '#1d6a4f')}
        ${swatch('desert', '#e8d5ae', '#5b4a8a')}
      </div>
    </div>
    <div class="field"><label>${esc(L('pieceSet'))}</label>
      <div class="piece-sets">
        ${PIECE_SETS.map((set) => `
        <button class="piece-set ${settings.pieceSet === set.id ? 'active' : ''}" data-pieces="${set.id}"
                aria-pressed="${settings.pieceSet === set.id}">
          <span class="ps-name">${esc(settings.lang === 'ar' ? set.nameAr : set.nameEn)}</span>
          <span class="ps-row">${(['k', 'q', 'b', 'n', 'r', 'p'] as PieceSymbol[])
            .map((pc) => pieceSvg(set.id, 'w', pc)).join('')}</span>
          <span class="ps-row">${(['k', 'q', 'b', 'n', 'r', 'p'] as PieceSymbol[])
            .map((pc) => pieceSvg(set.id, 'b', pc)).join('')}</span>
        </button>`).join('')}
      </div>
    </div>
    <div class="field"><label>${esc(L('soundOn'))}</label>
      ${segButtons('sound', [
        { value: 'on', label: L('on') },
        { value: 'off', label: L('off') },
      ], settings.sound ? 'on' : 'off', L('soundOn'))}
      <div class="volume-row">
        <label for="sound-volume" class="field-note">${esc(L('soundVolume'))}</label>
        <input type="range" id="sound-volume" min="0" max="100" step="5" value="${Math.round(settings.soundVolume * 100)}">
        <span class="volume-pct" id="sound-volume-pct">${Math.round(settings.soundVolume * 100)}%</span>
      </div>
    </div>
    <div class="field"><label>${esc(L('coordinates'))}</label>
      ${segButtons('coords', [
        { value: 'on', label: L('on') },
        { value: 'off', label: L('off') },
      ], settings.coordinates ? 'on' : 'off', L('coordinates'))}
    </div>
    <div class="field"><label>${esc(L('hint'))}</label>
      ${segButtons('hint', [
        { value: 'on', label: L('on') },
        { value: 'off', label: L('off') },
      ], settings.hint ? 'on' : 'off', L('hint'))}
      <p class="field-note">${esc(L('hintNote'))}</p>
    </div>
    <div class="field"><label>${esc(L('zen'))}</label>
      ${segButtons('focus', [
        { value: 'on', label: L('on') },
        { value: 'off', label: L('off') },
      ], settings.focus ? 'on' : 'off', L('zen'))}
      <p class="field-note">${esc(L('focusNote'))}</p>
    </div>
    <button class="btn" id="btn-lang-settings">${esc(L('language'))}</button>
    <p class="field-note">${esc(L('aboutKeshat'))}</p>`;
  look.querySelectorAll<HTMLButtonElement>('[data-style]').forEach((b) => {
    b.addEventListener('click', () => {
      settings.style = b.dataset.style as BoardStyle;
      saveSettings();
      renderBoard();
      renderTab();
    });
  });
  look.querySelectorAll<HTMLButtonElement>('[data-pieces]').forEach((b) => {
    b.addEventListener('click', () => {
      const set = b.dataset.pieces;
      if (!isPieceSetId(set)) return;
      settings.pieceSet = set;
      saveSettings();
      pieceEls = [];
      renderBoard(true);
      renderBars();
      renderTab();
    });
  });
  look.querySelectorAll<HTMLButtonElement>('[data-seg]').forEach((b) => {
    b.addEventListener('click', () => {
      if (b.dataset.seg === 'theme') {
        settings.theme = b.dataset.value === 'light' ? 'light' : 'dark';
        applyTheme(settings.theme);
      } else if (b.dataset.seg === 'sound') {
        settings.sound = b.dataset.value === 'on';
        setSoundEnabled(settings.sound);
      } else if (b.dataset.seg === 'coords') {
        settings.coordinates = b.dataset.value === 'on';
        renderBoard(true);
      } else if (b.dataset.seg === 'hint') {
        settings.hint = b.dataset.value === 'on';
        if (!settings.hint) { hintMove = null; renderBoard(); }
        const hintBtn = document.querySelector<HTMLElement>('#btn-hint');
        if (hintBtn) hintBtn.hidden = !settings.hint;
      } else if (b.dataset.seg === 'focus') {
        settings.focus = b.dataset.value === 'on';
        setZen(settings.focus && activeTab === 'game');
      } else return;
      saveSettings();
      renderTab();
    });
  });
  const volInput = look.querySelector<HTMLInputElement>('#sound-volume');
  const volPct = look.querySelector<HTMLElement>('#sound-volume-pct');
  volInput?.addEventListener('input', () => {
    const pct = Math.max(0, Math.min(100, Number(volInput.value)));
    settings.soundVolume = pct / 100;
    setSoundVolume(settings.soundVolume);
    if (volPct) volPct.textContent = `${pct}%`;
    saveSettings();
  });
  volInput?.addEventListener('change', () => {
    if (settings.sound) playSound('select');
  });
  look.querySelector('#btn-lang-settings')?.addEventListener('click', () => {
    settings.lang = settings.lang === 'ar' ? 'en' : 'ar';
    saveSettings();
    buildApp();
    renderAll();
  });
}

/* ---------------- learn tab (academy, lazy-loaded) ---------------- */
type AcademyModule = typeof import('./academy');
type PuzzleSessionT = ReturnType<AcademyModule['createPuzzleSession']>;
type PuzzleT = AcademyModule['ACADEMY_PUZZLES'][number];
type OpeningLessonT = AcademyModule['OPENING_LESSONS'][number];
type OpeningStateT = ReturnType<AcademyModule['createOpeningState']>;
type AcademyProgressT = ReturnType<AcademyModule['emptyProgress']>;

let academyMod: AcademyModule | null = null;
let academyLoading = false;
let academyError = false;
const ACADEMY_KEY = 'keshat-academy-v1';
let academyProgress: AcademyProgressT | null = null;
let academySolvedIds = new Set<string>();
let learnView: 'home' | 'puzzle' | 'opening' = 'home';
let learnBand: string | null = null;
let learnTheme = 'all';
let puzzleSession: PuzzleSessionT | null = null;
let puzzleSelected: Square | null = null;
let puzzleHintText = '';
let puzzleHintSquares: string[] = [];
let puzzleStatusText = '';
let puzzleRecorded = false;
let puzzleGaveUp = false;
let puzzlePendingPromo: { from: Square; to: Square } | null = null;
let openingLesson: OpeningLessonT | null = null;
let openingState: OpeningStateT | null = null;

function loadAcademyStore(mod: AcademyModule): void {
  academyProgress = mod.emptyProgress();
  academySolvedIds = new Set();
  try {
    const raw = localStorage.getItem(ACADEMY_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as {
      progress?: Partial<AcademyProgressT>; solvedIds?: unknown;
    };
    if (parsed.progress && typeof parsed.progress === 'object') {
      academyProgress = { ...mod.emptyProgress(), ...parsed.progress };
    }
    if (Array.isArray(parsed.solvedIds)) {
      academySolvedIds = new Set(parsed.solvedIds.filter((x): x is string => typeof x === 'string'));
    }
  } catch { /* fresh progress */ }
}
function saveAcademyStore(): void {
  try {
    localStorage.setItem(ACADEMY_KEY, JSON.stringify({
      progress: academyProgress, solvedIds: [...academySolvedIds],
    }));
  } catch { /* private mode */ }
}
async function loadAcademy(): Promise<void> {
  if (academyMod || academyLoading) return;
  academyLoading = true;
  academyError = false;
  try {
    academyMod = await import('./academy');
    loadAcademyStore(academyMod);
  } catch {
    academyError = true;
  } finally {
    academyLoading = false;
    if (activeTab === 'learn') renderTab();
  }
}

const BAND_LABEL_EN: Record<string, string> = {
  under1000: 'Under 1000', '1000-1399': '1000–1399',
  '1400-1799': '1400–1799', '1800plus': '1800+',
};
function bandLabel(mod: AcademyModule, band: string): string {
  return settings.lang === 'ar'
    ? (mod.RATING_BAND_LABEL_AR as Record<string, string>)[band] ?? band
    : BAND_LABEL_EN[band] ?? band;
}
function themeLabel(mod: AcademyModule, theme: string): string {
  const info = mod.themeInfo(theme);
  return settings.lang === 'ar' ? info.nameAr : info.nameEn;
}

/** Small static/clickable board reusing the main board square styling. */
function miniBoardHtml(
  fen: string,
  orient: Color,
  opts: {
    selected?: Square | null; lastFrom?: string; lastTo?: string;
    hintSquares?: string[]; legalTargets?: Square[]; interactive?: boolean;
  } = {},
): string {
  const chess = new Chess(fen);
  const cells: string[] = [];
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const file = orient === 'w' ? col : 7 - col;
      const rank = orient === 'w' ? 7 - row : row;
      const sq = `${'abcdefgh'[file]}${rank + 1}` as Square;
      const piece = chess.get(sq);
      const classes = [
        'sq', (file + rank) % 2 === 1 ? 'light' : 'dark',
        opts.selected === sq ? 'selected' : '',
        opts.lastFrom === sq || opts.lastTo === sq ? 'last' : '',
        opts.hintSquares?.includes(sq) ? 'hint-sq' : '',
      ].join(' ');
      const dot = opts.legalTargets?.includes(sq)
        ? `<span class="dot${piece ? ' capture' : ''}"><i></i></span>` : '';
      const inner = `${piece ? `<span style="display:block;width:100%;height:100%;pointer-events:none">${svgPiece(piece.color, piece.type)}</span>` : ''}${dot}`;
      const style = `left:${col * 12.5}%;top:${row * 12.5}%;border:0;padding:0;margin:0;cursor:${opts.interactive ? 'pointer' : 'default'}`;
      cells.push(opts.interactive
        ? `<button type="button" class="${classes}" data-sq="${sq}" style="${style}" aria-label="${sq}">${inner}</button>`
        : `<div class="${classes}" style="${style}">${inner}</div>`);
    }
  }
  return `<div class="puzzle-board"><div class="board style-${settings.style} no-coords" dir="ltr">${cells.join('')}</div></div>`;
}

function startPuzzle(mod: AcademyModule, puzzle: PuzzleT): void {
  puzzleSession = mod.createPuzzleSession(puzzle);
  puzzleSelected = null;
  puzzleHintText = '';
  puzzleHintSquares = [];
  puzzleRecorded = false;
  puzzleGaveUp = false;
  puzzlePendingPromo = null;
  puzzleStatusText = puzzle.playerColor === 'w' ? L('puzzleYourMoveWhite') : L('puzzleYourMoveBlack');
  learnView = 'puzzle';
  renderTab();
}
function pickPuzzle(mod: AcademyModule, pool: PuzzleT[]): PuzzleT | null {
  if (pool.length === 0) return null;
  const unsolved = pool.filter((p) => !academySolvedIds.has(p.id));
  return (unsolved.length > 0 ? unsolved : pool)[0];
}
function dailyPuzzle(mod: AcademyModule): PuzzleT | null {
  const band = mod.ratingBand(myOverallRating());
  const pool = mod.puzzlesByBand(band);
  const unsolved = pool.filter((p) => !academySolvedIds.has(p.id));
  const source = unsolved.length > 0 ? unsolved : pool;
  if (source.length === 0) return null;
  const day = new Date().toISOString().slice(0, 10);
  let hash = 0;
  for (const ch of day) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return source[hash % source.length];
}
function recordPuzzleOnce(mod: AcademyModule, solved: boolean): void {
  if (!puzzleSession || puzzleRecorded || !academyProgress) return;
  puzzleRecorded = true;
  academyProgress = mod.recordPuzzleResult(academyProgress, puzzleSession.puzzle, {
    ...mod.sessionOutcome(puzzleSession), solved,
  });
  if (solved) academySolvedIds.add(puzzleSession.puzzle.id);
  saveAcademyStore();
}

function renderPuzzleView(mod: AcademyModule, body: HTMLElement): void {
  const session = puzzleSession;
  if (!session) { learnView = 'home'; renderLearnTab(body); return; }
  const puzzle = session.puzzle;
  const finished = session.status === 'solved' || puzzleGaveUp;
  const legalTargets = puzzleSelected && !finished
    ? new Chess(session.fen).moves({ square: puzzleSelected, verbose: true }).map((m) => m.to)
    : [];
  const explanation = finished ? `
    <div class="academy-card">
      <h3>${esc(L('puzzleExplanation'))}</h3>
      ${mod.explainPuzzleAr(puzzle).map((line) => `<p dir="auto">${esc(line)}</p>`).join('')}
      ${puzzleGaveUp ? `<p dir="ltr">${esc(mod.remainingSolutionSan(session).join(' '))}</p>` : ''}
    </div>` : '';
  body.innerHTML = `
  <div class="academy">
    <div class="academy-actions">
      <button class="btn small" id="learn-back">${esc(L('backToLearn'))}</button>
    </div>
    <div class="puzzle-card">
      <div class="puzzle-meta">
        <span>${esc(L('puzzleRating'))}: ${fmtNum(puzzle.rating)}</span>
        <span>${esc(L('puzzleTheme'))}: ${esc(themeLabel(mod, mod.primaryTheme(puzzle)))}</span>
        <span>${esc(bandLabel(mod, puzzle.band))}</span>
      </div>
      <div class="puzzle-status ${session.status === 'solved' ? 'solved' : ''}" role="status">${esc(puzzleStatusText)}</div>
      ${miniBoardHtml(session.fen, puzzle.playerColor, {
        selected: puzzleSelected,
        hintSquares: puzzleHintSquares,
        legalTargets,
        interactive: !finished,
      })}
      ${puzzlePendingPromo ? `
      <div class="puzzle-actions" role="group" aria-label="${esc(L('promotion'))}">
        ${(['q', 'r', 'b', 'n'] as PieceSymbol[]).map((pc) =>
          `<button class="btn" data-promo="${pc}" aria-label="${esc(pieceName(pc))}">${svgPiece(puzzle.playerColor, pc)}</button>`).join('')}
      </div>` : ''}
      ${puzzleHintText ? `<div class="puzzle-hint" dir="auto">${esc(puzzleHintText)}</div>` : ''}
      <div class="puzzle-actions">
        ${finished
          ? `<button class="btn primary" id="puzzle-next">${esc(L('nextPuzzle'))}</button>`
          : `<button class="btn" id="puzzle-hint-btn">${esc(L('puzzleHintBtn'))} (${fmtNum(Math.min(session.hintsUsed + 1, 4))}/4)</button>
             <button class="btn" id="puzzle-give-up">${esc(L('puzzleGiveUp'))}</button>`}
      </div>
    </div>
    ${explanation}
  </div>`;

  body.querySelector('#learn-back')?.addEventListener('click', () => {
    learnView = 'home';
    renderTab();
  });
  body.querySelector('#puzzle-next')?.addEventListener('click', () => {
    const band = learnBand ?? puzzle.band;
    let pool = mod.puzzlesByBand(band as PuzzleT['band'])
      .filter((p) => p.id !== puzzle.id && (learnTheme === 'all' || p.themes.includes(learnTheme)));
    let next = pickPuzzle(mod, pool);
    if (!next) {
      pool = mod.ACADEMY_PUZZLES.filter((p) => p.id !== puzzle.id);
      next = pickPuzzle(mod, pool);
    }
    if (next) startPuzzle(mod, next);
  });
  body.querySelector('#puzzle-hint-btn')?.addEventListener('click', () => {
    if (!puzzleSession) return;
    const { session: updated, hint } = mod.requestHint(puzzleSession);
    puzzleSession = updated;
    if (hint) {
      puzzleHintText = hint.textAr;
      puzzleHintSquares = [hint.fromSquare, hint.toSquare].filter((x): x is string => !!x);
    }
    renderTab();
  });
  body.querySelector('#puzzle-give-up')?.addEventListener('click', () => {
    if (!puzzleSession) return;
    puzzleGaveUp = true;
    puzzleSelected = null;
    puzzlePendingPromo = null;
    puzzleStatusText = L('puzzleGaveUp');
    recordPuzzleOnce(mod, false);
    renderTab();
  });
  const attempt = (from: Square, to: Square, promo?: PieceSymbol): void => {
    if (!puzzleSession) return;
    const outcome = mod.tryPuzzleMove(puzzleSession, `${from}${to}${promo ?? ''}`);
    puzzleSession = outcome.session;
    puzzleSelected = null;
    puzzlePendingPromo = null;
    if (outcome.result === 'correct') {
      playSound(outcome.completed ? 'victory' : 'move');
      puzzleStatusText = outcome.completed ? L('puzzleSolved') : L('puzzleCorrect');
      puzzleHintText = '';
      puzzleHintSquares = [];
      if (outcome.completed) recordPuzzleOnce(mod, true);
    } else if (outcome.result === 'wrong') {
      playSound('illegal');
      puzzleStatusText = L('puzzleWrong');
    }
    renderTab();
  };
  body.querySelectorAll<HTMLButtonElement>('[data-promo]').forEach((b) => {
    b.addEventListener('click', () => {
      if (puzzlePendingPromo) {
        attempt(puzzlePendingPromo.from, puzzlePendingPromo.to, b.dataset.promo as PieceSymbol);
      }
    });
  });
  body.querySelectorAll<HTMLButtonElement>('[data-sq]').forEach((b) => {
    b.addEventListener('click', () => {
      if (!puzzleSession || puzzleSession.status === 'solved' || puzzleGaveUp) return;
      const sq = b.dataset.sq as Square;
      const chess = new Chess(puzzleSession.fen);
      const piece = chess.get(sq);
      if (puzzleSelected && sq !== puzzleSelected) {
        const moving = chess.get(puzzleSelected);
        const isPromo = moving?.type === 'p' && (sq[1] === '8' || sq[1] === '1');
        const legal = chess.moves({ square: puzzleSelected, verbose: true })
          .some((m) => m.to === sq);
        if (legal && isPromo) {
          puzzlePendingPromo = { from: puzzleSelected, to: sq };
          renderTab();
          return;
        }
        if (legal) { attempt(puzzleSelected, sq); return; }
      }
      if (piece && piece.color === puzzle.playerColor) {
        puzzleSelected = puzzleSelected === sq ? null : sq;
        puzzlePendingPromo = null;
        playSound('select');
        renderTab();
      } else if (puzzleSelected) {
        attempt(puzzleSelected, sq);
      }
    });
  });
}

function renderOpeningView(mod: AcademyModule, body: HTMLElement): void {
  const lesson = openingLesson;
  if (!lesson || !openingState) { learnView = 'home'; renderLearnTab(body); return; }
  const step = mod.openingStep(lesson, openingState);
  const lastFrom = step.lastMove?.uci.slice(0, 2);
  const lastTo = step.lastMove?.uci.slice(2, 4);
  const listHtml = (title: string, items: string[]): string => `
    <div class="academy-card"><h3>${esc(title)}</h3>
      ${items.map((x) => `<p dir="auto">• ${esc(x)}</p>`).join('')}
    </div>`;
  body.innerHTML = `
  <div class="academy">
    <div class="academy-actions">
      <button class="btn small" id="learn-back">${esc(L('backToLearn'))}</button>
    </div>
    <div class="opening-card">
      <h3 class="opening-name"><span dir="auto">${esc(settings.lang === 'ar' ? lesson.nameAr : lesson.nameEn)}</span>
        <span class="opening-meta" dir="ltr">${esc(lesson.eco)}</span></h3>
      <p dir="auto">${esc(settings.lang === 'ar' ? lesson.ideaAr : lesson.ideaEn)}</p>
      <div class="opening-meta">
        <span>${fmtNum(step.ply)}/${fmtNum(lesson.moves.length)}</span>
        <span>${fmtNum(mod.openingProgressPercent(lesson, openingState))}%</span>
      </div>
      ${miniBoardHtml(step.fen, 'w', { lastFrom, lastTo })}
      <div class="puzzle-status" role="status" dir="auto">
        ${step.complete
          ? esc(L('lessonComplete'))
          : step.lastMove
            ? `<span dir="ltr">${esc(step.lastMove.san)}</span> — ${esc(step.lastMove.noteAr)}`
            : esc(settings.lang === 'ar' ? lesson.ideaAr : lesson.ideaEn)}
      </div>
      <div class="opening-moves" dir="ltr">${lesson.moves.map((m, i) =>
        `<span class="${i < step.ply ? 'cur' : ''}">${i % 2 === 0 ? `${i / 2 + 1}. ` : ''}${esc(m.san)}</span>`).join(' ')}</div>
      <div class="puzzle-actions">
        <button class="btn" id="opening-prev" ${step.ply === 0 ? 'disabled' : ''}>${esc(L('prevMove'))}</button>
        <button class="btn primary" id="opening-next" ${step.complete ? 'disabled' : ''}>
          ${esc(L('nextMove'))}${step.nextMoveSan ? ` <span dir="ltr">${esc(step.nextMoveSan)}</span>` : ''}
        </button>
      </div>
    </div>
    <div class="academy-grid">
      ${listHtml(L('plansWhite'), lesson.plansWhiteAr)}
      ${listHtml(L('plansBlack'), lesson.plansBlackAr)}
      ${listHtml(L('commonMistakes'), lesson.commonMistakesAr)}
    </div>
    <div class="opening-detail">
      <h3>${esc(L('recap'))}</h3>
      <p dir="auto">${esc(lesson.recapAr)}</p>
    </div>
  </div>`;
  body.querySelector('#learn-back')?.addEventListener('click', () => {
    learnView = 'home';
    renderTab();
  });
  body.querySelector('#opening-prev')?.addEventListener('click', () => {
    if (openingLesson && openingState) {
      openingState = mod.openingPrev(openingLesson, openingState);
      renderTab();
    }
  });
  body.querySelector('#opening-next')?.addEventListener('click', () => {
    if (openingLesson && openingState) {
      openingState = mod.openingNext(openingLesson, openingState);
      playSound('move');
      renderTab();
    }
  });
}

function renderLearnTab(body: HTMLElement): void {
  const mod = academyMod;
  if (!mod) {
    body.innerHTML = `<div class="academy"><div class="note" role="status">
      ${esc(academyError ? L('academyError') : L('academyLoading'))}
      ${academyError ? `<button class="btn small" id="academy-retry">${esc(L('onlineRefresh'))}</button>` : ''}
    </div></div>`;
    body.querySelector('#academy-retry')?.addEventListener('click', () => {
      academyError = false;
      void loadAcademy();
      renderTab();
    });
    void loadAcademy();
    return;
  }
  if (learnView === 'puzzle' && puzzleSession) { renderPuzzleView(mod, body); return; }
  if (learnView === 'opening' && openingLesson) { renderOpeningView(mod, body); return; }

  const progress = academyProgress ?? mod.emptyProgress();
  const band = learnBand ?? mod.ratingBand(myOverallRating());
  const daily = dailyPuzzle(mod);
  const themes = mod.academyThemes();
  body.innerHTML = `
  <div class="academy">
    <div class="academy-head">
      <h2>${esc(L('learn'))}</h2>
      <p>${esc(L('learnNote'))}</p>
    </div>
    <div class="academy-card">
      <h3>${esc(L('academyProgress'))}</h3>
      <div class="home-stats">
        <div><strong>${fmtNum(progress.attempted)}</strong><span>${esc(L('attempted'))}</span></div>
        <div><strong>${fmtNum(progress.solved)}</strong><span>${esc(L('solvedCount'))}</span></div>
        <div><strong>${fmtNum(mod.accuracyPercent(progress))}%</strong><span>${esc(L('accuracy'))}</span></div>
        <div><strong>${fmtNum(academySolvedIds.size)}</strong><span>${esc(L('puzzles'))}</span></div>
      </div>
    </div>
    ${daily ? `
    <div class="puzzle-card">
      <h3>${esc(L('dailyPuzzle'))}</h3>
      <p>${esc(L('dailyPuzzleDesc'))}</p>
      <div class="puzzle-meta">
        <span>${esc(L('puzzleRating'))}: ${fmtNum(daily.rating)}</span>
        <span>${esc(themeLabel(mod, mod.primaryTheme(daily)))}</span>
        ${academySolvedIds.has(daily.id) ? `<span>✓ ${esc(L('solvedCount'))}</span>` : ''}
      </div>
      <div class="academy-actions">
        <button class="btn primary" id="daily-puzzle">${esc(L('startPuzzle'))}</button>
      </div>
    </div>` : ''}
    <div class="academy-card">
      <h3>${esc(L('puzzles'))}</h3>
      <div class="field"><label for="learn-band">${esc(L('puzzleBand'))}</label>
        <select id="learn-band">
          ${mod.RATING_BANDS.map((b) =>
            `<option value="${b}" ${b === band ? 'selected' : ''}>${esc(bandLabel(mod, b))}</option>`).join('')}
        </select>
      </div>
      <div class="field"><label for="learn-theme">${esc(L('puzzleTheme'))}</label>
        <select id="learn-theme">
          <option value="all" ${learnTheme === 'all' ? 'selected' : ''}>${esc(L('puzzleThemeAll'))}</option>
          ${themes.map(({ theme, count }) =>
            `<option value="${esc(theme)}" ${theme === learnTheme ? 'selected' : ''}>${esc(themeLabel(mod, theme))} (${fmtNum(count)})</option>`).join('')}
        </select>
      </div>
      <div class="academy-actions">
        <button class="btn primary" id="learn-start-puzzle">${esc(L('startPuzzle'))}</button>
      </div>
    </div>
    <div class="academy-head"><h3>${esc(L('openings'))}</h3></div>
    <div class="opening-list">
      ${mod.OPENING_LESSONS.map((lesson) => `
      <button class="opening-item" data-opening="${esc(lesson.id)}">
        <span class="opening-name" dir="auto">${esc(settings.lang === 'ar' ? lesson.nameAr : lesson.nameEn)}</span>
        <span class="opening-meta" dir="ltr">${esc(lesson.eco)} · ${lesson.moves.length}</span>
      </button>`).join('')}
    </div>
  </div>`;

  body.querySelector('#daily-puzzle')?.addEventListener('click', () => {
    if (daily) startPuzzle(mod, daily);
  });
  body.querySelector<HTMLSelectElement>('#learn-band')?.addEventListener('change', (e) => {
    learnBand = (e.target as HTMLSelectElement).value;
  });
  body.querySelector<HTMLSelectElement>('#learn-theme')?.addEventListener('change', (e) => {
    learnTheme = (e.target as HTMLSelectElement).value;
  });
  body.querySelector('#learn-start-puzzle')?.addEventListener('click', () => {
    const chosenBand = (body.querySelector<HTMLSelectElement>('#learn-band')?.value ?? band) as PuzzleT['band'];
    learnBand = chosenBand;
    let pool = mod.puzzlesByBand(chosenBand)
      .filter((p) => learnTheme === 'all' || p.themes.includes(learnTheme));
    let next = pickPuzzle(mod, pool);
    if (!next) {
      pool = learnTheme === 'all' ? [...mod.ACADEMY_PUZZLES] : mod.puzzlesByTheme(learnTheme);
      next = pickPuzzle(mod, pool);
    }
    if (next) startPuzzle(mod, next);
  });
  body.querySelectorAll<HTMLButtonElement>('[data-opening]').forEach((b) => {
    b.addEventListener('click', () => {
      const lesson = mod.getOpeningById(b.dataset.opening ?? '');
      if (!lesson) return;
      openingLesson = lesson;
      openingState = mod.createOpeningState(lesson);
      learnView = 'opening';
      renderTab();
    });
  });
}

function tableStatusLabel(status: TableStatus): string {
  switch (status) {
    case 'joinable': return L('tableStatusJoinable');
    case 'spectatable': return L('tableStatusSpectatable');
    case 'full': return L('onlineFull');
    case 'playing': return L('playingNow');
    case 'finished': return L('onlineFinished');
    default: return L('tableStatusWaiting');
  }
}

/** Create-table modal: TC preset, rated/casual, visibility, seat. */
function openCreateTableModal(): void {
  document.querySelector('.create-modal-back')?.remove();
  const form = { ...tableForm };
  const back = document.createElement('div');
  back.className = 'modal-back create-modal-back';
  document.body.appendChild(back);
  const close = (): void => back.remove();
  const render = (error = ''): void => {
    const preset = TC_PRESETS[form.tcIndex];
    back.innerHTML = `
    <div class="create-modal" role="dialog" aria-modal="true" aria-label="${esc(L('createTableTitle'))}">
      <h2>${esc(L('createTableTitle'))}</h2>
      <form class="create-form" id="create-table-form">
        <label for="create-tc">${esc(L('timeControl'))}
          <select id="create-tc">
            ${TC_PRESETS.map((tc, i) =>
              `<option value="${i}" ${i === form.tcIndex ? 'selected' : ''}>${esc(tcLabel(tc))}${tc.increment ? ` (${tc.increment} ${esc(L('increment'))})` : ''}</option>`).join('')}
          </select>
        </label>
        <div class="field"><label>${esc(L('onlineRated'))} / ${esc(L('onlineCasual'))}</label>
          ${segButtons('create-rated', [
            { value: 'rated', label: L('onlineRated') },
            { value: 'casual', label: L('onlineCasual') },
          ], form.rated ? 'rated' : 'casual')}
          <p class="field-note">${esc(preset.minutes === null ? L('createErrRatedUntimed') : L('onlineRatedNote'))}</p>
        </div>
        <div class="field"><label>${esc(L('onlineVisibility'))}</label>
          ${segButtons('create-visibility', [
            { value: 'public', label: L('onlinePublic') },
            { value: 'private', label: L('onlinePrivate') },
          ], form.visibility)}
        </div>
        <div class="field"><label>${esc(L('onlineColour'))}</label>
          ${segButtons('create-seat', [
            { value: 'white', label: L('white') },
            { value: 'black', label: L('black') },
            { value: 'random', label: L('random') },
          ], form.seat)}
        </div>
        ${error ? `<p class="field-note" role="alert">${esc(error)}</p>` : ''}
        <div class="create-actions row">
          <button type="submit" class="btn primary" ${tablesUi.busy ? 'disabled' : ''}>${esc(L('onlineCreate'))}</button>
          <button type="button" class="btn" data-create-cancel>${esc(L('cancel'))}</button>
        </div>
      </form>
    </div>`;
    back.querySelector<HTMLSelectElement>('#create-tc')?.addEventListener('change', (e) => {
      form.tcIndex = Number((e.target as HTMLSelectElement).value);
      if (TC_PRESETS[form.tcIndex].minutes === null) form.rated = false;
      render();
    });
    back.querySelectorAll<HTMLButtonElement>('[data-seg]').forEach((b) => {
      b.addEventListener('click', () => {
        const value = b.dataset.value as string;
        if (b.dataset.seg === 'create-rated') form.rated = value === 'rated';
        else if (b.dataset.seg === 'create-visibility') form.visibility = value as 'public' | 'private';
        else if (b.dataset.seg === 'create-seat') form.seat = value as SeatColor | 'random';
        else return;
        render();
      });
    });
    back.querySelector('[data-create-cancel]')?.addEventListener('click', close);
    back.querySelector<HTMLFormElement>('#create-table-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const tc = TC_PRESETS[form.tcIndex];
      const validation = validateCreateTable({
        initialMs: tc.minutes === null ? null : tc.minutes * 60_000,
        incrementMs: tc.increment * 1000,
        rated: form.rated,
        visibility: form.visibility,
        seat: form.seat,
      });
      if (!validation.ok) {
        render(validation.errors.some((x) => x.code === 'rated_requires_timed')
          ? L('createErrRatedUntimed')
          : L('createErrGeneric'));
        return;
      }
      Object.assign(tableForm, form);
      close();
      void createOnlineTable(validation.value);
    });
  };
  back.addEventListener('click', (e) => { if (e.target === back) close(); });
  render();
}

function renderTablesTab(body: HTMLElement): void {
  const seatName = (v: unknown): string => {
    if (v && typeof v === 'object' && 'name' in (v as Record<string, unknown>)) {
      return String((v as Record<string, unknown>).name);
    }
    return '';
  };
  const currentTableHtml = isOnline() && online ? `
    <article class="table-card current-table">
      <div class="tname">${esc(L('tables'))} · <span dir="ltr">${esc(online.code)}</span>
        <span class="badge">${esc(tableStatusLabel(onlinePlaying() ? 'playing' : 'waiting'))}</span>
        <span class="badge ${online.table?.rated ? 'rated' : ''}">${esc(online.table?.rated ? L('onlineRated') : L('onlineCasual'))}</span>
      </div>
      ${inviteBoxHtml(online.code)}
      <button class="btn small" id="btn-leave-table">${esc(L('onlineLeave'))}</button>
    </article>` : '';
  let listHtml = '';
  if (tablesUi.status === 'loading' || tablesUi.status === 'idle') {
    listHtml = `<div class="note" role="status">${esc(L('onlineLoading'))}</div>`;
  } else if (tablesUi.status === 'offline' || tablesUi.status === 'error') {
    listHtml = `<div class="note online-offline-note">
      <strong>${esc(L('onlineOffline'))}</strong>
      <p>${esc(L('onlineOfflineNote'))}</p>
      <button class="btn primary small" id="btn-offline-bot">${esc(L('modeBot'))}</button>
    </div>`;
  } else {
    const recommended = recommendTables(tablesUi.list, myOverallRating(), {
      excludeCodes: online ? [online.code] : [],
    });
    if (recommended.length === 0) {
      listHtml = `<div class="note">${esc(L('onlineEmpty'))}</div>`;
    } else {
      listHtml = recommended.map(({ table: tb, status }) => {
        const seatsLine = [
          seatName(tb.seats?.white) || (tb.seats?.white ? '♔' : '♔ ·'),
          seatName(tb.seats?.black) || (tb.seats?.black ? '♚' : '♚ ·'),
        ].join('  ×  ');
        return `
      <article class="table-card">
        <div class="tname table-host">${defaultAvatarHtml()}
          <span dir="auto">${esc(tb.host?.name ?? L('host'))}</span>${flagHtml(tb.host?.country ?? '', settings.lang)}
          <span class="badge ${status.status === 'spectatable' || status.status === 'playing' ? 'playing' : ''}">${esc(tableStatusLabel(status.status))}</span>
          <span class="badge ${tb.rated ? 'rated' : ''}">${esc(tb.rated ? L('onlineRated') : L('onlineCasual'))}</span>
        </div>
        <div class="meta">
          <span>${esc(L('ratingOverall'))}: ${fmtNum(tb.host?.rating ?? 1500)}</span>
          <span dir="ltr">${esc(tcFromMs(tb.timeControl?.initialMs ?? 0, tb.timeControl?.incrementMs ?? 0))}</span>
          <span class="table-seats" dir="auto">${esc(seatsLine)}</span>
          <span>${fmtNum(tb.spectators ?? 0)} ${esc(L('spectators'))}</span>
          <span dir="ltr">${esc(tb.code)}</span>
        </div>
        <div class="table-actions">
          ${status.canJoin
            ? `<button class="btn primary small join-btn" data-join="${esc(tb.code)}">${esc(L('sitAndPlay'))}</button>`
            : status.canSpectate
              ? `<button class="btn primary small join-btn" data-spectate="${esc(tb.code)}">${esc(L('onlineSpectate'))}</button>`
              : `<span class="badge">${esc(tableStatusLabel(status.status))}</span>`}
          ${status.canJoin
            ? `<button class="btn small" data-spectate="${esc(tb.code)}">${esc(L('onlineSpectate'))}</button>` : ''}
        </div>
      </article>`;
      }).join('');
    }
  }
  body.innerHTML = `
    <div class="tables-lobby">
    ${currentTableHtml}
    <button class="btn primary play-now" id="btn-create-table" ${tablesUi.busy ? 'disabled' : ''}>${esc(L('createTable'))}</button>
    <div class="field"><label for="join-code">${esc(L('onlineJoinCode'))}</label>
      <div class="chat-row">
        <input type="text" id="join-code" dir="ltr" maxlength="32" autocomplete="off"
               placeholder="${esc(L('onlineJoinCodePlaceholder'))}" value="${esc(joinCodeDraft)}">
        <button class="btn primary" id="btn-join-code">${esc(L('onlineJoin'))}</button>
      </div>
    </div>
    <div class="tables-head">
      <h3>${esc(L('recommendedTables'))}</h3>
      <button class="btn small" id="btn-refresh-tables">${esc(L('onlineRefresh'))}</button>
    </div>
    ${listHtml}
    </div>`;
  body.querySelector('#btn-create-table')?.addEventListener('click', () => openCreateTableModal());
  body.querySelector('#btn-refresh-tables')?.addEventListener('click', () => void fetchTables(true));
  body.querySelector('#btn-leave-table')?.addEventListener('click', () => leaveOnlineTable(true));
  body.querySelector('#btn-offline-bot')?.addEventListener('click', () => {
    settings.mode = 'bot';
    saveSettings();
    startGame();
    showGame();
  });
  const codeInput = body.querySelector<HTMLInputElement>('#join-code');
  codeInput?.addEventListener('input', () => { joinCodeDraft = codeInput.value; });
  const joinByCode = (): void => {
    const code = (codeInput?.value ?? '').trim();
    if (code) void joinOnlineTable(code, 'auto');
  };
  body.querySelector('#btn-join-code')?.addEventListener('click', joinByCode);
  codeInput?.addEventListener('keydown', (e) => { if (e.key === 'Enter') joinByCode(); });
  body.querySelectorAll<HTMLButtonElement>('[data-join]').forEach((b) => {
    b.addEventListener('click', () => void joinOnlineTable(b.dataset.join ?? '', 'auto'));
  });
  body.querySelectorAll<HTMLButtonElement>('[data-spectate]').forEach((b) => {
    b.addEventListener('click', () => void joinOnlineTable(b.dataset.spectate ?? '', 'spectator'));
  });
  body.querySelectorAll<HTMLElement>('[data-banner]').forEach((el) => {
    el.addEventListener('click', () => {
      if (!online) return;
      if (el.dataset.banner === 'copy') {
        void navigator.clipboard?.writeText(inviteShareText(online.code))
          .then(() => toast(L('onlineLinkCopied')))
          .catch(() => toast(L('shareFailed')));
      } else if (el.dataset.banner === 'copy-code') {
        void navigator.clipboard?.writeText(online.code)
          .then(() => toast(L('codeCopied')))
          .catch(() => toast(L('shareFailed')));
      } else if (el.dataset.banner === 'share') void shareInviteCode(online.code);
    });
  });
  // Real list only — fetched on entering the tab, never faked.
  void fetchTables();
}

const isPhone = (): boolean => window.innerWidth <= 640;

/* App shell views (v4): home is the front door; the game screen is its
   own clean view; chat is a full-height sheet over the game. */
function syncView(): void {
  document.body.dataset.view = activeTab;
  document.body.classList.toggle('sheet-open', activeTab === 'chat');
  document.querySelectorAll('[data-tab]').forEach((x) => {
    const el = x as HTMLElement;
    el.classList.toggle('active', el.dataset.tab === activeTab);
    el.setAttribute('aria-current', String(el.dataset.tab === activeTab));
  });
}
const sectionScroll = new Map<Tab, number>();
function enterTransition(): void {
  const target = activeTab === 'game'
    ? document.querySelector<HTMLElement>('.board-col')
    : document.querySelector<HTMLElement>('#tab-body');
  if (!target) return;
  target.classList.remove('view-enter');
  void target.offsetWidth; // restart the animation cleanly
  target.classList.add('view-enter');
}
/* ---- navigation (history stack) + install prompt ----
   navigation.ts owns the browser-history bookkeeping; applyView() is
   the only place that switches the visible view, and it never pushes.
   goTab/showGame push an entry and onNavigate applies it, so Back
   walks chat -> game -> previous section instead of leaving the app.
   Note: navigation.ts NavView has no 'learn' yet (owned elsewhere);
   the learn entry is cast through — it works in-stack and in the URL
   (?tab=learn), only a popstate landing exactly on learn degrades to
   the previous section until 'learn' is added to NavView. */
let nav: NavigationStack | null = null;
let allowLeaveOnce = false;
let leaveModalOpen = false;

function entryForTab(tab: Tab): NavEntry {
  const view = tab as NavEntry['view'];
  return tab === 'game' || tab === 'chat'
    ? { view, tableCode: online?.code ?? null }
    : { view, tableCode: null };
}

function leaveContext() {
  return {
    gameActive: isOnline() ? onlinePlaying() : game.history().length > 0,
    gameOver,
    isSeated: isOnline() ? mySeatColor() !== null : true,
    isOnline: isOnline(),
    movesPlayed: game.history().length,
  };
}

function needsLeaveConfirm(target: Tab): boolean {
  if (activeTab !== 'game' && activeTab !== 'chat') return false;
  return shouldConfirmLeaveGame(entryForTab(activeTab), entryForTab(target), leaveContext()).confirm;
}

/** Actually abandon the current game (online table left properly). */
function abandonCurrentGame(): void {
  if (isOnline() && online) leaveOnlineTable(true);
}

function applyView(tab: Tab): void {
  if (tab === 'game') {
    sectionScroll.set(activeTab, window.scrollY);
    activeTab = 'game';
    syncView();
    setZen(settings.focus);
    window.scrollTo({ top: 0 });
    enterTransition();
    return;
  }
  if (tab === activeTab && tab !== 'chat') { renderTab(); return; }
  sectionScroll.set(activeTab, window.scrollY);
  activeTab = tab;
  setZen(false);
  syncView();
  renderTab();
  enterTransition();
  const restore = tab === 'chat' ? 0 : (sectionScroll.get(tab) ?? 0);
  window.requestAnimationFrame(() => window.scrollTo({ top: restore }));
  if (tab === 'chat') {
    window.setTimeout(() => document.querySelector<HTMLInputElement>('#chat-input')?.focus(), 60);
  }
}

function navigateTo(tab: Tab): void {
  if (tab === activeTab && tab !== 'chat') return;
  if (needsLeaveConfirm(tab)) {
    if (leaveModalOpen) return;
    leaveModalOpen = true;
    void confirmModal(L('leaveGameConfirm'), L('leaveGame'), L('stayInGame')).then((ok) => {
      leaveModalOpen = false;
      if (!ok) return;
      abandonCurrentGame();
      navigateTo(tab);
    });
    return;
  }
  if (!nav) { applyView(tab); return; }
  const pushed = nav.push(entryForTab(tab));
  if (!pushed) applyView(tab); // duplicate entry: still show the view
}

function showGame(): void {
  navigateTo('game');
}
/** Legacy name kept for call sites: returning to the board. */
function closeSheet(): void { showGame(); }

function goTab(tab: Tab): void {
  navigateTo(tab);
}

/**
 * Sync veto for Back/popstate (navigation.ts confirmLeave): returning
 * false consumes the Back and stays; we open the confirm modal and,
 * on yes, set the allow flag and go Back again for real.
 */
function confirmLeaveNav(from: NavEntry, to: NavEntry): boolean {
  if (allowLeaveOnce) { allowLeaveOnce = false; return true; }
  const decision = shouldConfirmLeaveGame(from, to, leaveContext());
  if (!decision.confirm) return true;
  if (!leaveModalOpen) {
    leaveModalOpen = true;
    void confirmModal(L('leaveGameConfirm'), L('leaveGame'), L('stayInGame')).then((ok) => {
      leaveModalOpen = false;
      if (!ok || !nav) return;
      abandonCurrentGame();
      allowLeaveOnce = true;
      if (!nav.back()) {
        // No stack entry behind us (e.g. vetoed popstate re-push was
        // consumed): fall back to applying the target section directly.
        allowLeaveOnce = false;
        applyView(to.view as Tab);
      }
    });
  }
  return false;
}

function initNavigation(): void {
  if (nav) return;
  let tableCode: string | null = null;
  try {
    tableCode = new URLSearchParams(window.location.search).get('table');
  } catch { /* ignore */ }
  nav = createNavigation(window, {
    initial: activeTab === 'game' || activeTab === 'chat'
      ? { view: activeTab, tableCode }
      : entryForTab(activeTab),
    onNavigate: (entry) => {
      const tab = entry.view as Tab;
      if (tab === 'game' && entry.tableCode && online?.code !== entry.tableCode) {
        // Back/forward to a table we are not seated at: rejoin it.
        void joinOnlineTable(entry.tableCode, 'auto');
        return;
      }
      applyView(tab);
    },
    confirmLeave: confirmLeaveNav,
  });
}

/* ---- install (mobile/tablet only, dismissal persisted) ---- */
const INSTALL_DISMISSED_KEY = 'keshat-install-dismissed-v1';
let installManager: InstallManager | null = null;

function installDismissedRecently(): boolean {
  try {
    const raw = localStorage.getItem(INSTALL_DISMISSED_KEY);
    const at = raw ? Number(raw) : NaN;
    return Number.isFinite(at) && Date.now() - at < 7 * 24 * 60 * 60 * 1000;
  } catch { return false; }
}
function persistInstallDismissal(): void {
  try { localStorage.setItem(INSTALL_DISMISSED_KEY, String(Date.now())); } catch { /* ignore */ }
}
function renderInstallButton(): void {
  const btn = document.querySelector<HTMLButtonElement>('#install-btn');
  if (!btn) return;
  const show = !!installManager
    && installManager.decision().show
    && !installManager.isInstalled()
    && !installDismissedRecently();
  btn.hidden = !show;
}
function initInstall(): void {
  if (installManager) { renderInstallButton(); return; }
  installManager = createInstallManager(window, { onChange: () => renderInstallButton() });
  renderInstallButton();
}
async function onInstallButton(): Promise<void> {
  if (!installManager) return;
  const decision = installManager.decision();
  if (decision.kind === 'native-prompt') {
    const result = await installManager.promptInstall();
    if (result === 'dismissed') persistInstallDismissal();
    renderInstallButton();
    return;
  }
  if (decision.kind === 'ios-guide') {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `
      <div class="modal" role="dialog" aria-modal="true" aria-label="${esc(L('installIosTitle'))}">
        <h2>${esc(L('installIosTitle'))}</h2>
        <p>${esc(L('installIosSteps'))}</p>
        <div class="row">
          <button class="btn primary" data-install-close>${esc(L('close'))}</button>
          <button class="btn" data-install-later>${esc(L('installLater'))}</button>
        </div>
      </div>`;
    document.body.appendChild(back);
    const done = (dismiss: boolean): void => {
      if (dismiss) {
        installManager?.dismiss();
        persistInstallDismissal();
      }
      back.remove();
      renderInstallButton();
    };
    back.querySelector('[data-install-close]')?.addEventListener('click', () => done(false));
    back.querySelector('[data-install-later]')?.addEventListener('click', () => done(true));
    back.addEventListener('click', (e) => { if (e.target === back) done(true); });
  }
}

function syncTabs(): void {
  syncView();
  renderTab();
}

/* chat + voice */
let micStream: MediaStream | null = null;
let micRaf = 0;

function pushChat(from: 'me' | 'them', name: string, text: string): void {
  chatMsgs.push({ from, name, text });
  const log = document.querySelector<HTMLElement>('#chat-log');
  if (log) {
    log.insertAdjacentHTML('beforeend',
      `<div class="msg ${from}"><span class="from">${esc(name)}</span>${esc(text)}</div>`);
    log.scrollTop = log.scrollHeight;
  }
}

function sendChat(text: string): void {
  const clean = text.trim();
  if (!clean) return;
  if (isOnline() && online) {
    const msg = clean.slice(0, 500);
    const clientMsgId = `cm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const entry: ChatMsg = {
      from: 'me', name: displayName(), text: msg,
      country: myCountry(), pending: true, clientMsgId,
    };
    onlineChat.push(entry);
    if (!online.conn?.isOpen) {
      entry.pending = false;
      entry.failed = true;
    } else {
      online.conn.send('chat', { text: msg, clientMsgId }, clientMsgId);
    }
    const log = document.querySelector<HTMLElement>('#chat-log[data-online="1"]');
    if (log) {
      log.insertAdjacentHTML('beforeend', chatMsgHtml(entry));
      hydrateFlags(log);
      bindChatRetryButtons(log);
      log.scrollTop = log.scrollHeight;
    }
    return;
  }
  pushChat('me', displayName(), clean.slice(0, 300));
  if (gameMode === 'bot' && Math.random() < 0.65) {
    window.setTimeout(() => {
      const replies = list(settings.lang, 'botReplies');
      pushChat('them', botDisplayName(), replies[Math.floor(Math.random() * replies.length)]);
    }, 800 + Math.random() * 900);
  }
}

function renderChatTab(body: HTMLElement): void {
  const onlineMode = isOnline() && !!online;
  if (!onlineMode && chatMsgs.length === 0) {
    chatMsgs.push({ from: 'them', name: botDisplayName(), text: L('welcomeChat') });
  }
  const oppId = onlineMode ? opponentOnlineId() : null;
  const oppMuted = oppId ? mutedPlayers.has(oppId) : false;
  const rawMsgs = onlineMode ? onlineChat : chatMsgs;
  const msgs = onlineMode
    ? rawMsgs.filter((m) => m.from === 'me' || !m.senderId || !mutedPlayers.has(m.senderId))
    : rawMsgs;
  body.innerHTML = `
    <div class="chat-wrap">
      <div class="chat-log" id="chat-log" role="log" aria-live="polite" ${onlineMode ? 'data-online="1"' : ''}>
        ${msgs.length === 0
          ? `<div class="empty">${esc(L('onlineChatEmpty'))}</div>`
          : msgs.map((m) => chatMsgHtml(m)).join('')}
      </div>
      <div class="phrases" aria-label="${esc(L('quickPhrases'))}">
        ${list(settings.lang, 'phrases').map((ph) => `<button class="btn" data-phrase="${esc(ph)}">${esc(ph)}</button>`).join('')}
      </div>
      <div class="chat-row">
        <input type="text" id="chat-input" maxlength="${onlineMode ? 500 : 300}" dir="auto"
               placeholder="${esc(L('chatPlaceholder'))}" aria-label="${esc(L('chatPlaceholder'))}"
               autocomplete="off" enterkeyhint="send" value="${esc(chatDraft)}">
        <button class="btn primary" id="chat-send">${esc(L('send'))}</button>
      </div>
      ${onlineMode
        ? `<p class="field-note" id="voice-status" role="status">${esc(voiceStatusText())}</p>
           ${oppId ? `<div class="chat-mod-row">
             <button class="btn small" id="btn-mute-opp">${esc(oppMuted ? L('unmutePlayer') : L('mutePlayer'))}</button>
             <button class="btn small danger" id="btn-report-opp">${esc(L('reportPlayer'))}</button>
           </div>` : ''}`
        : `<button class="btn small" id="btn-mic">${esc(micStream ? L('micStop') : L('micTest'))}</button>
           <div class="mic-meter" ${micStream ? '' : 'hidden'}><i id="mic-level"></i></div>`}
    </div>`;

  const log = body.querySelector<HTMLElement>('#chat-log');
  if (log) { log.scrollTop = log.scrollHeight; bindChatRetryButtons(log); }
  const input = body.querySelector<HTMLInputElement>('#chat-input');
  input?.addEventListener('input', () => { chatDraft = input.value; });
  const dismissKeyboard = (): void => {
    // Abdulrahman: after sending, the keyboard goes down by itself.
    if (window.matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window) {
      input?.blur();
    }
  };
  const send = (): void => {
    if (input && input.value.trim()) {
      sendChat(input.value);
      input.value = '';
      chatDraft = '';
      dismissKeyboard();
      const lg = body.querySelector<HTMLElement>('#chat-log');
      if (lg) lg.scrollTop = lg.scrollHeight;
    }
  };
  body.querySelector('#chat-send')?.addEventListener('click', send);
  input?.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
  body.querySelectorAll<HTMLButtonElement>('[data-phrase]').forEach((b) => {
    b.addEventListener('click', () => {
      sendChat(b.dataset.phrase ?? '');
      dismissKeyboard();
    });
  });
  body.querySelector('#btn-mic')?.addEventListener('click', () => void toggleMic());
  body.querySelector('#btn-mute-opp')?.addEventListener('click', () => {
    if (!oppId) return;
    if (mutedPlayers.has(oppId)) {
      mutedPlayers.delete(oppId);
      toast(L('playerUnmuted'));
    } else {
      mutedPlayers.add(oppId);
      toast(L('playerMuted'));
    }
    saveMutedPlayers();
    renderChatTab(body);
  });
  body.querySelector('#btn-report-opp')?.addEventListener('click', () => {
    if (!oppId || !online) return;
    const recent = [...onlineChat].reverse().find((m) => m.senderId === oppId)?.text ?? '';
    void submitReport({
      reportedId: oppId,
      tableCode: online.code,
      category: 'abuse',
      detail: recent ? recent.slice(0, 400) : 'Reported from table chat',
    })
      .then(() => toast(L('reportSent')))
      .catch(() => toast(L('reportFailed')));
  });
}

async function toggleMic(): Promise<void> {
  if (micStream) {
    stopMic();
    renderTab();
    return;
  }
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    toast(L('micDenied'));
    return;
  }
  renderTab();
  const ac = new AudioContext();
  const source = ac.createMediaStreamSource(micStream);
  const analyser = ac.createAnalyser();
  analyser.fftSize = 512;
  source.connect(analyser);
  const data = new Uint8Array(analyser.frequencyBinCount);
  const tick = (): void => {
    if (!micStream) { void ac.close(); return; }
    analyser.getByteTimeDomainData(data);
    let peak = 0;
    for (const v of data) peak = Math.max(peak, Math.abs(v - 128) / 128);
    const bar = document.querySelector<HTMLElement>('#mic-level');
    if (bar) bar.style.width = `${Math.min(100, Math.round(peak * 160))}%`;
    micRaf = requestAnimationFrame(tick);
  };
  tick();
}
function stopMic(): void {
  cancelAnimationFrame(micRaf);
  micStream?.getTracks().forEach((tr) => tr.stop());
  micStream = null;
}

/* profile */
function renderProfileTab(body: HTMLElement): void {
  const p = profile;
  if (!p) { body.innerHTML = '<div class="note">…</div>'; return; }
  const ou0 = storedUser();
  const totals = ou0 && typeof ou0.overallGames === 'number' && ou0.overallGames > 0
    ? {
      games: ou0.overallGames, wins: ou0.overallWins ?? 0,
      draws: ou0.overallDraws ?? 0, losses: ou0.overallLosses ?? 0,
    }
    : {
      games: p.overall.games, wins: p.overall.wins,
      draws: p.overall.draws, losses: p.overall.losses,
    };
  const expLabel = p.experience
    ? L(p.experience === 'beginner' ? 'expBeginner' : p.experience === 'intermediate' ? 'expIntermediate' : 'expAdvanced')
    : '';
  const resultLabel = (r: GameResult): string =>
    r === 'win' ? L('resultWin') : r === 'loss' ? L('resultLoss') : L('resultDraw');
  body.innerHTML = `
    <div class="profile-head">
      <div class="big-avatar" aria-hidden="true">${myAvatarHtml()}</div>
      <div>
        <h2 dir="auto">${esc(displayName())} ${flagHtml(myCountry(), settings.lang)}</h2>
        <div class="profile-meta">${esc(L('ratingOverall'))} ${fmtNum(myOverallRating())}${expLabel ? ` · ${esc(expLabel)}` : ''}</div>
        <div class="profile-meta">${totals.games} ${esc(L('games'))} · ${totals.wins} ${esc(L('wins'))} · ${totals.draws} ${esc(L('draws'))} · ${totals.losses} ${esc(L('losses'))}</div>
      </div>
    </div>
    <div class="note">${esc(L('profileHonest'))}</div>
    <button class="btn google-btn" id="btn-google">
      <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg>
      ${esc(L('googleSignIn'))}
    </button>
    ${storedToken() ? `<button class="btn small danger" id="btn-logout-online">${esc(L('signOutOnline'))}</button>` : ''}
    <div class="field"><label for="name-input">${esc(L('yourName'))}</label>
      <div class="chat-row">
        <input type="text" id="name-input" dir="auto" maxlength="40" value="${esc(p.name)}" placeholder="${esc(L('guest'))}">
        <button class="btn primary" id="btn-save-name">${esc(L('save'))}</button>
      </div>
    </div>
    <div class="field"><label>${esc(L('yourFlag'))} ${flagHtml(myCountry(), settings.lang)}</label>
      <p class="field-note">${esc(L('flagAutoNote'))}</p>
    </div>
    <div class="online-rating-card">
      <div class="or-meta">
        <span class="or-label">${esc(L('ratingOverall'))}</span>
        <span class="or-sub">${esc(ou0 ? L('serverBadge') : L('localBadge'))}${totals.games ? ` · ${fmtNum(totals.games)} ${esc(L('games'))} · ${totals.wins}/${totals.draws}/${totals.losses}` : ''}</span>
      </div>
      <span class="or-value">${fmtNum(myOverallRating())}</span>
    </div>
    <div>
      <h3>${esc(L('history'))} <span class="rating-tag">(${esc(L('localBadge'))})</span></h3>
      ${p.history.length === 0
        ? `<div class="note">${esc(L('historyEmpty'))}</div>`
        : p.history.slice(0, 20).map((h) => `
          <div class="history-row">
            <span class="res ${h.result}">${esc(resultLabel(h.result))}</span>
            <span>${esc(L('vs'))} ${esc(h.opponent)}</span>
            <span dir="ltr">${esc(h.timeControl)}</span>
            <span>${h.moves} ${esc(L('movesCount'))}</span>
            <span>${esc(L('eloLabel'))} ${fmtNum(h.ratingBefore)} ← ${fmtNum(h.ratingAfter)}</span>
            <span class="when">${esc(new Date(h.date).toLocaleDateString(settings.lang === 'ar' ? 'ar' : 'en'))}</span>
          </div>`).join('')}
    </div>
    ${storedToken() ? `<div id="server-games-box"><h3>${esc(L('serverGamesTitle'))} <span class="rating-tag">(${esc(L('serverBadge'))})</span></h3><div id="server-games-list" class="note">…</div></div>` : ''}`;

  body.querySelector('#btn-google')?.addEventListener('click', () => void triggerProfileGoogleSignIn());
  body.querySelector('#btn-logout-online')?.addEventListener('click', () => {
    void logout().then(() => {
      toast(L('signedOutOnline'));
      renderTab();
    });
  });
  const serverList = body.querySelector<HTMLElement>('#server-games-list');
  if (serverList && storedToken()) {
    void listServerGames(15, 0)
      .then((games: ServerGameRecord[]) => {
        if (!serverList.isConnected) return;
        if (games.length === 0) {
          serverList.textContent = L('historyEmpty');
          return;
        }
        serverList.className = '';
        serverList.innerHTML = games.map((g) => `
          <div class="history-row">
            <span dir="ltr">${esc(g.result)}</span>
            <span>${esc(g.reason)}</span>
            <span dir="ltr">${g.initialMs ? `${Math.round(g.initialMs / 60000)}+${Math.round(g.incrementMs / 1000)}` : '∞'}</span>
            <span>${g.plyCount}</span>
            <button class="btn small" data-copy-pgn="${esc(g.id)}">${esc(L('copyPgn'))}</button>
          </div>`).join('');
        serverList.querySelectorAll<HTMLButtonElement>('[data-copy-pgn]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const game = games.find((x) => x.id === btn.dataset.copyPgn);
            if (!game?.pgn) return;
            void navigator.clipboard?.writeText(game.pgn)
              .then(() => toast(L('pgnCopied')))
              .catch(() => toast(game.pgn.slice(0, 120)));
          });
        });
      })
      .catch(() => {
        if (serverList.isConnected) serverList.textContent = L('historyEmpty');
      });
  }
  body.querySelector('#btn-save-name')?.addEventListener('click', () => {
    const input = body.querySelector<HTMLInputElement>('#name-input');
    void store.updateName(input?.value ?? '').then((updated) => {
      profile = updated;
      syncProfileIfGuest(updated.name);
      toast(L('saved'));
      renderBars();
      renderTab();
    });
  });
}
function renderTab(): void {
  const body = document.querySelector<HTMLElement>('#tab-body');
  if (!body) return;
  const sheetTitle = document.querySelector<HTMLElement>('#sheet-title');
  if (sheetTitle) sheetTitle.textContent = activeTab === 'game' ? '' : L(activeTab as 'home' | 'play' | 'learn' | 'tables' | 'settings' | 'chat');
  if (activeTab !== 'chat' && micStream) stopMic();
  if (activeTab === 'home') renderHomeTab(body);
  else if (activeTab === 'play') renderPlayTab(body);
  else if (activeTab === 'learn') renderLearnTab(body);
  else if (activeTab === 'tables') renderTablesTab(body);
  else if (activeTab === 'chat') renderChatTab(body);
  else if (activeTab === 'settings') renderSettingsTab(body);
  hydrateFlags(body);
}

/* ---------------- init ---------------- */
function seedQaHome(): void {
  if (!profile) return;
  profile.name = 'عبدالرحمن';
  profile.overall = { rating: 1210, games: 42, wins: 24, losses: 15, draws: 3 };
  profile.ratings.blitz = { rating: 1210, games: 42, wins: 24, losses: 15, draws: 3 };
  profile.history = [
    { date: new Date().toISOString(), opponent: 'Garik77776', result: 'win', timeControl: '1+1', category: 'bullet', moves: 25, ratingBefore: 1196, ratingAfter: 1210 },
    { date: new Date(Date.now() - 86400000).toISOString(), opponent: 'حاسوب كشات', result: 'loss', timeControl: '5+0', category: 'blitz', moves: 38, ratingBefore: 1218, ratingAfter: 1204 },
    { date: new Date(Date.now() - 172800000).toISOString(), opponent: 'أحمد', result: 'draw', timeControl: '10+0', category: 'rapid', moves: 44, ratingBefore: 1204, ratingAfter: 1204 },
    { date: new Date(Date.now() - 259200000).toISOString(), opponent: 'سارة', result: 'win', timeControl: '3+2', category: 'blitz', moves: 31, ratingBefore: 1188, ratingAfter: 1204 },
  ];
  renderBars();
  renderTab();
}

function seedQaPosition(kind: string): void {
  const lines: Record<string, string> = {
    mid: 'e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6 Nxe5 Qd4 Nf3 Qxe4+ Qe2 Qxe2+ Kxe2 Bd6 d4 Ne7 Nc3 O-O Bg5 f6 Bh4 Ng6 Bg3 Bxg3 hxg3 Re8+ Kd3 c5 dxc5 Bg4',
    win: 'e4 e5 Bc4 Nc6 Qh5 Nf6 Qxf7#',
  };
  const line = lines[kind];
  if (!line) return;
  if (botTimer) { window.clearTimeout(botTimer); botTimer = null; }
  let last: Move | null = null;
  for (const san of line.split(' ')) last = game.move(san);
  if (last) lastMove = { from: last.from, to: last.to };
  if (clocks) {
    clocks = kind === 'mid' ? { w: 18_400, b: 84_000 } : { w: 212_000, b: 196_000 };
    clockStarted = true;
    lastTickAt = performance.now();
  }
  renderBoard(true);
  renderAll();
  if (kind === 'win') checkGameEnd();
}

async function init(): Promise<void> {
  setSoundEnabled(settings.sound);
  setSoundVolume(settings.soundVolume);
  // Unlock WebAudio cleanly on first real gesture (never autoplays on launch).
  const onGesture = (): void => unlockAudio();
  document.addEventListener('pointerdown', onGesture, { once: true, passive: true });
  document.addEventListener('keydown', onGesture, { once: true, passive: true });

  profile = await store.getProfile();
  buildApp();
  startGame();
  initNavigation();
  initInstall();

  const isReturning = hasCompletedOnboarding()
    || Boolean(storedToken())
    || Boolean(profile?.name?.trim())
    || Boolean(profile && profile.history.length > 0);

  try {
    const params = new URLSearchParams(window.location.search);
    const tableCode = params.get('table');
    if (tableCode && /^[A-Za-z0-9_-]{2,32}$/.test(tableCode)) {
      // Invite link: prioritize joining the table. Ask only for a quick
      // display name if this visitor is brand new (never force Google).
      if (!isReturning) await promptInviteGuestName();
      void joinOnlineTable(tableCode, 'auto');
    } else {
      const qa = params.get('qa');
      if (qa === 'home') seedQaHome();
      else if (qa === 'chat') {
        chatMsgs.push(
          { from: 'them', name: 'أحمد', text: 'السلام عليكم، لعبة موفقة!' },
          { from: 'me', name: displayName(), text: 'وعليكم السلام، يلا بينا' },
          { from: 'them', name: 'أحمد', text: 'نقلة جميلة! ما شفتها جاية' },
          { from: 'me', name: displayName(), text: 'هههه شاي ولا قهوة؟' },
        );
        goTab('chat');
      } else if (qa === 'takeback') {
        seedQaPosition('mid');
        void confirmModal(L('takebackAsk'), L('allow'), L('refuse'));
      } else if (qa) {
        seedQaPosition(qa);
      } else if (!isReturning) {
        showOnboardingModal();
      }
    }
  } catch { /* no URL access */ }
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    try {
      await navigator.serviceWorker.register('/sw.js');
    } catch { /* offline support is progressive enhancement */ }
  }
}

void init();
