/**
 * Glicko-2 edge cases: RD inflation cap, extreme rating gaps, provisional
 * boundaries, per-category independence, invalid input.
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_RD,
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

const established = (rating: number): Rating => ({
  rating,
  rd: 50,
  volatility: 0.06,
  games: 500,
});

describe('RD inflation cap', () => {
  it('idle periods inflate RD monotonically but never past MAX_RD', () => {
    let player: Rating = { rating: 1700, rd: 60, volatility: 0.06, games: 80 };
    let previous = player.rd;
    for (let period = 0; period < 2000; period++) {
      player = updateRating(player, []);
      expect(player.rd).toBeGreaterThanOrEqual(previous);
      expect(player.rd).toBeLessThanOrEqual(MAX_RD);
      expect(player.rating).toBe(1700);
      expect(player.games).toBe(80);
      previous = player.rd;
    }
    expect(player.rd).toBe(MAX_RD);
  });

  it('a brand-new player (RD already at cap) does not inflate further', () => {
    const idle = updateRating(defaultRating(), []);
    expect(idle.rd).toBe(MAX_RD);
    expect(MAX_RD).toBe(350);
  });

  it('RD after a played period is also capped', () => {
    // Huge volatility would inflate phi* far past the cap before step 7.
    const wild: Rating = { rating: 1500, rd: 350, volatility: 2, games: 0 };
    const updated = updateRatingSingle(wild, { rating: 1500, rd: 350 }, 0.5);
    expect(updated.rd).toBeLessThanOrEqual(MAX_RD);
    expect(Number.isFinite(updated.rating)).toBe(true);
  });

  it('ensureCategoryRatings clamps a stored RD above the cap', () => {
    const filled = ensureCategoryRatings({
      blitz: { rating: 1700, rd: 900, volatility: 0.06, games: 10 },
    });
    expect(filled.blitz.rd).toBe(MAX_RD);
  });
});

describe('extreme rating gaps', () => {
  it('expected score stays inside (0, 1) and is monotone in the gap', () => {
    const gaps = [0, 100, 400, 1000, 2000, 4000];
    let previous = 0;
    for (const gap of gaps) {
      const e = expectedScore({ rating: 1500 + gap, rd: 50 }, { rating: 1500, rd: 50 });
      expect(e).toBeGreaterThan(0);
      expect(e).toBeLessThan(1);
      expect(e).toBeGreaterThan(previous);
      previous = e;
    }
    expect(expectedScore({ rating: 3000, rd: 50 }, { rating: 500, rd: 50 })).toBeGreaterThan(0.999);
    expect(expectedScore({ rating: 500, rd: 50 }, { rating: 3000, rd: 50 })).toBeLessThan(0.001);
  });

  it('a huge favourite gains almost nothing for winning, loses a lot for losing', () => {
    const favourite = established(2800);
    const underdog = { rating: 800, rd: 50 };
    const win = updateRatingSingle(favourite, underdog, 1);
    const draw = updateRatingSingle(favourite, underdog, 0.5);
    const loss = updateRatingSingle(favourite, underdog, 0);
    expect(win.rating).toBeGreaterThan(2800);
    expect(win.rating - 2800).toBeLessThan(1);
    expect(draw.rating).toBeLessThan(2800);
    expect(2800 - loss.rating).toBeGreaterThan(10);
    for (const r of [win, draw, loss]) {
      expect(Number.isFinite(r.rating)).toBe(true);
      expect(Number.isFinite(r.rd)).toBe(true);
      expect(r.volatility).toBeGreaterThan(0);
      expect(r.games).toBe(501);
    }
  });

  it('a huge underdog gains a lot for winning; both sides stay finite', () => {
    const [underdog, favourite] = updateAfterGame(established(800), established(2800), 1);
    expect(underdog.rating - 800).toBeGreaterThan(10);
    expect(favourite.rating).toBeLessThan(2800);
    expect(Number.isFinite(underdog.volatility)).toBe(true);
  });

  it('drawing a much stronger player gains rating, drawing a weaker loses it', () => {
    const player: Rating = { rating: 1500, rd: 80, volatility: 0.06, games: 100 };
    expect(updateRatingSingle(player, { rating: 2100, rd: 80 }, 0.5).rating).toBeGreaterThan(1500);
    expect(updateRatingSingle(player, { rating: 900, rd: 80 }, 0.5).rating).toBeLessThan(1500);
  });

  it('repeated upsets keep volatility and RD finite and positive', () => {
    let player = defaultRating();
    for (let i = 0; i < 30; i++) {
      player = updateRatingSingle(player, { rating: 2400, rd: 60 }, 1);
      expect(Number.isFinite(player.rating)).toBe(true);
      expect(player.rd).toBeGreaterThan(0);
      expect(player.rd).toBeLessThanOrEqual(MAX_RD);
      expect(player.volatility).toBeGreaterThan(0);
      expect(Number.isFinite(player.volatility)).toBe(true);
    }
    expect(player.rating).toBeGreaterThan(2000);
    expect(player.games).toBe(30);
  });

  it('RD shrinks as established play continues, never to zero', () => {
    let player = defaultRating();
    let previous = player.rd;
    for (let i = 0; i < 50; i++) {
      player = updateRatingSingle(player, { rating: player.rating, rd: 80 }, i % 2 === 0 ? 1 : 0);
      expect(player.rd).toBeGreaterThan(0);
      previous = player.rd;
    }
    expect(previous).toBeLessThan(100);
  });
});

describe('provisional boundaries', () => {
  const at = (rd: number, games: number): Rating => ({ rating: 1600, rd, volatility: 0.06, games });

  it('RD exactly 110 with exactly 30 games is established', () => {
    expect(isProvisional(at(110, 30))).toBe(false);
    expect(formatRating(at(110, 30))).toBe('1600');
  });

  it('a hair over either threshold is provisional', () => {
    expect(isProvisional(at(110.0001, 30))).toBe(true);
    expect(isProvisional(at(110, 29))).toBe(true);
    expect(isProvisional(at(50, 29))).toBe(true); // low RD, too few games
    expect(isProvisional(at(111, 1000))).toBe(true); // many games, RD crept up
    expect(formatRating(at(111, 1000))).toBe('1600?');
  });

  it('a new player becomes established through play', () => {
    let player = defaultRating();
    expect(isProvisional(player)).toBe(true);
    for (let i = 0; i < 60 && isProvisional(player); i++) {
      player = updateRatingSingle(player, { rating: 1500, rd: 70 }, 0.5);
    }
    expect(isProvisional(player)).toBe(false);
    expect(player.games).toBeGreaterThanOrEqual(30);
    expect(player.rd).toBeLessThanOrEqual(110);
  });
});

describe('category independence', () => {
  it('updating each category in turn leaves the others untouched', () => {
    let ratings = createCategoryRatings();
    ratings = updateCategoryRating(ratings, 'bullet', { rating: 1500, rd: 60 }, 1);
    expect(ratings.bullet.games).toBe(1);
    expect(ratings.blitz).toEqual(defaultRating());
    ratings = updateCategoryRating(ratings, 'classical', { rating: 1500, rd: 60 }, 0);
    expect(ratings.classical.games).toBe(1);
    expect(ratings.classical.rating).toBeLessThan(1500);
    expect(ratings.bullet.games).toBe(1);
    expect(ratings.rapid).toEqual(defaultRating());
  });

  it('returned maps do not alias the input entries', () => {
    const ratings = createCategoryRatings();
    const updated = updateCategoryRating(ratings, 'blitz', { rating: 1500, rd: 60 }, 1);
    updated.bullet.rating = 9999;
    expect(ratings.bullet.rating).toBe(1500);
  });

  it('ensureCategoryRatings sanitises corrupt partial rows', () => {
    const filled = ensureCategoryRatings({
      blitz: { rating: NaN, rd: -5, volatility: 0, games: -2 } as Rating,
      rapid: 'garbage' as never,
    });
    expect(filled.blitz).toEqual(defaultRating());
    expect(filled.rapid).toEqual(defaultRating());
    // A partially valid row keeps its valid fields.
    const partial = ensureCategoryRatings({
      blitz: { rating: 1720 } as Rating,
    });
    expect(partial.blitz.rating).toBe(1720);
    expect(partial.blitz.rd).toBe(350);
    expect(partial.blitz.games).toBe(0);
  });
});

describe('invalid rating input throws RangeError', () => {
  const player = defaultRating();
  it('non-finite ratings, bad RD/volatility/tau/games', () => {
    expect(() => updateRatingSingle({ ...player, rating: NaN }, { rating: 1500, rd: 60 }, 1)).toThrow(RangeError);
    expect(() => updateRatingSingle(player, { rating: Infinity, rd: 60 }, 1)).toThrow(RangeError);
    expect(() => updateRatingSingle({ ...player, rd: 0 }, { rating: 1500, rd: 60 }, 1)).toThrow(RangeError);
    expect(() => updateRatingSingle({ ...player, rd: -10 }, { rating: 1500, rd: 60 }, 1)).toThrow(RangeError);
    expect(() => updateRatingSingle({ ...player, volatility: 0 }, { rating: 1500, rd: 60 }, 1)).toThrow(RangeError);
    expect(() => updateRatingSingle({ ...player, games: -1 }, { rating: 1500, rd: 60 }, 1)).toThrow(RangeError);
    expect(() => updateRating(player, [{ rating: 1500, rd: 60, score: 1 }], 0)).toThrow(RangeError);
    expect(() => expectedScore({ rating: NaN, rd: 60 }, { rating: 1500, rd: 60 })).toThrow(RangeError);
    expect(() => expectedScore({ rating: 1500, rd: 0 }, { rating: 1500, rd: 60 })).toThrow(RangeError);
  });
});
