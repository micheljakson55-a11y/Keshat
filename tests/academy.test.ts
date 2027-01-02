import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import {
  ACADEMY_PUZZLES,
  OPENING_LESSONS,
  THEME_INFO,
  accuracyPercent,
  academyThemes,
  cleanAccuracyPercent,
  createOpeningState,
  createPuzzleSession,
  emptyProgress,
  expectedMoveUci,
  explainPuzzleAr,
  getHint,
  getOpeningById,
  getPuzzleById,
  isOpeningComplete,
  openingFenAt,
  openingGoTo,
  openingNext,
  openingPrev,
  openingProgressPercent,
  openingSanList,
  openingStep,
  primaryTheme,
  puzzlesByBand,
  puzzlesByTheme,
  ratingBand,
  recordPuzzleResult,
  remainingSolutionSan,
  requestHint,
  sessionOutcome,
  tryPuzzleMove,
} from '../src/client/academy.js';

const REQUIRED_OPENING_IDS = [
  'italian',
  'ruy-lopez',
  'queens-gambit-accepted',
  'london-system',
  'scotch',
  'english',
  'sicilian-najdorf',
  'french',
  'caro-kann',
  'kings-indian',
  'queens-gambit-declined',
  'scandinavian',
];

const CORE_THEMES = [
  'mateIn1',
  'mateIn2',
  'fork',
  'pin',
  'skewer',
  'discoveredAttack',
  'deflection',
  'defensiveMove',
];

describe('academy puzzles catalogue', () => {
  it('has 240+ real puzzles, unique ids, 60 per rating band', () => {
    expect(ACADEMY_PUZZLES.length).toBeGreaterThanOrEqual(200);
    expect(new Set(ACADEMY_PUZZLES.map((p) => p.id)).size).toBe(
      ACADEMY_PUZZLES.length,
    );
    for (const band of ['under1000', '1000-1399', '1400-1799', '1800plus'] as const)
      expect(puzzlesByBand(band).length, band).toBe(60);
  });

  it('ratingBand boundaries', () => {
    expect(ratingBand(999)).toBe('under1000');
    expect(ratingBand(1000)).toBe('1000-1399');
    expect(ratingBand(1399)).toBe('1000-1399');
    expect(ratingBand(1400)).toBe('1400-1799');
    expect(ratingBand(1799)).toBe('1400-1799');
    expect(ratingBand(1800)).toBe('1800plus');
  });

  it('covers core themes with a healthy count each', () => {
    for (const theme of CORE_THEMES)
      expect(puzzlesByTheme(theme).length, theme).toBeGreaterThanOrEqual(10);
    expect(academyThemes().length).toBeGreaterThanOrEqual(30);
  });

  it('every puzzle FEN is valid and the full UCI solution is a legal sequence', () => {
    for (const puzzle of ACADEMY_PUZZLES) {
      const chess = new Chess(puzzle.fen); // throws on invalid FEN
      expect(puzzle.moves.length, puzzle.id).toBeGreaterThanOrEqual(2);
      expect(puzzle.moves.length % 2, puzzle.id).toBe(0); // ends with player
      for (const uci of puzzle.moves) {
        expect(uci, puzzle.id).toMatch(/^[a-h][1-8][a-h][1-8][qrbn]?$/);
        // chess.js throws on an illegal move
        chess.move({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          promotion: uci[4] as 'q' | 'r' | 'b' | 'n' | undefined,
        });
      }
    }
  });

  it('mate puzzles really end in checkmate', () => {
    const mates = ACADEMY_PUZZLES.filter((p) => p.themes.includes('mate'));
    expect(mates.length).toBeGreaterThan(30);
    for (const puzzle of mates) {
      const chess = new Chess(puzzle.fen);
      for (const uci of puzzle.moves)
        chess.move({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          promotion: uci[4] as 'q' | 'r' | 'b' | 'n' | undefined,
        });
      expect(chess.isCheckmate(), puzzle.id).toBe(true);
    }
  });

  it('every theme present has Arabic + English explanation info', () => {
    for (const { theme } of academyThemes()) {
      const info = THEME_INFO[theme];
      expect(info, theme).toBeDefined();
      expect(info.nameAr.length, theme).toBeGreaterThan(0);
      expect(info.nameEn.length, theme).toBeGreaterThan(0);
      expect(info.explanationAr.length, theme).toBeGreaterThan(10);
    }
  });

  it('explainPuzzleAr returns Arabic lines from theme metadata', () => {
    for (const puzzle of ACADEMY_PUZZLES.slice(0, 40)) {
      const lines = explainPuzzleAr(puzzle);
      expect(lines.length).toBeGreaterThanOrEqual(1);
      expect(lines.length).toBeLessThanOrEqual(3);
      expect(lines[0]).toContain(THEME_INFO[primaryTheme(puzzle)].nameAr);
    }
  });

  it('getPuzzleById round-trips', () => {
    const first = ACADEMY_PUZZLES[0];
    expect(getPuzzleById(first.id)).toEqual(first);
    expect(getPuzzleById('no-such-id')).toBeUndefined();
  });
});

