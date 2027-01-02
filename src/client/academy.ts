/**
 * Lazy-loaded Interactive Academy module for كشات (Keshat).
 *
 * Includes:
 * - Difficulty band selector tiles (Beginner / Intermediate / Advanced / Master)
 * - Puzzle theme selector tiles with exact verified counts (no dropdown selects)
 * - Interactive tactical puzzles with:
 *   - Canonical piece renderer (`pieceSvg`) & full-width mobile board
 *   - Tap + drag move input, legal move dots, captures, check, last-move, promotion picker, flip
 *   - SVG directional vector arrow overlay
 *   - 4-stage progressive hint system (idea -> piece -> from/to -> full arrow)
 *   - STRICT terminal failure state: any legal move violating the required solution
 *     immediately fails the attempt (records failure ONCE, locks board, reveals correct
 *     move + remaining verified line + arrow + Arabic explanation, auto-advances after
 *     5 seconds with manual Next & safe timer cleanup). Illegal/accidental taps NEVER fail.
 * - Interactive Opening Library & Trainer with:
 *   - Real mini chessboard SVG previews (using canonical `pieceSvg`)
 *   - Two modes: Guided Learning (choose side, auto-play opponent replies, notes/hints)
 *     and Practice Mode (reproduce moves independently with feedback)
 *   - Controls: Prev / Next / Undo / Reset / Restart / Flip / Move notation / Hint / Completion
 * - Persisted progress in localStorage (`keshat-academy-v1`).
 */

import { Chess, type Color, type Move, type PieceSymbol, type Square } from 'chess.js';
import type { Lang } from './i18n';
import { pieceSvg, type PieceSetId } from './pieces';
import {
  ACADEMY_PUZZLES,
  DIFFICULTY_META,
  OPENING_LESSONS,
  THEME_META,
  type AcademyPuzzle,
  type DifficultyBand,
  type OpeningLesson,
  type PuzzleTheme,
} from './academy-data';

const ACADEMY_STORAGE_KEY = 'keshat-academy-v1';
const AUTO_ADVANCE_MS = 5000;
const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;

export interface AcademyProgress {
  solvedIds: string[];
  failedIds: string[];
  completedOpenings: string[];
  streak: number;
  bestStreak: number;
}

export interface AcademyContext {
  lang: Lang;
  pieceSet: PieceSetId;
  boardStyle: 'andalus' | 'majlis' | 'desert';
  coordinates: boolean;
  onSound?: (kind: 'select' | 'move' | 'capture' | 'check' | 'checkmate' | 'victory' | 'defeat' | 'illegal') => void;
}

type AcademyView = 'hub' | 'puzzle' | 'opening';
type OpeningMode = 'guided' | 'practice';

interface PuzzleRuntime {
  puzzle: AcademyPuzzle;
  chess: Chess;
  stepIndex: number;
  orientation: Color;
  selected: Square | null;
  legalTargets: Square[];
  lastMove: { from: Square; to: Square } | null;
  hintStage: 0 | 1 | 2 | 3 | 4;
  status: 'playing' | 'solved' | 'failed';
  failureRecorded: boolean;
  autoAdvanceTimer: number | null;
  replyTimer: number | null;
  revealedLineSan: string[];
  arrow: { from: Square; to: Square; tone: 'hint' | 'solution' | 'wrong' } | null;
  pendingPromo: { from: Square; to: Square; color: Color } | null;
  wrongMoveSan: string | null;
}

interface OpeningRuntime {
  lesson: OpeningLesson;
  mode: OpeningMode;
  side: Color;
  step: number; // number of plies played from start (0..moves.length)
  orientation: Color;
  selected: Square | null;
  legalTargets: Square[];
  feedback: 'idle' | 'correct' | 'wrong' | 'complete';
  feedbackText: string;
  hintOn: boolean;
  replyTimer: number | null;
  pendingPromo: { from: Square; to: Square; color: Color } | null;
}

let progress: AcademyProgress = loadProgress();
let activeView: AcademyView = 'hub';
let hubSection: 'puzzles' | 'openings' = 'puzzles';
let selectedDifficulty: DifficultyBand | 'all' = 'all';
let selectedTheme: PuzzleTheme | 'all' = 'all';
let puzzleRt: PuzzleRuntime | null = null;
let openingRt: OpeningRuntime | null = null;
let currentRoot: HTMLElement | null = null;
let currentCtx: AcademyContext | null = null;
let dragFrom: Square | null = null;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (ch) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] ?? ch));
}

