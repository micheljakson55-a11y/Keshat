/**
 * Guest profile / accounts layer.
 *
 * The UI talks only to the async `ProfileStore` interface. Today the sole
 * implementation is `LocalProfileStore` (localStorage, this device only).
 * When the backend phase lands, a remote store can implement the same
 * interface (online accounts + synced ratings; the shared Glicko-2 engine
 * is the intended rating core there) without touching the UI.
 */

import {
  EXPERIENCE_INITIAL_RATING, isExperienceLevel, type ExperienceLevel,
} from '../shared/rating';

export type { ExperienceLevel };
export { EXPERIENCE_INITIAL_RATING };
export type TimeCategory = 'bullet' | 'blitz' | 'rapid' | 'classical';
export type GameResult = 'win' | 'loss' | 'draw';

export interface RatingRecord {
  rating: number;
  games: number;
  wins: number;
  losses: number;
  draws: number;
}

export interface HistoryEntry {
  /** ISO date string */
  date: string;
  opponent: string;
  result: GameResult;
  /** e.g. "5+3", "10+0", "∞" */
  timeControl: string;
  category: TimeCategory;
  moves: number;
  ratingBefore: number;
  ratingAfter: number;
}

export interface Profile {
  name: string;
  /**
   * @deprecated Country is automatic now (server derives it from the
   * connection); this legacy field is kept harmless and never sent.
   */
  country: string;
  /** @deprecated Everyone uses the default Keshat avatar (or their Google photo). */
  avatar: string;
  /** Self-declared experience chosen at onboarding; seeds the rating. */
  experience: ExperienceLevel | null;
  /** The one displayed rating — every local game updates it. */
  overall: RatingRecord;
  /** Per-category records, kept for history/compatibility, not displayed. */
  ratings: Record<TimeCategory, RatingRecord>;
  history: HistoryEntry[];
}

export interface RecordGameInput {
  opponent: string;
  opponentRating: number;
  result: GameResult;
  timeControl: string;
  category: TimeCategory;
  moves: number;
}

export interface ProfileStore {
  getProfile(): Promise<Profile>;
  updateName(name: string): Promise<Profile>;
  updateExperience(experience: ExperienceLevel): Promise<Profile>;
  /** @deprecated avatar picker removed; kept harmless. */
  updateAvatar(avatar: string): Promise<Profile>;
  /** @deprecated country is automatic; kept harmless. */
  updateCountry(country: string): Promise<Profile>;
  recordGame(input: RecordGameInput): Promise<HistoryEntry>;
  getHistory(limit?: number): Promise<HistoryEntry[]>;
  getRatings(): Promise<Record<TimeCategory, RatingRecord>>;
}

export const START_RATING = 1500;
const STORAGE_KEY = 'majlis-chess-profile-v1';
const MAX_HISTORY = 100;

export function categoryFor(minutes: number | null): TimeCategory {
  if (minutes === null) return 'classical';
  if (minutes <= 2) return 'bullet';
  if (minutes <= 5) return 'blitz';
  if (minutes <= 15) return 'rapid';
  return 'classical';
}

function freshRating(rating: number = START_RATING): RatingRecord {
  return { rating, games: 0, wins: 0, losses: 0, draws: 0 };
}

const CATEGORIES: TimeCategory[] = ['bullet', 'blitz', 'rapid', 'classical'];

function isRatingRecord(v: unknown): v is RatingRecord {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return ['rating', 'games', 'wins', 'losses', 'draws']
    .every((k) => typeof r[k] === 'number' && Number.isFinite(r[k] as number));
}

/**
 * Migrate a pre-unified profile: the overall rating comes from the
 * most-played category (the best evidence of strength), while the
 * game/W/D/L counts are the honest totals across categories. A profile
 * with no games seeds from the chosen experience (else legacy 1500).
 */
export function migrateOverall(
  ratings: Record<TimeCategory, RatingRecord>,
  experience: ExperienceLevel | null,
): RatingRecord {
  const totals = CATEGORIES.reduce(
    (acc, c) => ({
      games: acc.games + ratings[c].games,
      wins: acc.wins + ratings[c].wins,
      losses: acc.losses + ratings[c].losses,
      draws: acc.draws + ratings[c].draws,
    }),
    { games: 0, wins: 0, losses: 0, draws: 0 },
  );
  if (totals.games === 0) {
    return freshRating(experience ? EXPERIENCE_INITIAL_RATING[experience] : START_RATING);
  }
  const best = CATEGORIES.reduce((a, c) => (ratings[c].games > ratings[a].games ? c : a), 'blitz' as TimeCategory);
  return { rating: ratings[best].rating, ...totals };
}