describe('puzzle session logic (Lichess format)', () => {
  const puzzle = ACADEMY_PUZZLES.find((p) => p.moves.length >= 4)!;

  it('applies opponent first move; player to move is moves[1]', () => {
    const session = createPuzzleSession(puzzle);
    expect(session.opponentFirstMoveUci).toBe(puzzle.moves[0]);
    expect(expectedMoveUci(session)).toBe(puzzle.moves[1]);
    expect(session.fen).not.toBe(puzzle.fen);
    expect(new Chess(session.fen).turn()).toBe(puzzle.playerColor);
    expect(session.status).toBe('playing');
  });

  it('correct move auto-plays opponent reply and advances two plies', () => {
    const session = createPuzzleSession(puzzle);
    const outcome = tryPuzzleMove(session, puzzle.moves[1]);
    expect(outcome.result).toBe('correct');
    expect(outcome.opponentReplyUci).toBe(puzzle.moves[2]);
    expect(outcome.session.plyIndex).toBe(3);
    expect(expectedMoveUci(outcome.session)).toBe(puzzle.moves[3]);
    expect(outcome.session.mistakes).toBe(0);
    // original session untouched (pure)
    expect(session.plyIndex).toBe(1);
  });

  it('playing the whole solution solves the puzzle', () => {
    let session = createPuzzleSession(puzzle);
    for (let i = 1; i < puzzle.moves.length; i += 2) {
      const outcome = tryPuzzleMove(session, puzzle.moves[i]);
      expect(outcome.result).toBe('correct');
      session = outcome.session;
    }
    expect(session.status).toBe('solved');
    expect(expectedMoveUci(session)).toBeNull();
    expect(tryPuzzleMove(session, 'e2e4').result).toBe('already-solved');
  });

  it('legal-but-wrong move counts a mistake and keeps the board', () => {
    const session = createPuzzleSession(puzzle);
    const chess = new Chess(session.fen);
    const wrong = chess
      .moves({ verbose: true })
      .map((m) => `${m.from}${m.to}${m.promotion ?? ''}`)
      .find((uci) => uci !== puzzle.moves[1] && uci !== `${puzzle.moves[1]}q`);
    expect(wrong).toBeDefined();
    const outcome = tryPuzzleMove(session, wrong!);
    expect(outcome.result).toBe('wrong');
    expect(outcome.session.mistakes).toBe(1);
    expect(outcome.session.fen).toBe(session.fen);
    expect(outcome.completed).toBe(false);
  });

  it('illegal / malformed moves are rejected without a mistake', () => {
    const session = createPuzzleSession(puzzle);
    for (const bad of ['e2e9', 'zzzz', '', 'a1a1']) {
      const outcome = tryPuzzleMove(session, bad);
      expect(outcome.result, bad).toBe('illegal');
      expect(outcome.session.mistakes).toBe(0);
    }
  });

  it('every bundled puzzle is solvable through the session API', () => {
    for (const p of ACADEMY_PUZZLES) {
      let session = createPuzzleSession(p);
      for (let i = 1; i < p.moves.length; i += 2) {
        const outcome = tryPuzzleMove(session, p.moves[i]);
        expect(outcome.result, `${p.id} ply ${i}`).toBe('correct');
        session = outcome.session;
      }
      expect(session.status, p.id).toBe('solved');
    }
  });

  it('remainingSolutionSan matches the remaining plies', () => {
    const session = createPuzzleSession(puzzle);
    const sans = remainingSolutionSan(session);
    expect(sans.length).toBe(puzzle.moves.length - 1);
    expect(sans.every((s) => s.length >= 2)).toBe(true);
  });
});

