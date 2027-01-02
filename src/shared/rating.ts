/**
 * Glicko-2 ratings (Mark Glickman's system, as used by lichess).
 *
 * The unified **overall** rating is the primary, displayed rating: every
 * rated game updates it, whatever the time control. Per-category ratings
 * (bullet / blitz / rapid / classical) are kept alongside for compatibility
 * and detail views. New players pick an experience level that seeds their
 * initial rating (beginner 100 / intermediate 600 / advanced 1200; legacy
 * accounts created without a level started at 1500) with a high rating
 * deviation (RD 350), so early results move the rating quickly — a
 * mis-seeded player calibrates within a few games — and it settles as RD
 * shrinks. Category rows are seeded at the same initial value as overall
 * so no surface ever shows a different starting number.
 *
 * Provisional rule (documented choice): a rating is provisional while
 * `rd > 110` **or** fewer than 30 rated games have been played in the
 * category. Provisional ratings are displayed with a "?" suffix.
 *
 * Reference: http://www.glicko.net/glicko/glicko2.pdf — the worked example
 * from that paper is reproduced as a known-value test in tests/rating.test.ts.
 */
import type { TimeControlCategory } from './types.js';

/** A player's rating in one category. JSON-safe. */
export interface Rating {
  /** Rating points (1500 = new player). */
  rating: number;
  /** Rating deviation: uncertainty. 350 = brand new, ~50 = very established. */
  rd: number;
  /** Volatility: how erratic recent results are. Default 0.06. */
  volatility: number;
  /** Rated games played in this category. */
  games: number;
}

/** One result within a rating period. Score: 1 win, 0.5 draw, 0 loss. */
export interface RatingOpponent {
  rating: number;
  rd: number;
  score: 0 | 0.5 | 1;
}

/** Independent ratings per category. */
export type CategoryRatings = Record<TimeControlCategory, Rating>;

export const DEFAULT_RATING = 1500;
export const DEFAULT_RD = 350;
export const DEFAULT_VOLATILITY = 0.06;
/** System constant τ: constrains volatility change. 0.5 is Glickman's default. */
export const DEFAULT_TAU = 0.5;
/**
 * Hard cap on RD. Inactivity inflation (and the pre-period inflation inside
 * an update) must never push uncertainty past the brand-new-player value:
 * a returning player is at most as unknown as a new one.
 */
export const MAX_RD = DEFAULT_RD;
/** RD above this (or < 30 games) ⇒ provisional. */
export const PROVISIONAL_RD_THRESHOLD = 110;
export const PROVISIONAL_GAMES_THRESHOLD = 30;

const SCALE = 173.7178; // converts between Glicko and Glicko-2 scales
const EPSILON = 0.000001; // convergence tolerance for the volatility iteration

/** Self-declared experience level chosen at account/guest creation. */
export type ExperienceLevel = 'beginner' | 'intermediate' | 'advanced';

export const EXPERIENCE_LEVELS: readonly ExperienceLevel[] = [
  'beginner',
  'intermediate',
  'advanced',
];

/** Initial unified (overall) rating seeded per experience level. */
export const EXPERIENCE_INITIAL_RATING: Record<ExperienceLevel, number> = {
  beginner: 100,
  intermediate: 600,
  advanced: 1200,
};

/** Server-side enum validation for untrusted client input. */
export function isExperienceLevel(raw: unknown): raw is ExperienceLevel {
  return raw === 'beginner' || raw === 'intermediate' || raw === 'advanced';
}

/**
 * Initial rating for a new player. `null`/`undefined` (no level supplied,
 * e.g. a legacy client) keeps the historical 1500 seed; existing accounts
 * are never re-seeded.
 */
export function initialRatingForExperience(
  experience: ExperienceLevel | null | undefined,
): number {
  return experience ? EXPERIENCE_INITIAL_RATING[experience] : DEFAULT_RATING;
}

/** A fresh provisional rating (RD 350) at the given seed value. */
export function defaultRating(seed: number = DEFAULT_RATING): Rating {
  return { rating: seed, rd: DEFAULT_RD, volatility: DEFAULT_VOLATILITY, games: 0 };
}

/** Fresh provisional rating seeded from an experience level. */
export function ratingForExperience(
  experience: ExperienceLevel | null | undefined,
): Rating {
  return defaultRating(initialRatingForExperience(experience));
}

/**
 * Fresh ratings for all four categories, each seeded at the same initial
 * value as the unified overall rating (see header).
 */