function loadProgress(): AcademyProgress {
  const empty: AcademyProgress = {
    solvedIds: [],
    failedIds: [],
    completedOpenings: [],
    streak: 0,
    bestStreak: 0,
  };
  try {
    const raw = localStorage.getItem(ACADEMY_STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<AcademyProgress>;
    return {
      solvedIds: Array.isArray(parsed.solvedIds) ? parsed.solvedIds.filter((x) => typeof x === 'string') : [],
      failedIds: Array.isArray(parsed.failedIds) ? parsed.failedIds.filter((x) => typeof x === 'string') : [],
      completedOpenings: Array.isArray(parsed.completedOpenings)
        ? parsed.completedOpenings.filter((x) => typeof x === 'string') : [],
      streak: typeof parsed.streak === 'number' && parsed.streak >= 0 ? parsed.streak : 0,
      bestStreak: typeof parsed.bestStreak === 'number' && parsed.bestStreak >= 0 ? parsed.bestStreak : 0,
    };
  } catch {
    return empty;
  }
}

function saveProgress(): void {
  try {
    localStorage.setItem(ACADEMY_STORAGE_KEY, JSON.stringify(progress));
  } catch {
    /* ignore storage limits / private browsing */
  }
}

export function clearAcademyTimers(): void {
  if (puzzleRt?.autoAdvanceTimer != null) {
    window.clearTimeout(puzzleRt.autoAdvanceTimer);
    puzzleRt.autoAdvanceTimer = null;
  }
  if (puzzleRt?.replyTimer != null) {
    window.clearTimeout(puzzleRt.replyTimer);
    puzzleRt.replyTimer = null;
  }
  if (openingRt?.replyTimer != null) {
    window.clearTimeout(openingRt.replyTimer);
    openingRt.replyTimer = null;
  }
}

function parseUci(uci: string): { from: Square; to: Square; promotion?: PieceSymbol } {
  const from = uci.slice(0, 2) as Square;
  const to = uci.slice(2, 4) as Square;
  const p = uci[4];
  const promotion = p === 'q' || p === 'r' || p === 'b' || p === 'n' ? p : undefined;
  return { from, to, ...(promotion ? { promotion } : {}) };
}

function toUci(move: { from: string; to: string; promotion?: string }): string {
  return `${move.from}${move.to}${move.promotion ?? ''}`;
}

function filteredPuzzles(): AcademyPuzzle[] {
  return ACADEMY_PUZZLES.filter((p) => {
    if (selectedDifficulty !== 'all' && p.difficulty !== selectedDifficulty) return false;
    if (selectedTheme !== 'all' && !p.themes.includes(selectedTheme)) return false;
    return true;
  });
}

function squareCoords(sq: Square, orientation: Color): { x: number; y: number } {
  const f = FILES.indexOf(sq[0] as (typeof FILES)[number]);
  const r = Number(sq[1]) - 1;
  const col = orientation === 'w' ? f : 7 - f;
  const row = orientation === 'w' ? 7 - r : r;
  return { x: col * 12.5 + 6.25, y: row * 12.5 + 6.25 };
}

function arrowSvg(arrow: { from: Square; to: Square; tone: 'hint' | 'solution' | 'wrong' } | null, orientation: Color): string {
  if (!arrow) return '';
  const a = squareCoords(arrow.from, orientation);
  const b = squareCoords(arrow.to, orientation);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const headLen = 5.4;
  const endX = b.x - ux * 2.2;
  const endY = b.y - uy * 2.2;
  const lineEndX = endX - ux * headLen * 0.72;
  const lineEndY = endY - uy * headLen * 0.72;
  const px = -uy * 3.1;
  const py = ux * 3.1;
  const color = arrow.tone === 'wrong' ? '#d9534f' : arrow.tone === 'solution' ? '#4f9a6c' : '#d6a247';
  const headPts = `${endX.toFixed(2)},${endY.toFixed(2)} ${(endX - ux * headLen + px).toFixed(2)},${(endY - uy * headLen + py).toFixed(2)} ${(endX - ux * headLen - px).toFixed(2)},${(endY - uy * headLen - py).toFixed(2)}`;
  return `<svg class="ac-arrow-svg" viewBox="0 0 100 100" aria-hidden="true">`
    + `<line x1="${a.x.toFixed(2)}" y1="${a.y.toFixed(2)}" x2="${lineEndX.toFixed(2)}" y2="${lineEndY.toFixed(2)}" `
    + `stroke="${color}" stroke-width="3.2" stroke-linecap="round" opacity="0.88"/>`
    + `<polygon points="${headPts}" fill="${color}" opacity="0.92"/>`
    + `</svg>`;
}

function renderMiniBoard(moves: string[], pieceSet: PieceSetId, style: string): string {
  const c = new Chess();
  let last: Move | null = null;
  for (const san of moves) {
    try {
      last = c.move(san);
    } catch {
      break;
    }
  }
  const board = c.board();
  let cells = '';
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      const isLight = (row + col) % 2 === 0;
      const sqName = `${FILES[col]}${8 - row}`;
      const isLast = last && (last.from === sqName || last.to === sqName);
      const pc = board[row]?.[col];
      cells += `<span class="ac-mini-sq ${isLight ? 'l' : 'd'}${isLast ? ' last' : ''}">`
        + (pc ? pieceSvg(pieceSet, pc.color, pc.type) : '')
        + `</span>`;
    }
  }
  return `<div class="ac-mini-board style-${esc(style)}" dir="ltr" aria-hidden="true">${cells}</div>`;
}

function renderBoardHtml(
  chess: Chess,
  orientation: Color,
  pieceSet: PieceSetId,
  style: string,
  showCoords: boolean,
  opts: {
    selected: Square | null;
    legalTargets: Square[];
    lastMove: { from: Square; to: Square } | null;
    arrow: { from: Square; to: Square; tone: 'hint' | 'solution' | 'wrong' } | null;
    hintSquares?: Square[];
    locked?: boolean;
  },
): string {
  const board = chess.board();
  const ranks = orientation === 'w' ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];
  const files = orientation === 'w' ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];
  const legalSet = new Set<Square>(opts.legalTargets);
  const hintSet = new Set<Square>(opts.hintSquares ?? []);
  let inCheckSq: Square | null = null;
  if (chess.isCheck()) {
    const turn = chess.turn();
    for (let r = 0; r < 8; r += 1) {
      for (let f = 0; f < 8; f += 1) {
        const pc = board[r]?.[f];
        if (pc && pc.type === 'k' && pc.color === turn) {
          inCheckSq = `${FILES[f]}${8 - r}` as Square;
        }
      }
    }
  }

  let html = '';
  for (let ri = 0; ri < 8; ri += 1) {
    const r = ranks[ri]!;
    for (let fi = 0; fi < 8; fi += 1) {
      const f = files[fi]!;
      const sq = `${FILES[f]}${8 - r}` as Square;
      const isLight = (r + f) % 2 === 0;
      const pc = board[r]?.[f];
      const classes = ['sq', isLight ? 'l' : 'd'];
      if (opts.lastMove && (opts.lastMove.from === sq || opts.lastMove.to === sq)) classes.push('last');
      if (opts.selected === sq) classes.push('sel');
      if (hintSet.has(sq)) classes.push('hint');
      if (inCheckSq === sq) classes.push('check');
      if (legalSet.has(sq)) classes.push(pc ? 'cap' : 'dot');
      const coordFile = showCoords && ri === 7 ? `<span class="coord file">${FILES[f]}</span>` : '';
      const coordRank = showCoords && fi === 0 ? `<span class="coord rank">${8 - r}</span>` : '';
      const pieceHtml = pc
        ? `<span class="piece" data-piece-sq="${sq}">${pieceSvg(pieceSet, pc.color, pc.type)}</span>`
        : '';
      html += `<button type="button" class="${classes.join(' ')}" data-ac-sq="${sq}" ${opts.locked ? 'aria-disabled="true"' : ''}>`
        + `${coordRank}${coordFile}${pieceHtml}</button>`;
    }
  }

  return `<div class="ac-board-frame">`
    + `<div class="board ac-board style-${esc(style)}${showCoords ? '' : ' no-coords'}" dir="ltr" data-ac-board="1">`
    + html
    + arrowSvg(opts.arrow, orientation)
    + `</div></div>`;
}

/* ========================================================================== */
/* Strict Puzzle State Logic (exported for automated unit testing)            */
/* ========================================================================== */

export interface PuzzleMoveEvaluation {
  outcome: 'illegal' | 'correct' | 'solved' | 'wrong';
  move?: Move;
  expectedUci?: string;
  remainingSan?: string[];
}