describe('hint ladder', () => {
  const puzzle = ACADEMY_PUZZLES.find((p) => p.moves.length >= 4)!;

  it('levels 1-4 reveal progressively more', () => {
    const session = createPuzzleSession(puzzle);
    const expected = puzzle.moves[1];

    const h1 = getHint(session, 1)!;
    expect(h1.textAr).toContain('تلميح');
    expect(h1.fromSquare).toBeUndefined();
    expect(h1.solutionUci).toBeUndefined();

    const h2 = getHint(session, 2)!;
    expect(h2.fromSquare).toBe(expected.slice(0, 2));
    expect(h2.piece).toBeDefined();
    expect(h2.toSquare).toBeUndefined();

    const h3 = getHint(session, 3)!;
    expect(h3.fromSquare).toBe(expected.slice(0, 2));
    expect(h3.textAr).toContain(expected[2]); // target file only
    expect(h3.toSquare).toBeUndefined();

    const h4 = getHint(session, 4)!;
    expect(h4.fromSquare).toBe(expected.slice(0, 2));
    expect(h4.toSquare).toBe(expected.slice(2, 4));
    expect(h4.solutionUci).toEqual(puzzle.moves.slice(1));
    expect(h4.solutionSan!.length).toBe(puzzle.moves.length - 1);
  });

  it('requestHint walks 1→4, caps, and counts hints used', () => {
    let session = createPuzzleSession(puzzle);
    for (const level of [1, 2, 3, 4, 4]) {
      const r = requestHint(session);
      expect(r.hint!.level).toBe(level);
      session = r.session;
    }
    expect(session.hintsUsed).toBe(4);
  });

  it('no hint once solved', () => {
    let session = createPuzzleSession(puzzle);
    for (let i = 1; i < puzzle.moves.length; i += 2)
      session = tryPuzzleMove(session, puzzle.moves[i]).session;
    expect(getHint(session, 1)).toBeNull();
    expect(requestHint(session).hint).toBeNull();
  });
});

describe('academy progress', () => {
  it('empty progress has zero accuracy', () => {
    const p = emptyProgress();
    expect(accuracyPercent(p)).toBe(0);
    expect(cleanAccuracyPercent(p)).toBe(0);
  });

  it('recordPuzzleResult aggregates overall, band and theme (purely)', () => {
    const puzzle = ACADEMY_PUZZLES[0];
    const start = emptyProgress();
    let p = recordPuzzleResult(start, puzzle, {
      solved: true,
      mistakes: 0,
      hintsUsed: 0,
    });
    p = recordPuzzleResult(p, puzzle, {
      solved: false,
      mistakes: 3,
      hintsUsed: 2,
    });
    expect(start.attempted).toBe(0); // input untouched
    expect(p.attempted).toBe(2);
    expect(p.solved).toBe(1);
    expect(p.solvedClean).toBe(1);
    expect(p.totalMistakes).toBe(3);
    expect(p.totalHints).toBe(2);
    expect(accuracyPercent(p)).toBe(50);
    expect(cleanAccuracyPercent(p)).toBe(50);
    expect(p.byBand[puzzle.band]).toEqual({ attempted: 2, solved: 1 });
    for (const theme of puzzle.themes)
      expect(p.byTheme[theme]).toEqual({ attempted: 2, solved: 1 });
  });

  it('sessionOutcome reflects a finished session', () => {
    const puzzle = ACADEMY_PUZZLES.find((p) => p.moves.length === 2)!;
    const session = tryPuzzleMove(
      createPuzzleSession(puzzle),
      puzzle.moves[1],
    ).session;
    expect(sessionOutcome(session)).toEqual({
      solved: true,
      mistakes: 0,
      hintsUsed: 0,
    });
  });
});