export function freshProfile(experience: ExperienceLevel | null = null): Profile {
  const seed = experience ? EXPERIENCE_INITIAL_RATING[experience] : START_RATING;
  return {
    name: '',
    country: '',
    avatar: '♞',
    experience,
    overall: freshRating(seed),
    ratings: {
      bullet: freshRating(seed),
      blitz: freshRating(seed),
      rapid: freshRating(seed),
      classical: freshRating(seed),
    },
    history: [],
  };
}

/** Simple Elo: K=40 while provisional (first 30 games in the category), else 32. */
export function eloUpdate(rating: number, opponentRating: number, score: number, gamesPlayed: number): number {
  const k = gamesPlayed < 30 ? 40 : 32;
  const expected = 1 / (1 + 10 ** ((opponentRating - rating) / 400));
  return Math.round(rating + k * (score - expected));
}

export class LocalProfileStore implements ProfileStore {
  private load(): Profile {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return freshProfile();
      const parsed = JSON.parse(raw) as Partial<Profile>;
      const experience = isExperienceLevel(parsed.experience) ? parsed.experience : null;
      const base = freshProfile(experience);
      const ratings = { ...base.ratings, ...(parsed.ratings ?? {}) };
      return {
        name: typeof parsed.name === 'string' ? parsed.name : base.name,
        country: typeof parsed.country === 'string' ? parsed.country : base.country,
        avatar: typeof parsed.avatar === 'string' && parsed.avatar ? parsed.avatar : base.avatar,
        experience,
        overall: isRatingRecord(parsed.overall)
          ? parsed.overall
          : migrateOverall(ratings, experience),
        ratings,
        history: Array.isArray(parsed.history) ? parsed.history : [],
      };
    } catch {
      return freshProfile();
    }
  }

  private save(profile: Profile): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
    } catch {
      /* storage full/blocked — guest profile simply won't persist */
    }
  }

  async getProfile(): Promise<Profile> {
    return this.load();
  }

  async updateName(name: string): Promise<Profile> {
    const p = this.load();
    p.name = name.trim().slice(0, 40);
    this.save(p);
    return p;
  }

  async updateExperience(experience: ExperienceLevel): Promise<Profile> {
    const p = this.load();
    p.experience = experience;
    // Re-seed only before any game is played; never reset real progress.
    if (p.overall.games === 0) {
      const seed = EXPERIENCE_INITIAL_RATING[experience];
      p.overall = freshRating(seed);
      for (const c of CATEGORIES) {
        if (p.ratings[c].games === 0) p.ratings[c] = freshRating(seed);
      }
    }
    this.save(p);
    return p;
  }

  async updateAvatar(avatar: string): Promise<Profile> {
    const p = this.load();
    p.avatar = avatar.slice(0, 4) || '♞';
    this.save(p);
    return p;
  }

  async updateCountry(country: string): Promise<Profile> {
    const p = this.load();
    p.country = country;
    this.save(p);
    return p;
  }

  async recordGame(input: RecordGameInput): Promise<HistoryEntry> {
    const p = this.load();
    const score = input.result === 'win' ? 1 : input.result === 'draw' ? 0.5 : 0;
    const bump = (rec: RatingRecord): { before: number; after: number } => {
      const before = rec.rating;
      const after = eloUpdate(before, input.opponentRating, score, rec.games);
      rec.rating = after;
      rec.games += 1;
      if (input.result === 'win') rec.wins += 1;
      else if (input.result === 'loss') rec.losses += 1;
      else rec.draws += 1;
      return { before, after };
    };
    bump(p.ratings[input.category]); // kept for compatibility
    const { before, after } = bump(p.overall); // the displayed rating

    const entry: HistoryEntry = {
      date: new Date().toISOString(),
      opponent: input.opponent,
      result: input.result,
      timeControl: input.timeControl,
      category: input.category,
      moves: input.moves,
      ratingBefore: before,
      ratingAfter: after,
    };
    p.history.unshift(entry);
    p.history = p.history.slice(0, MAX_HISTORY);
    this.save(p);
    return entry;
  }

  async getHistory(limit = 30): Promise<HistoryEntry[]> {
    return this.load().history.slice(0, limit);
  }

  async getRatings(): Promise<Record<TimeCategory, RatingRecord>> {
    return this.load().ratings;
  }
}