export function evaluatePuzzleMove(
  puzzle: AcademyPuzzle,
  chess: Chess,
  stepIndex: number,
  from: Square,
  to: Square,
  promotion?: PieceSymbol,
): PuzzleMoveEvaluation {
  const expectedUci = puzzle.solution[stepIndex];
  if (!expectedUci) return { outcome: 'illegal' };

  const probe = new Chess(chess.fen());
  let played: Move;
  try {
    played = probe.move({ from, to, promotion });
  } catch {
    return { outcome: 'illegal' };
  }

  const playedUci = toUci(played);
  const expected = parseUci(expectedUci);
  const matches = playedUci === expectedUci
    || (played.from === expected.from && played.to === expected.to && !expected.promotion);

  if (matches) {
    const nextStep = stepIndex + 1;
    if (nextStep >= puzzle.solution.length || probe.isCheckmate()) {
      return { outcome: 'solved', move: played };
    }
    return { outcome: 'correct', move: played, expectedUci };
  }

  // Wrong LEGAL move -> build remaining verified solution line for immediate reveal.
  const line = new Chess(chess.fen());
  const remainingSan: string[] = [];
  for (let i = stepIndex; i < puzzle.solution.length; i += 1) {
    const m = parseUci(puzzle.solution[i]!);
    try {
      const done = line.move(m);
      remainingSan.push(done.san);
    } catch {
      break;
    }
  }
  return { outcome: 'wrong', move: played, expectedUci, remainingSan };
}

function startPuzzle(puzzle: AcademyPuzzle): void {
  clearAcademyTimers();
  const chess = new Chess(puzzle.fen);
  puzzleRt = {
    puzzle,
    chess,
    stepIndex: 0,
    orientation: chess.turn(),
    selected: null,
    legalTargets: [],
    lastMove: null,
    hintStage: 0,
    status: 'playing',
    failureRecorded: false,
    autoAdvanceTimer: null,
    replyTimer: null,
    revealedLineSan: [],
    arrow: null,
    pendingPromo: null,
    wrongMoveSan: null,
  };
  activeView = 'puzzle';
  rerender();
}

function nextPuzzleAfter(currentId: string): void {
  const pool = filteredPuzzles();
  const list = pool.length > 0 ? pool : ACADEMY_PUZZLES;
  const idx = list.findIndex((p) => p.id === currentId);
  const next = list[(idx + 1) % list.length]!;
  startPuzzle(next);
}

function applyPuzzleMove(from: Square, to: Square, promotion?: PieceSymbol): void {
  const rt = puzzleRt;
  if (!rt || rt.status !== 'playing') return;

  // Check promotion need before calling evaluatePuzzleMove.
  if (!promotion) {
    const piece = rt.chess.get(from);
    if (piece?.type === 'p' && ((piece.color === 'w' && to[1] === '8') || (piece.color === 'b' && to[1] === '1'))) {
      const legal = rt.chess.moves({ square: from, verbose: true });
      if (legal.some((m) => m.to === to && m.promotion)) {
        rt.pendingPromo = { from, to, color: piece.color };
        rerender();
        return;
      }
    }
  }

  const res = evaluatePuzzleMove(rt.puzzle, rt.chess, rt.stepIndex, from, to, promotion);
  if (res.outcome === 'illegal') {
    currentCtx?.onSound?.('illegal');
    rt.selected = null;
    rt.legalTargets = [];
    rerender();
    return;
  }

  rt.pendingPromo = null;
  rt.selected = null;
  rt.legalTargets = [];

  if (res.outcome === 'wrong') {
    // STRICT terminal failed state: record failure ONCE, reveal solution line + arrow, auto-advance in 5s.
    rt.status = 'failed';
    rt.wrongMoveSan = res.move?.san ?? null;
    rt.revealedLineSan = res.remainingSan ?? [];
    if (res.expectedUci) {
      const exp = parseUci(res.expectedUci);
      rt.arrow = { from: exp.from, to: exp.to, tone: 'solution' };
    }
    if (!rt.failureRecorded) {
      rt.failureRecorded = true;
      progress.streak = 0;
      if (!progress.failedIds.includes(rt.puzzle.id)) progress.failedIds.push(rt.puzzle.id);
      saveProgress();
    }
    currentCtx?.onSound?.('defeat');
    const failedPuzzleId = rt.puzzle.id;
    rt.autoAdvanceTimer = window.setTimeout(() => {
      if (activeView === 'puzzle' && puzzleRt?.puzzle.id === failedPuzzleId && puzzleRt.status === 'failed') {
        nextPuzzleAfter(failedPuzzleId);
      }
    }, AUTO_ADVANCE_MS);
    rerender();
    return;
  }

  // Legal & correct!
  const move = rt.chess.move(parseUci(toUci(res.move!)));
  rt.lastMove = { from: move.from, to: move.to };
  rt.stepIndex += 1;
  rt.hintStage = 0;
  rt.arrow = null;

  if (res.outcome === 'solved') {
    rt.status = 'solved';
    if (!progress.solvedIds.includes(rt.puzzle.id)) progress.solvedIds.push(rt.puzzle.id);
    progress.failedIds = progress.failedIds.filter((id) => id !== rt.puzzle.id);
    progress.streak += 1;
    if (progress.streak > progress.bestStreak) progress.bestStreak = progress.streak;
    saveProgress();
    currentCtx?.onSound?.(rt.chess.isCheckmate() ? 'checkmate' : 'victory');
    rerender();
    return;
  }

  currentCtx?.onSound?.(move.captured ? 'capture' : rt.chess.isCheck() ? 'check' : 'move');
  rerender();

  // Auto-play opponent's verified reply.
  const replyUci = rt.puzzle.solution[rt.stepIndex];
  if (replyUci) {
    const pid = rt.puzzle.id;
    rt.replyTimer = window.setTimeout(() => {
      if (activeView !== 'puzzle' || !puzzleRt || puzzleRt.puzzle.id !== pid || puzzleRt.status !== 'playing') return;
      const rep = puzzleRt.chess.move(parseUci(replyUci));
      puzzleRt.lastMove = { from: rep.from, to: rep.to };
      puzzleRt.stepIndex += 1;
      currentCtx?.onSound?.(rep.captured ? 'capture' : puzzleRt.chess.isCheck() ? 'check' : 'move');
      if (puzzleRt.stepIndex >= puzzleRt.puzzle.solution.length) {
        puzzleRt.status = 'solved';
        if (!progress.solvedIds.includes(puzzleRt.puzzle.id)) progress.solvedIds.push(puzzleRt.puzzle.id);
        progress.streak += 1;
        if (progress.streak > progress.bestStreak) progress.bestStreak = progress.streak;
        saveProgress();
        currentCtx?.onSound?.('victory');
      }
      rerender();
    }, 360);
  }
}

function advancePuzzleHint(): void {
  const rt = puzzleRt;
  if (!rt || rt.status !== 'playing') return;
  if (rt.hintStage < 4) rt.hintStage = (rt.hintStage + 1) as 1 | 2 | 3 | 4;
  const expected = rt.puzzle.solution[rt.stepIndex];
  if (expected && rt.hintStage === 4) {
    const m = parseUci(expected);
    rt.arrow = { from: m.from, to: m.to, tone: 'hint' };
  }
  rerender();
}