describe('opening lessons', () => {
  it('has exactly the 12 required famous openings', () => {
    expect(OPENING_LESSONS.length).toBe(12);
    expect(OPENING_LESSONS.map((o) => o.id).sort()).toEqual(
      [...REQUIRED_OPENING_IDS].sort(),
    );
  });

  it('every opening line is fully legal SAN from the start position', () => {
    for (const lesson of OPENING_LESSONS) {
      const chess = new Chess();
      expect(lesson.moves.length, lesson.id).toBeGreaterThanOrEqual(10);
      for (const move of lesson.moves) {
        // chess.js throws on illegal/ambiguous SAN
        const played = chess.move(move.san);
        expect(played.san.replace(/[+#]$/, ''), `${lesson.id} ${move.san}`).toBe(
          move.san,
        );
        expect(move.noteAr.length, `${lesson.id} ${move.san}`).toBeGreaterThan(5);
      }
    }
  });

  it('every lesson has names, idea, plans, mistakes and recap in Arabic', () => {
    for (const lesson of OPENING_LESSONS) {
      expect(lesson.nameAr.length, lesson.id).toBeGreaterThan(3);
      expect(lesson.nameEn.length, lesson.id).toBeGreaterThan(3);
      expect(lesson.eco, lesson.id).toMatch(/^[A-E]\d{2}$/);
      expect(lesson.ideaAr.length, lesson.id).toBeGreaterThan(20);
      expect(lesson.ideaEn.length, lesson.id).toBeGreaterThan(20);
      expect(lesson.plansWhiteAr.length, lesson.id).toBeGreaterThanOrEqual(3);
      expect(lesson.plansBlackAr.length, lesson.id).toBeGreaterThanOrEqual(3);
      expect(lesson.commonMistakesAr.length, lesson.id).toBeGreaterThanOrEqual(3);
      expect(lesson.recapAr.length, lesson.id).toBeGreaterThan(20);
    }
  });

  it('navigation helpers clamp, step and report progress', () => {
    const lesson = getOpeningById('italian')!;
    let state = createOpeningState(lesson);
    expect(state.ply).toBe(0);
    expect(openingProgressPercent(lesson, state)).toBe(0);
    expect(isOpeningComplete(lesson, state)).toBe(false);

    state = openingPrev(lesson, state); // clamped at 0
    expect(state.ply).toBe(0);

    state = openingNext(lesson, state);
    expect(state.ply).toBe(1);

    state = openingGoTo(lesson, state, 999); // clamped at end
    expect(state.ply).toBe(lesson.moves.length);
    expect(isOpeningComplete(lesson, state)).toBe(true);
    expect(openingProgressPercent(lesson, state)).toBe(100);
    expect(openingNext(lesson, state).ply).toBe(lesson.moves.length);
  });

  it('openingFenAt / openingStep agree with chess.js replay', () => {
    const lesson = getOpeningById('sicilian-najdorf')!;
    expect(openingFenAt(lesson, 0)).toBe(new Chess().fen());
    const chess = new Chess();
    for (const san of openingSanList(lesson)) chess.move(san);
    expect(openingFenAt(lesson, lesson.moves.length)).toBe(chess.fen());
    expect(openingFenAt(lesson, 999)).toBe(chess.fen()); // clamped

    const start = openingStep(lesson, createOpeningState(lesson));
    expect(start.lastMove).toBeNull();
    expect(start.nextMoveSan).toBe('e4');
    expect(start.complete).toBe(false);

    const afterE4 = openingStep(lesson, { lessonId: lesson.id, ply: 1 });
    expect(afterE4.lastMove?.san).toBe('e4');
    expect(afterE4.lastMove?.uci).toBe('e2e4');
    expect(afterE4.lastMove?.noteAr.length).toBeGreaterThan(5);
    expect(afterE4.nextMoveSan).toBe('c5');
  });
});