export function createCategoryRatings(
  experience?: ExperienceLevel | null,
): CategoryRatings {
  const seed = initialRatingForExperience(experience);
  return {
    bullet: defaultRating(seed),
    blitz: defaultRating(seed),
    rapid: defaultRating(seed),
    classical: defaultRating(seed),
  };
}

/**
 * Fill in any missing categories (e.g. a partial DB row) with defaults.
 * Existing entries are copied, not mutated.
 */
export function ensureCategoryRatings(
  partial: Partial<CategoryRatings> | null | undefined,
): CategoryRatings {
  const base = createCategoryRatings();
  if (!partial) return base;
  for (const category of Object.keys(base) as TimeControlCategory[]) {
    const existing = partial[category];
    if (!existing || typeof existing !== 'object') continue;
    // A partial/corrupt DB row must not smuggle NaN or strings into the
    // rating math: keep only finite numeric fields, default the rest.
    const clean = defaultRating();
    if (Number.isFinite(existing.rating)) clean.rating = existing.rating;
    if (Number.isFinite(existing.rd) && existing.rd > 0) clean.rd = Math.min(existing.rd, MAX_RD);
    if (Number.isFinite(existing.volatility) && existing.volatility > 0) {
      clean.volatility = existing.volatility;
    }
    if (Number.isFinite(existing.games) && existing.games >= 0) {
      clean.games = Math.floor(existing.games);
    }
    base[category] = clean;
  }
  return base;
}

/** Provisional while RD > 110 or fewer than 30 games in the category. */
export function isProvisional(rating: Rating): boolean {
  return rating.rd > PROVISIONAL_RD_THRESHOLD || rating.games < PROVISIONAL_GAMES_THRESHOLD;
}

/** Rounded rating for display, e.g. 1464. */
export function roundRating(rating: Rating): number {
  return Math.round(rating.rating);
}

/** Display string, e.g. "1500?" while provisional, "1873" once established. */
export function formatRating(rating: Rating): string {
  return `${roundRating(rating)}${isProvisional(rating) ? '?' : ''}`;
}

function g(phi: number): number {
  return 1 / Math.sqrt(1 + (3 * phi * phi) / (Math.PI * Math.PI));
}

function expectedOnGlicko2Scale(mu: number, muOpponent: number, phiOpponent: number): number {
  return 1 / (1 + Math.exp(-g(phiOpponent) * (mu - muOpponent)));
}

/**
 * Expected score (0–1) of `player` against `opponent` in a single game,
 * accounting for the opponent's RD. 0.5 between equals.
 */
export function expectedScore(
  player: Pick<Rating, 'rating' | 'rd'>,
  opponent: Pick<Rating, 'rating' | 'rd'>,
): number {
  if (
    !Number.isFinite(player.rating) ||
    !Number.isFinite(opponent.rating) ||
    !(player.rd > 0) ||
    !(opponent.rd > 0)
  ) {
    throw new RangeError('expectedScore: ratings must be finite and RDs positive');
  }
  const mu = (player.rating - DEFAULT_RATING) / SCALE;
  const muOpponent = (opponent.rating - DEFAULT_RATING) / SCALE;
  const phiOpponent = opponent.rd / SCALE;
  return expectedOnGlicko2Scale(mu, muOpponent, phiOpponent);
}

/**
 * Update a rating for one rating period against several opponents
 * (Glicko-2 steps 2–8). With an empty opponent list this applies the
 * inactivity rule: rating unchanged, RD grows to reflect staleness.
 *
 * Throws RangeError on invalid input (non-positive RD/volatility, or a
 * score other than 0 / 0.5 / 1) — ratings math errors are programmer
 * errors, unlike illegal chess moves, so they are not result objects.
 */