/* ========================================================================== */
/* Opening Trainer Logic                                                      */
/* ========================================================================== */

function startOpening(lesson: OpeningLesson, mode: OpeningMode = 'guided', side: Color = 'w'): void {
  clearAcademyTimers();
  openingRt = {
    lesson,
    mode,
    side,
    step: 0,
    orientation: side,
    selected: null,
    legalTargets: [],
    feedback: 'idle',
    feedbackText: '',
    hintOn: false,
    replyTimer: null,
    pendingPromo: null,
  };
  activeView = 'opening';
  rerender();
  maybeAutoPlayOpeningReply();
}

function openingChessAt(lesson: OpeningLesson, step: number): { chess: Chess; lastMove: { from: Square; to: Square } | null } {
  const c = new Chess();
  let last: Move | null = null;
  for (let i = 0; i < Math.min(step, lesson.moves.length); i += 1) {
    try {
      last = c.move(lesson.moves[i]!);
    } catch {
      break;
    }
  }
  return { chess: c, lastMove: last ? { from: last.from, to: last.to } : null };
}

function maybeAutoPlayOpeningReply(): void {
  const rt = openingRt;
  if (!rt || rt.step >= rt.lesson.moves.length) return;
  const { chess } = openingChessAt(rt.lesson, rt.step);
  if (rt.mode === 'guided' && chess.turn() !== rt.side) {
    const lessonId = rt.lesson.id;
    const expectedStep = rt.step;
    rt.replyTimer = window.setTimeout(() => {
      if (activeView !== 'opening' || !openingRt || openingRt.lesson.id !== lessonId || openingRt.step !== expectedStep) return;
      openingRt.step += 1;
      openingRt.hintOn = false;
      openingRt.feedback = openingRt.step >= openingRt.lesson.moves.length ? 'complete' : 'idle';
      if (openingRt.feedback === 'complete' && !progress.completedOpenings.includes(lessonId)) {
        progress.completedOpenings.push(lessonId);
        saveProgress();
        currentCtx?.onSound?.('victory');
      } else {
        currentCtx?.onSound?.('move');
      }
      rerender();
    }, 480);
  }
}

