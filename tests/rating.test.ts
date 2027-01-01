import { describe, expect, it } from 'vitest';
import {
  createCategoryRatings,
  defaultRating,
  ensureCategoryRatings,
  expectedScore,
  formatRating,
  isProvisional,
  updateAfterGame,
  updateCategoryRating,
  updateRating,
  updateRatingSingle,
  type Rating,
} from '../src/shared/index.js';

describe('Glicko-2', () => {
  it("reproduces Glickman's worked example", () => {
    // Player 1500 / RD 200 / vol 0.06 beats 1400/RD30, loses to 1550/RD100
    // and 1700/RD300 in one rating period (tau = 0.5).
    // Expected per the paper: rating ≈ 1464.06, RD ≈ 151.52, vol ≈ 0.05999.
    const player: Rating = { rating: 1500, rd: 200, volatility: 0.06, games: 0 };
    const updated = updateRating(player, [
      { rating: 1400, rd: 30, score: 1 },
      { rating: 1550, rd: 100, score: 0 },
      { rating: 1700, rd: 300, score: 0 },
    ]);
    expect(updated.rating).toBeCloseTo(1464.06, 1);
    expect(updated.rd).toBeCloseTo(151.52, 1);
    expect(updated.volatility).toBeCloseTo(0.05999, 4);
    expect(updated.games).toBe(3);
  });

  it('rating goes up on a win vs an equal, down on a loss, flat on a draw', () => {
    const player: Rating = { rating: 1500, rd: 100, volatility: 0.06, games: 50 };
    const opponent = { rating: 1500, rd: 100 };
    expect(updateRatingSingle(player, opponent, 1).rating).toBeGreaterThan(1500);
    expect(updateRatingSingle(player, opponent, 0).rating).toBeLessThan(1500);
    expect(updateRatingSingle(player, opponent, 0.5).rating).toBeCloseTo(1500, 6);
  });

  it('beating a stronger player gains more than beating a weaker one', () => {
    const player: Rating = { rating: 1500, rd: 80, volatility: 0.06, games: 100 };
    const vsStrong = updateRatingSingle(player, { rating: 1900, rd: 80 }, 1);
    const vsWeak = updateRatingSingle(player, { rating: 1100, rd: 80 }, 1);
    expect(vsStrong.rating).toBeGreaterThan(vsWeak.rating);
  });

  it('new players move fast: high RD means big swings that then settle', () => {
    const rookie = defaultRating(); // 1500 / 350 / 0.06
    const afterWin = updateRatingSingle(rookie, { rating: 1500, rd: 60 }, 1);
    expect(afterWin.rating).toBeGreaterThan(1600);
    expect(afterWin.rd).toBeLessThan(rookie.rd);
    expect(afterWin.games).toBe(1);
  });

  it('an empty rating period inflates RD but keeps the rating', () => {
    const player: Rating = { rating: 1700, rd: 60, volatility: 0.06, games: 80 };
    const idle = updateRating(player, []);
    expect(idle.rating).toBe(1700);
    expect(idle.rd).toBeGreaterThan(60);
    expect(idle.games).toBe(80);
  });

  it('updateAfterGame updates both sides from pre-game ratings', () => {
    const a: Rating = { rating: 1600, rd: 70, volatility: 0.06, games: 60 };
    const b: Rating = { rating: 1400, rd: 70, volatility: 0.06, games: 60 };
    const [newA, newB] = updateAfterGame(a, b, 0); // upset: B wins
    expect(newA.rating).toBeLessThan(1600);
    expect(newB.rating).toBeGreaterThan(1400);
    // The underdog gains more than the favourite loses is not required by
    // Glicko, but with equal RDs the swings should be near-mirror images.
    expect(Math.abs(1600 - newA.rating - (newB.rating - 1400))).toBeLessThan(1);
    expect(newA.games).toBe(61);
    expect(newB.games).toBe(61);
  });

  it('expectedScore is 0.5 between equals and favours the stronger player', () => {
    expect(expectedScore({ rating: 1500, rd: 100 }, { rating: 1500, rd: 100 })).toBeCloseTo(0.5);
    expect(expectedScore({ rating: 1900, rd: 60 }, { rating: 1500, rd: 60 })).toBeGreaterThan(0.85);
    expect(expectedScore({ rating: 1100, rd: 60 }, { rating: 1500, rd: 60 })).toBeLessThan(0.15);
  });

  it('rejects invalid scores and RDs', () => {
    const player = defaultRating();
    expect(() => updateRatingSingle(player, { rating: 1500, rd: 0 }, 1)).toThrow(RangeError);
    expect(() =>
      updateRating(player, [{ rating: 1500, rd: 100, score: 2 as 0 | 0.5 | 1 }]),
    ).toThrow(RangeError);
  });
});

describe('provisional ratings and display', () => {
  it('new players are provisional; established low-RD players are not', () => {
    expect(isProvisional(defaultRating())).toBe(true);
    expect(isProvisional({ rating: 1800, rd: 55, volatility: 0.06, games: 120 })).toBe(false);
  });

  it('provisional while RD > 110 OR fewer than 30 games', () => {
    // Low RD but only 10 games: still provisional.
    expect(isProvisional({ rating: 1600, rd: 60, volatility: 0.06, games: 10 })).toBe(true);
    // Many games but RD crept back up after inactivity: provisional again.
    expect(isProvisional({ rating: 1600, rd: 150, volatility: 0.06, games: 200 })).toBe(true);
    expect(isProvisional({ rating: 1600, rd: 110, volatility: 0.06, games: 30 })).toBe(false);
  });

  it('formats with a ? suffix while provisional, rounded', () => {
    expect(formatRating(defaultRating())).toBe('1500?');
    expect(formatRating({ rating: 1873.6, rd: 50, volatility: 0.06, games: 90 })).toBe('1874');
  });
});

describe('per-category ratings', () => {
  it('categories are independent: a blitz win does not move bullet', () => {
    const ratings = createCategoryRatings();
    const updated = updateCategoryRating(ratings, 'blitz', { rating: 1500, rd: 60 }, 1);
    expect(updated.blitz.rating).toBeGreaterThan(1500);
    expect(updated.blitz.games).toBe(1);
    expect(updated.bullet).toEqual(defaultRating());
    expect(updated.rapid).toEqual(defaultRating());
    expect(updated.classical).toEqual(defaultRating());
    // Input map is not mutated.
    expect(ratings.blitz).toEqual(defaultRating());
  });

  it('ensureCategoryRatings fills missing categories from a partial record', () => {
    const blitz: Rating = { rating: 1720, rd: 65, volatility: 0.05, games: 88 };
    const filled = ensureCategoryRatings({ blitz });
    expect(filled.blitz).toEqual(blitz);
    expect(filled.bullet).toEqual(defaultRating());
    expect(ensureCategoryRatings(undefined)).toEqual(createCategoryRatings());
    expect(ensureCategoryRatings(null)).toEqual(createCategoryRatings());
  });
});