export function updateRating(
  player: Rating,
  opponents: RatingOpponent[],
  tau: number = DEFAULT_TAU,
): Rating {
  if (
    !Number.isFinite(player.rating) ||
    !(player.rd > 0) ||
    !(player.volatility > 0) ||
    !(tau > 0) ||
    !Number.isFinite(player.games) ||
    player.games < 0
  ) {
    throw new RangeError(
      'updateRating: rating/games must be finite and rd, volatility and tau positive',
    );
  }
  for (const opponent of opponents) {
    if (!Number.isFinite(opponent.rating)) {
      throw new RangeError('updateRating: opponent rating must be finite');
    }
    if (!(opponent.rd > 0)) throw new RangeError('updateRating: opponent rd must be positive');
    if (opponent.score !== 0 && opponent.score !== 0.5 && opponent.score !== 1) {
      throw new RangeError('updateRating: score must be 0, 0.5 or 1');
    }
  }

  // Step 2: convert to the Glicko-2 scale.
  const mu = (player.rating - DEFAULT_RATING) / SCALE;
  const phi = player.rd / SCALE;
  const sigma = player.volatility;

  if (opponents.length === 0) {
    // No games this period: only RD inflates (step 6 with no step 7),
    // capped at MAX_RD however long the player stays away.
    const phiStar = Math.sqrt(phi * phi + sigma * sigma);
    return { ...player, rd: Math.min(phiStar * SCALE, MAX_RD) };
  }

  // Step 3: estimated variance v from game outcomes.
  // Step 4: estimated improvement delta.
  let vInverse = 0;
  let deltaSum = 0;
  for (const opponent of opponents) {
    const muOpponent = (opponent.rating - DEFAULT_RATING) / SCALE;
    const phiOpponent = opponent.rd / SCALE;
    const gPhi = g(phiOpponent);
    const e = expectedOnGlicko2Scale(mu, muOpponent, phiOpponent);
    vInverse += gPhi * gPhi * e * (1 - e);
    deltaSum += gPhi * (opponent.score - e);
  }
  const v = 1 / vInverse;
  const delta = v * deltaSum;

  // Step 5: new volatility via the Illinois algorithm.
  const a = Math.log(sigma * sigma);
  const phiSqPlusV = phi * phi + v;
  const f = (x: number): number => {
    const ex = Math.exp(x);
    const numerator = ex * (delta * delta - phiSqPlusV - ex);
    const denominator = 2 * (phiSqPlusV + ex) * (phiSqPlusV + ex);
    return numerator / denominator - (x - a) / (tau * tau);
  };

  let A = a;
  let B: number;
  if (delta * delta > phiSqPlusV) {
    B = Math.log(delta * delta - phiSqPlusV);
  } else {
    let k = 1;
    while (f(a - k * tau) < 0) k += 1;
    B = a - k * tau;
  }
  let fA = f(A);
  let fB = f(B);
  while (Math.abs(B - A) > EPSILON) {
    const C = A + ((A - B) * fA) / (fB - fA);
    const fC = f(C);
    if (fC * fB <= 0) {
      A = B;
      fA = fB;
    } else {
      fA = fA / 2;
    }
    B = C;
    fB = fC;
  }
  const newVolatility = Math.exp(A / 2);

  // Step 6: pre-period RD inflated by new volatility.
  const phiStar = Math.sqrt(phi * phi + newVolatility * newVolatility);
  // Step 7: new RD and rating.
  const newPhi = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
  const newMu = mu + newPhi * newPhi * deltaSum;

  // Step 8: convert back to the Glicko scale.
  return {
    rating: newMu * SCALE + DEFAULT_RATING,
    rd: Math.min(newPhi * SCALE, MAX_RD),
    volatility: newVolatility,
    games: player.games + opponents.length,
  };
}

/** Convenience: update after a single game (a rating period of one). */
export function updateRatingSingle(
  player: Rating,
  opponent: Pick<Rating, 'rating' | 'rd'>,
  score: 0 | 0.5 | 1,
  tau: number = DEFAULT_TAU,
): Rating {
  return updateRating(player, [{ rating: opponent.rating, rd: opponent.rd, score }], tau);
}

/**
 * Update both players after a game between them. Both updates are computed
 * from the pre-game ratings, as Glicko-2 requires.
 * `scoreA`: 1 if A won, 0.5 draw, 0 if B won. Returns `[newA, newB]`.
 */
export function updateAfterGame(
  a: Rating,
  b: Rating,
  scoreA: 0 | 0.5 | 1,
  tau: number = DEFAULT_TAU,
): [Rating, Rating] {
  const scoreB = (1 - scoreA) as 0 | 0.5 | 1;
  return [updateRatingSingle(a, b, scoreA, tau), updateRatingSingle(b, a, scoreB, tau)];
}

/**
 * Apply a single-game result to one category of a player's rating map.
 * Returns a new map; other categories are untouched (copied by reference
 * is avoided — entries are shallow-copied so callers can persist safely).
 */
export function updateCategoryRating(
  ratings: CategoryRatings,
  category: TimeControlCategory,
  opponent: Pick<Rating, 'rating' | 'rd'>,
  score: 0 | 0.5 | 1,
  tau: number = DEFAULT_TAU,
): CategoryRatings {
  const next: CategoryRatings = {
    bullet: { ...ratings.bullet },
    blitz: { ...ratings.blitz },
    rapid: { ...ratings.rapid },
    classical: { ...ratings.classical },
  };
  next[category] = updateRatingSingle(ratings[category], opponent, score, tau);
  return next;
}
