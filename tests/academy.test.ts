import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import { ACADEMY_PUZZLES, OPENING_LESSONS } from '../src/client/academy-data';
import { evaluatePuzzleMove } from '../src/client/academy';

// AI Studio rewrite (ca38189): academy is a self-contained lazy module with
// 24 handcrafted puzzles + 12 opening lessons (was 240 Lichess CC0 puzzles).
describe('academy data', () => {
  it('has puzzles across bands and 12 openings, all with Arabic text', () => {
    expect(ACADEMY_PUZZLES.length).toBeGreaterThanOrEqual(20);
    expect(OPENING_LESSONS.length).toBe(12);
    for (const p of ACADEMY_PUZZLES) {
      expect(p.titleAr.length).toBeGreaterThan(0);
      expect(p.explanationAr.length).toBeGreaterThan(0);
      expect(p.solution.length).toBeGreaterThan(0);
    }
  });

  it('every puzzle FEN is valid and its full solution is legal', () => {
    for (const p of ACADEMY_PUZZLES) {
      const chess = new Chess(p.fen);
      for (const uci of p.solution) {
        const move = chess.move({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          promotion: uci[4] as 'q' | undefined,
        });
        expect(move, `${p.id} ${uci}`).toBeTruthy();
      }
      if (p.themes.includes('mateIn1') || p.themes.includes('mateIn2')) {
        expect(chess.isCheckmate(), p.id).toBe(true);
      }
    }
  });

  it('every opening line is legal SAN from the start position', () => {
    for (const o of OPENING_LESSONS) {
      const chess = new Chess();
      for (const san of o.moves) expect(chess.move(san), `${o.id} ${san}`).toBeTruthy();
      expect(o.stepNotesAr.length).toBe(o.moves.length);
    }
  });

  it('evaluatePuzzleMove: correct solves, illegal ignored', () => {
    const p = ACADEMY_PUZZLES[0];
    const chess = new Chess(p.fen);
    const uci = p.solution[0];
    const ok = evaluatePuzzleMove(p, chess, 0, uci.slice(0, 2) as never, uci.slice(2, 4) as never);
    expect(['correct', 'solved']).toContain(ok.outcome);
    const illegal = evaluatePuzzleMove(p, chess, 0, 'a1' as never, 'a1' as never);
    expect(illegal.outcome).toBe('illegal');
  });
});