function applyOpeningMove(from: Square, to: Square, promotion?: PieceSymbol): void {
  const rt = openingRt;
  if (!rt || rt.step >= rt.lesson.moves.length) return;
  const { chess } = openingChessAt(rt.lesson, rt.step);

  if (!promotion) {
    const piece = chess.get(from);
    if (piece?.type === 'p' && ((piece.color === 'w' && to[1] === '8') || (piece.color === 'b' && to[1] === '1'))) {
      const legal = chess.moves({ square: from, verbose: true });
      if (legal.some((m) => m.to === to && m.promotion)) {
        rt.pendingPromo = { from, to, color: piece.color };
        rerender();
        return;
      }
    }
  }

  let played: Move;
  try {
    played = chess.move({ from, to, promotion });
  } catch {
    currentCtx?.onSound?.('illegal');
    rt.selected = null;
    rt.legalTargets = [];
    rerender();
    return;
  }
  rt.pendingPromo = null;
  rt.selected = null;
  rt.legalTargets = [];
  const expectedSan = rt.lesson.moves[rt.step]!;
  const norm = (s: string): string => s.replace(/[+#]$/, '');
  if (norm(played.san) === norm(expectedSan)) {
    rt.step += 1;
    rt.hintOn = false;
    rt.feedback = rt.step >= rt.lesson.moves.length ? 'complete' : 'correct';
    rt.feedbackText = rt.step >= rt.lesson.moves.length
      ? (currentCtx?.lang === 'ar' ? rt.lesson.recapAr : rt.lesson.recapEn)
      : (currentCtx?.lang === 'ar'
        ? (rt.lesson.stepNotesAr[rt.step - 1] ?? 'نقلة صحيحة!')
        : (rt.lesson.stepNotesEn[rt.step - 1] ?? 'Correct move!'));
    if (rt.feedback === 'complete') {
      if (!progress.completedOpenings.includes(rt.lesson.id)) {
        progress.completedOpenings.push(rt.lesson.id);
        saveProgress();
      }
      currentCtx?.onSound?.('victory');
    } else {
      currentCtx?.onSound?.(played.captured ? 'capture' : 'move');
    }
    rerender();
    maybeAutoPlayOpeningReply();
  } else {
    rt.feedback = 'wrong';
    rt.feedbackText = currentCtx?.lang === 'ar'
      ? `ليست نقلة الدرس (${played.san}) — حاول مرة أخرى أو اطلب تلميحًا.`
      : `Not the lesson move (${played.san}) — try again or use Hint.`;
    currentCtx?.onSound?.('illegal');
    rerender();
  }
}

/* ========================================================================== */
/* Rendering                                                                  */
/* ========================================================================== */

function themeLabel(id: PuzzleTheme, lang: Lang): string {
  const m = THEME_META.find((t) => t.id === id);
  return m ? (lang === 'ar' ? m.ar : m.en) : id;
}

function diffLabel(id: DifficultyBand, lang: Lang): string {
  const m = DIFFICULTY_META.find((d) => d.id === id);
  return m ? (lang === 'ar' ? m.ar : m.en) : id;
}

function renderHub(root: HTMLElement, ctx: AcademyContext): void {
  const isAr = ctx.lang === 'ar';
  const pool = filteredPuzzles();
  const diffTiles = [
    `<button type="button" class="ac-pill-tile${selectedDifficulty === 'all' ? ' active' : ''}" data-ac-diff="all">`
    + `<strong>${esc(isAr ? 'الكل' : 'All')}</strong><span>${ACADEMY_PUZZLES.length}</span></button>`,
    ...DIFFICULTY_META.map((d) => {
      const count = ACADEMY_PUZZLES.filter((p) => p.difficulty === d.id).length;
      return `<button type="button" class="ac-pill-tile${selectedDifficulty === d.id ? ' active' : ''}" data-ac-diff="${d.id}">`
        + `<strong>${esc(isAr ? d.ar : d.en)}</strong><span dir="ltr">${d.range} · ${count}</span></button>`;
    }),
  ].join('');

  const themeTiles = [
    `<button type="button" class="ac-theme-tile${selectedTheme === 'all' ? ' active' : ''}" data-ac-theme="all">`
    + `<span>${esc(isAr ? 'كل المواضيع' : 'All themes')}</span><em>${ACADEMY_PUZZLES.filter((p) => selectedDifficulty === 'all' || p.difficulty === selectedDifficulty).length}</em></button>`,
    ...THEME_META.map((th) => {
      const count = ACADEMY_PUZZLES.filter((p) =>
        (selectedDifficulty === 'all' || p.difficulty === selectedDifficulty) && p.themes.includes(th.id)).length;
      if (count === 0) return '';
      return `<button type="button" class="ac-theme-tile${selectedTheme === th.id ? ' active' : ''}" data-ac-theme="${th.id}">`
        + `<span>${esc(isAr ? th.ar : th.en)}</span><em>${count}</em></button>`;
    }),
  ].join('');

  const puzzleCards = pool.length === 0
    ? `<div class="note">${esc(isAr ? 'لا ألغاز تطابق هذا الاختيار — جرّب مستوى آخر.' : 'No puzzles match this filter — try another band.')}</div>`
    : pool.map((p) => {
      const solved = progress.solvedIds.includes(p.id);
      const failed = !solved && progress.failedIds.includes(p.id);
      return `<button type="button" class="ac-puzzle-card${solved ? ' solved' : failed ? ' failed' : ''}" data-ac-open-puzzle="${p.id}">`
        + `<div class="ac-pz-top"><span class="ac-pz-rating" dir="ltr">${p.rating}</span>`
        + `<span class="ac-pz-status">${solved ? '✓' : failed ? '!' : '›'}</span></div>`
        + `<div class="ac-pz-title">${esc(isAr ? p.titleAr : p.titleEn)}</div>`
        + `<div class="ac-pz-tags">${p.themes.map((t) => esc(themeLabel(t, ctx.lang))).join(' · ')}</div>`
        + `</button>`;
    }).join('');

  const openingCards = OPENING_LESSONS.map((op) => {
    const done = progress.completedOpenings.includes(op.id);
    return `<article class="ac-opening-card${done ? ' done' : ''}">`
      + renderMiniBoard(op.moves.slice(0, 6), ctx.pieceSet, ctx.boardStyle)
      + `<div class="ac-op-body">`
      + `<div class="ac-op-head"><span class="ac-eco" dir="ltr">${esc(op.eco)}</span>`
      + `<span class="ac-op-diff">${esc(diffLabel(op.difficulty, ctx.lang))}</span>`
      + (done ? `<span class="ac-done-mark" aria-label="${esc(isAr ? 'مكتمل' : 'Completed')}">✓</span>` : '')
      + `</div>`
      + `<h4 class="ac-op-title">${esc(isAr ? op.nameAr : op.nameEn)}</h4>`
      + `<p class="ac-op-sub">${esc(isAr ? op.taglineAr : op.taglineEn)}</p>`
      + `<div class="ac-op-actions">`
      + `<button type="button" class="btn primary small" data-ac-open-lesson="${op.id}" data-ac-mode="guided">${esc(isAr ? 'تعلّم موجّه' : 'Guided')}</button>`
      + `<button type="button" class="btn small" data-ac-open-lesson="${op.id}" data-ac-mode="practice">${esc(isAr ? 'تدريب' : 'Practice')}</button>`
      + `</div></div></article>`;
  }).join('');

  root.innerHTML = `
    <div class="ac-wrap">
      <div class="ac-hero">
        <div>
          <h3 class="ac-heading">${esc(isAr ? 'أكاديمية كشات' : 'Keshat Academy')}</h3>
          <p class="field-note">${esc(isAr
            ? 'تدرّب على ألغاز تكتيكية موثّقة وافتتاحيات تفاعلية بالشرح العربي.'
            : 'Train with verified tactical puzzles and interactive opening lessons.')}</p>
        </div>
        <div class="ac-progress-strip">
          <div><strong>${progress.solvedIds.length}/${ACADEMY_PUZZLES.length}</strong><span>${esc(isAr ? 'ألغاز' : 'Puzzles')}</span></div>
          <div><strong>${progress.completedOpenings.length}/${OPENING_LESSONS.length}</strong><span>${esc(isAr ? 'افتتاحيات' : 'Openings')}</span></div>
          <div><strong>${progress.streak}</strong><span>${esc(isAr ? 'سلسلة' : 'Streak')}</span></div>
        </div>
      </div>

      <div class="seg ac-hub-tabs" role="tablist">
        <button type="button" class="${hubSection === 'puzzles' ? 'active' : ''}" data-ac-section="puzzles">${esc(isAr ? 'الألغاز التكتيكية' : 'Tactical Puzzles')}</button>
        <button type="button" class="${hubSection === 'openings' ? 'active' : ''}" data-ac-section="openings">${esc(isAr ? 'دروس الافتتاحيات' : 'Opening Lessons')}</button>
      </div>

      ${hubSection === 'puzzles' ? `
        <div class="ac-filter-block">
          <div class="ac-filter-label">${esc(isAr ? 'المستوى' : 'Difficulty')}</div>
          <div class="ac-diff-grid">${diffTiles}</div>
        </div>
        <div class="ac-filter-block">
          <div class="ac-filter-label">${esc(isAr ? 'الموضوع التكتيكي' : 'Tactical Theme')}</div>
          <div class="ac-theme-grid">${themeTiles}</div>
        </div>
        <div class="ac-cta-row">
          <button type="button" class="btn primary" id="ac-start-next-puzzle" ${pool.length === 0 ? 'disabled' : ''}>${esc(isAr ? 'ابدأ اللغز التالي' : 'Start next puzzle')}</button>
        </div>
        <div class="ac-puzzle-grid">${puzzleCards}</div>
      ` : `
        <div class="ac-opening-grid">${openingCards}</div>
      `}
      <p class="field-note ac-dataset-note">${esc(isAr
        ? `تحتوي هذه النسخة على ${ACADEMY_PUZZLES.length} لغزًا تكتيكيًا منتقى وموثّقًا بقواعد الشطرنج و${OPENING_LESSONS.length} درس افتتاح تفاعلي.`
        : `This build ships with ${ACADEMY_PUZZLES.length} curated, engine-verified puzzles and ${OPENING_LESSONS.length} interactive opening lessons.`)}</p>
    </div>`;

  root.querySelectorAll<HTMLButtonElement>('[data-ac-section]').forEach((b) => {
    b.addEventListener('click', () => {
      hubSection = b.dataset.acSection === 'openings' ? 'openings' : 'puzzles';
      rerender();
    });
  });
  root.querySelectorAll<HTMLButtonElement>('[data-ac-diff]').forEach((b) => {
    b.addEventListener('click', () => {
      selectedDifficulty = (b.dataset.acDiff as DifficultyBand | 'all') ?? 'all';
      rerender();
    });
  });
  root.querySelectorAll<HTMLButtonElement>('[data-ac-theme]').forEach((b) => {
    b.addEventListener('click', () => {
      selectedTheme = (b.dataset.acTheme as PuzzleTheme | 'all') ?? 'all';
      rerender();
    });
  });
  root.querySelector('#ac-start-next-puzzle')?.addEventListener('click', () => {
    const unsolved = pool.find((p) => !progress.solvedIds.includes(p.id)) ?? pool[0];
    if (unsolved) startPuzzle(unsolved);
  });
  root.querySelectorAll<HTMLButtonElement>('[data-ac-open-puzzle]').forEach((b) => {
    b.addEventListener('click', () => {
      const found = ACADEMY_PUZZLES.find((p) => p.id === b.dataset.acOpenPuzzle);
      if (found) startPuzzle(found);
    });
  });
  root.querySelectorAll<HTMLButtonElement>('[data-ac-open-lesson]').forEach((b) => {
    b.addEventListener('click', () => {
      const found = OPENING_LESSONS.find((o) => o.id === b.dataset.acOpenLesson);
      const mode: OpeningMode = b.dataset.acMode === 'practice' ? 'practice' : 'guided';
      if (found) startOpening(found, mode, 'w');
    });
  });
}

function renderPuzzleView(root: HTMLElement, ctx: AcademyContext): void {
  const rt = puzzleRt;
  if (!rt) { activeView = 'hub'; rerender(); return; }
  const isAr = ctx.lang === 'ar';
  const expectedUci = rt.puzzle.solution[rt.stepIndex];
  const expectedParsed = expectedUci ? parseUci(expectedUci) : null;
  const hintSquares: Square[] = [];
  if (rt.status === 'playing' && expectedParsed) {
    if (rt.hintStage >= 2) hintSquares.push(expectedParsed.from);
    if (rt.hintStage >= 3) hintSquares.push(expectedParsed.to);
  }
  const toMoveLabel = rt.chess.turn() === 'w'
    ? (isAr ? 'دور الأبيض للتحرك' : 'White to move')
    : (isAr ? 'دور الأسود للتحرك' : 'Black to move');

  let hintText = '';
  if (rt.status === 'playing' && rt.hintStage >= 1) {
    if (rt.hintStage === 1) hintText = isAr ? rt.puzzle.hintIdeaAr : rt.puzzle.hintIdeaEn;
    else if (rt.hintStage === 2) {
      hintText = isAr
        ? `${rt.puzzle.hintIdeaAr} · القطعة المقصودة على ${expectedParsed?.from ?? ''}`
        : `${rt.puzzle.hintIdeaEn} · Piece on ${expectedParsed?.from ?? ''}`;
    } else if (rt.hintStage === 3) {
      hintText = isAr
        ? `المربعان المضيئان: ${expectedParsed?.from ?? ''} ← ${expectedParsed?.to ?? ''}`
        : `Highlighted squares: ${expectedParsed?.from ?? ''} → ${expectedParsed?.to ?? ''}`;
    } else {
      hintText = isAr
        ? `اتبع السهم الموضح: ${expectedParsed?.from ?? ''} ← ${expectedParsed?.to ?? ''}`
        : `Follow the arrow: ${expectedParsed?.from ?? ''} → ${expectedParsed?.to ?? ''}`;
    }
  }

  let statusCard = '';
  if (rt.status === 'solved') {
    statusCard = `<div class="ac-status ok" role="status">`
      + `<strong>${esc(isAr ? 'أحسنت! حلّ صحيح' : 'Solved! Well played')}</strong>`
      + `<p>${esc(isAr ? rt.puzzle.explanationAr : rt.puzzle.explanationEn)}</p>`
      + `</div>`;
  } else if (rt.status === 'failed') {
    statusCard = `<div class="ac-status err" role="status">`
      + `<strong>${esc(isAr
        ? `محاولة خاطئة${rt.wrongMoveSan ? ` (${rt.wrongMoveSan})` : ''} — الحل الصحيح موضّح`
        : `Incorrect${rt.wrongMoveSan ? ` (${rt.wrongMoveSan})` : ''} — solution revealed`)}</strong>`
      + `<p>${esc(isAr ? rt.puzzle.explanationAr : rt.puzzle.explanationEn)}</p>`
      + (rt.revealedLineSan.length > 0
        ? `<div class="ac-sol-line" dir="ltr">${rt.revealedLineSan.map((s) => `<span>${esc(s)}</span>`).join(' → ')}</div>`
        : '')
      + `<small>${esc(isAr ? 'الانتقال تلقائيًا للغز التالي خلال ٥ ثوانٍ…' : 'Moving to the next puzzle in 5 seconds…')}</small>`
      + `</div>`;
  } else if (hintText) {
    statusCard = `<div class="ac-status hint" role="status">${esc(hintText)}</div>`;
  }

  const promoOverlay = rt.pendingPromo
    ? `<div class="ac-promo-bar" role="dialog" aria-label="${esc(isAr ? 'اختر قطعة الترقية' : 'Promote to')}">`
      + (['q', 'r', 'b', 'n'] as PieceSymbol[]).map((pc) =>
        `<button type="button" data-ac-promo="${pc}">${pieceSvg(ctx.pieceSet, rt.pendingPromo!.color, pc)}</button>`).join('')
      + `</div>`
    : '';

  root.innerHTML = `
    <div class="ac-trainer">
      <div class="ac-trainer-head">
        <button type="button" class="btn small" id="ac-back-hub">${isAr ? '→' : '←'} ${esc(isAr ? 'الأكاديمية' : 'Academy')}</button>
        <div class="ac-trainer-title">
          <strong>${esc(isAr ? rt.puzzle.titleAr : rt.puzzle.titleEn)}</strong>
          <span dir="ltr">${rt.puzzle.rating} · ${esc(rt.puzzle.themes.map((t) => themeLabel(t, ctx.lang)).join(' · '))}</span>
        </div>
        <span class="ac-turn-chip">${esc(toMoveLabel)}</span>
      </div>
      ${renderBoardHtml(rt.chess, rt.orientation, ctx.pieceSet, ctx.boardStyle, ctx.coordinates, {
        selected: rt.selected,
        legalTargets: rt.legalTargets,
        lastMove: rt.lastMove,
        arrow: rt.arrow,
        hintSquares,
        locked: rt.status !== 'playing',
      })}
      ${promoOverlay}
      ${statusCard}
      <div class="ac-controls">
        <button type="button" class="btn small" id="ac-pz-hint" ${rt.status !== 'playing' || rt.hintStage >= 4 ? 'disabled' : ''}>
          ${esc(isAr ? `تلميح (${rt.hintStage}/4)` : `Hint (${rt.hintStage}/4)`)}
        </button>
        <button type="button" class="btn small" id="ac-pz-flip">${esc(isAr ? 'قلب اللوحة' : 'Flip')}</button>
        <button type="button" class="btn small" id="ac-pz-retry">${esc(isAr ? 'إعادة' : 'Retry')}</button>
        <button type="button" class="btn primary small" id="ac-pz-next">${esc(isAr ? 'اللغز التالي' : 'Next')}</button>
      </div>
    </div>`;

  bindBoardEvents(root, rt.chess, rt.status !== 'playing', (sq) => {
    if (rt.pendingPromo) return;
    if (rt.selected && rt.legalTargets.includes(sq)) {
      applyPuzzleMove(rt.selected, sq);
      return;
    }
    const piece = rt.chess.get(sq);
    if (piece && piece.color === rt.chess.turn()) {
      rt.selected = sq;
      rt.legalTargets = rt.chess.moves({ square: sq, verbose: true }).map((m) => m.to);
      currentCtx?.onSound?.('select');
      rerender();
    } else if (rt.selected) {
      rt.selected = null;
      rt.legalTargets = [];
      rerender();
    }
  }, (from, to) => {
    if (rt.status !== 'playing' || rt.pendingPromo) return;
    const legal = rt.chess.moves({ square: from, verbose: true });
    if (!legal.some((m) => m.to === to)) {
      rt.selected = null;
      rt.legalTargets = [];
      rerender();
      return;
    }
    applyPuzzleMove(from, to);
  });

  root.querySelector('#ac-back-hub')?.addEventListener('click', () => {
    clearAcademyTimers();
    activeView = 'hub';
    rerender();
  });
  root.querySelector('#ac-pz-hint')?.addEventListener('click', advancePuzzleHint);
  root.querySelector('#ac-pz-flip')?.addEventListener('click', () => {
    rt.orientation = rt.orientation === 'w' ? 'b' : 'w';
    rerender();
  });
  root.querySelector('#ac-pz-retry')?.addEventListener('click', () => startPuzzle(rt.puzzle));
  root.querySelector('#ac-pz-next')?.addEventListener('click', () => nextPuzzleAfter(rt.puzzle.id));
  root.querySelectorAll<HTMLButtonElement>('[data-ac-promo]').forEach((b) => {
    b.addEventListener('click', () => {
      if (!rt.pendingPromo) return;
      applyPuzzleMove(rt.pendingPromo.from, rt.pendingPromo.to, b.dataset.acPromo as PieceSymbol);
    });
  });
}

function renderOpeningView(root: HTMLElement, ctx: AcademyContext): void {
  const rt = openingRt;
  if (!rt) { activeView = 'hub'; rerender(); return; }
  const isAr = ctx.lang === 'ar';
  const { chess, lastMove } = openingChessAt(rt.lesson, rt.step);
  const done = rt.step >= rt.lesson.moves.length;

  let hintArrow: { from: Square; to: Square; tone: 'hint' } | null = null;
  if (!done && (rt.hintOn || (rt.mode === 'guided' && chess.turn() === rt.side))) {
    const probe = new Chess(chess.fen());
    try {
      const m = probe.move(rt.lesson.moves[rt.step]!);
      if (rt.hintOn) hintArrow = { from: m.from, to: m.to, tone: 'hint' };
    } catch { /* ignore */ }
  }

  const noteText = rt.feedbackText || (done
    ? (isAr ? rt.lesson.recapAr : rt.lesson.recapEn)
    : (rt.step > 0
      ? (isAr ? rt.lesson.stepNotesAr[rt.step - 1] ?? '' : rt.lesson.stepNotesEn[rt.step - 1] ?? '')
      : (isAr ? rt.lesson.overviewAr : rt.lesson.overviewEn)));

  const notationHtml = rt.lesson.moves.map((san, i) => {
    const moveNum = i % 2 === 0 ? `<span class="ms-num">${Math.floor(i / 2) + 1}.</span>` : '';
    const cls = i === rt.step - 1 ? 'cur' : i >= rt.step ? 'dim' : '';
    return `<button type="button" class="ac-move-chip ${cls}" data-ac-step="${i + 1}">${moveNum}${esc(san)}</button>`;
  }).join('');

  const promoOverlay = rt.pendingPromo
    ? `<div class="ac-promo-bar" role="dialog" aria-label="${esc(isAr ? 'اختر قطعة الترقية' : 'Promote to')}">`
      + (['q', 'r', 'b', 'n'] as PieceSymbol[]).map((pc) =>
        `<button type="button" data-ac-promo="${pc}">${pieceSvg(ctx.pieceSet, rt.pendingPromo!.color, pc)}</button>`).join('')
      + `</div>`
    : '';

  const isPlayerLocked = done || (rt.mode === 'guided' && chess.turn() !== rt.side);

  root.innerHTML = `
    <div class="ac-trainer">
      <div class="ac-trainer-head">
        <button type="button" class="btn small" id="ac-back-hub">${isAr ? '→' : '←'} ${esc(isAr ? 'الأكاديمية' : 'Academy')}</button>
        <div class="ac-trainer-title">
          <strong>${esc(isAr ? rt.lesson.nameAr : rt.lesson.nameEn)}</strong>
          <span dir="ltr">${esc(rt.lesson.eco)} · ${rt.step}/${rt.lesson.moves.length}</span>
        </div>
      </div>

      <div class="ac-op-toolbar">
        <div class="seg" role="group" aria-label="${esc(isAr ? 'وضع التدريب' : 'Mode')}">
          <button type="button" class="${rt.mode === 'guided' ? 'active' : ''}" data-ac-omode="guided">${esc(isAr ? 'تعلّم موجّه' : 'Guided')}</button>
          <button type="button" class="${rt.mode === 'practice' ? 'active' : ''}" data-ac-omode="practice">${esc(isAr ? 'تدريب حر' : 'Practice')}</button>
        </div>
        ${rt.mode === 'guided' ? `
        <div class="seg" role="group" aria-label="${esc(isAr ? 'الجانب' : 'Side')}">
          <button type="button" class="${rt.side === 'w' ? 'active' : ''}" data-ac-oside="w">${esc(isAr ? 'الأبيض' : 'White')}</button>
          <button type="button" class="${rt.side === 'b' ? 'active' : ''}" data-ac-oside="b">${esc(isAr ? 'الأسود' : 'Black')}</button>
        </div>` : ''}
      </div>

      ${renderBoardHtml(chess, rt.orientation, ctx.pieceSet, ctx.boardStyle, ctx.coordinates, {
        selected: rt.selected,
        legalTargets: rt.legalTargets,
        lastMove,
        arrow: hintArrow,
        locked: isPlayerLocked,
      })}
      ${promoOverlay}

      <div class="ac-status ${rt.feedback === 'wrong' ? 'err' : rt.feedback === 'complete' || rt.feedback === 'correct' ? 'ok' : ''}" role="status">
        ${esc(noteText)}
      </div>

      <div class="ac-notation" dir="ltr">${notationHtml}</div>

      <div class="ac-controls">
        <button type="button" class="btn small" id="ac-op-prev" ${rt.step <= 0 ? 'disabled' : ''}>${esc(isAr ? 'السابق' : 'Prev')}</button>
        <button type="button" class="btn small" id="ac-op-next" ${done ? 'disabled' : ''}>${esc(isAr ? 'التالي' : 'Next')}</button>
        <button type="button" class="btn small" id="ac-op-hint" ${done ? 'disabled' : ''}>${esc(isAr ? 'تلميح' : 'Hint')}</button>
        <button type="button" class="btn small" id="ac-op-flip">${esc(isAr ? 'قلب' : 'Flip')}</button>
        <button type="button" class="btn small" id="ac-op-reset">${esc(isAr ? 'إعادة' : 'Reset')}</button>
      </div>

      <div class="ac-lesson-cards">
        <div class="ac-info-box"><strong>${esc(isAr ? 'خطة الأبيض' : 'White Plan')}</strong><p>${esc(isAr ? rt.lesson.whitePlanAr : rt.lesson.whitePlanEn)}</p></div>
        <div class="ac-info-box"><strong>${esc(isAr ? 'خطة الأسود' : 'Black Plan')}</strong><p>${esc(isAr ? rt.lesson.blackPlanAr : rt.lesson.blackPlanEn)}</p></div>
        <div class="ac-info-box warn"><strong>${esc(isAr ? 'خطأ شائع' : 'Common Mistake')}</strong><p>${esc(isAr ? rt.lesson.mistakeAr : rt.lesson.mistakeEn)}</p></div>
      </div>
    </div>`;

  bindBoardEvents(root, chess, isPlayerLocked, (sq) => {
    if (rt.pendingPromo) return;
    if (rt.selected && rt.legalTargets.includes(sq)) {
      applyOpeningMove(rt.selected, sq);
      return;
    }
    const piece = chess.get(sq);
    if (piece && piece.color === chess.turn()) {
      rt.selected = sq;
      rt.legalTargets = chess.moves({ square: sq, verbose: true }).map((m) => m.to);
      currentCtx?.onSound?.('select');
      rerender();
    } else if (rt.selected) {
      rt.selected = null;
      rt.legalTargets = [];
      rerender();
    }
  }, (from, to) => {
    if (isPlayerLocked || rt.pendingPromo) return;
    const legal = chess.moves({ square: from, verbose: true });
    if (!legal.some((m) => m.to === to)) {
      rt.selected = null;
      rt.legalTargets = [];
      rerender();
      return;
    }
    applyOpeningMove(from, to);
  });

  root.querySelector('#ac-back-hub')?.addEventListener('click', () => {
    clearAcademyTimers();
    activeView = 'hub';
    rerender();
  });
  root.querySelectorAll<HTMLButtonElement>('[data-ac-omode]').forEach((b) => {
    b.addEventListener('click', () => startOpening(rt.lesson, b.dataset.acOmode === 'practice' ? 'practice' : 'guided', rt.side));
  });
  root.querySelectorAll<HTMLButtonElement>('[data-ac-oside]').forEach((b) => {
    b.addEventListener('click', () => startOpening(rt.lesson, rt.mode, b.dataset.acOside === 'b' ? 'b' : 'w'));
  });
  root.querySelectorAll<HTMLButtonElement>('[data-ac-step]').forEach((b) => {
    b.addEventListener('click', () => {
      clearAcademyTimers();
      rt.step = Number(b.dataset.acStep);
      rt.selected = null;
      rt.legalTargets = [];
      rt.hintOn = false;
      rt.feedback = rt.step >= rt.lesson.moves.length ? 'complete' : 'idle';
      rt.feedbackText = '';
      rerender();
    });
  });
  root.querySelector('#ac-op-prev')?.addEventListener('click', () => {
    clearAcademyTimers();
    rt.step = Math.max(0, rt.step - 1);
    rt.selected = null;
    rt.legalTargets = [];
    rt.feedback = 'idle';
    rt.feedbackText = '';
    rt.hintOn = false;
    rerender();
  });
  root.querySelector('#ac-op-next')?.addEventListener('click', () => {
    clearAcademyTimers();
    if (rt.step < rt.lesson.moves.length) {
      rt.step += 1;
      rt.selected = null;
      rt.legalTargets = [];
      rt.hintOn = false;
      rt.feedback = rt.step >= rt.lesson.moves.length ? 'complete' : 'idle';
      rt.feedbackText = '';
      rerender();
    }
  });
  root.querySelector('#ac-op-hint')?.addEventListener('click', () => {
    rt.hintOn = true;
    rerender();
  });
  root.querySelector('#ac-op-flip')?.addEventListener('click', () => {
    rt.orientation = rt.orientation === 'w' ? 'b' : 'w';
    rerender();
  });
  root.querySelector('#ac-op-reset')?.addEventListener('click', () => startOpening(rt.lesson, rt.mode, rt.side));
  root.querySelectorAll<HTMLButtonElement>('[data-ac-promo]').forEach((b) => {
    b.addEventListener('click', () => {
      if (!rt.pendingPromo) return;
      applyOpeningMove(rt.pendingPromo.from, rt.pendingPromo.to, b.dataset.acPromo as PieceSymbol);
    });
  });
}

function bindBoardEvents(
  root: HTMLElement,
  chess: Chess,
  locked: boolean,
  onTapSquare: (sq: Square) => void,
  onDropMove: (from: Square, to: Square) => void,
): void {
  const board = root.querySelector<HTMLElement>('[data-ac-board="1"]');
  if (!board || locked) return;

  board.querySelectorAll<HTMLButtonElement>('[data-ac-sq]').forEach((btn) => {
    const sq = btn.dataset.acSq as Square;
    btn.addEventListener('click', () => onTapSquare(sq));
    btn.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const pc = chess.get(sq);
      if (pc && pc.color === chess.turn()) {
        dragFrom = sq;
      }
    });
    btn.addEventListener('pointerup', () => {
      if (dragFrom && dragFrom !== sq) {
        const from = dragFrom;
        dragFrom = null;
        onDropMove(from, sq);
      } else {
        dragFrom = null;
      }
    });
  });
}

function rerender(): void {
  if (!currentRoot || !currentCtx) return;
  if (activeView === 'puzzle') renderPuzzleView(currentRoot, currentCtx);
  else if (activeView === 'opening') renderOpeningView(currentRoot, currentCtx);
  else renderHub(currentRoot, currentCtx);
}

export function mountAcademy(root: HTMLElement, ctx: AcademyContext): void {
  currentRoot = root;
  currentCtx = ctx;
  rerender();
}
