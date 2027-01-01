/**
 * Guest profile / accounts layer.
 *
 * The UI talks only to the async `ProfileStore` interface. Today the sole
 * implementation is `LocalProfileStore` (localStorage, this device only).
 * When the backend phase lands, a remote store can implement the same
 * interface (online accounts + synced ratings; the shared Glicko-2 engine
 * is the intended rating core there) without touching the UI.
 */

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
  /** ISO 3166-1 alpha-2 country code for the flag beside the name; '' = none chosen */
  country: string;
  /** emoji or short text chosen by the user as their avatar */
  avatar: string;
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
  updateAvatar(avatar: string): Promise<Profile>;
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

function freshRating(): RatingRecord {
  return { rating: START_RATING, games: 0, wins: 0, losses: 0, draws: 0 };
}

export function freshProfile(): Profile {
  return {
    name: '',
    country: '',
    avatar: '♞',
    ratings: {
      bullet: freshRating(),
      blitz: freshRating(),
      rapid: freshRating(),
      classical: freshRating(),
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
      const base = freshProfile();
      return {
        name: typeof parsed.name === 'string' ? parsed.name : base.name,
        country: typeof parsed.country === 'string' ? parsed.country : base.country,
        avatar: typeof parsed.avatar === 'string' && parsed.avatar ? parsed.avatar : base.avatar,
        ratings: { ...base.ratings, ...(parsed.ratings ?? {}) },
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
    const rec = p.ratings[input.category];
    const score = input.result === 'win' ? 1 : input.result === 'draw' ? 0.5 : 0;
    const before = rec.rating;
    const after = eloUpdate(before, input.opponentRating, score, rec.games);
    rec.rating = after;
    rec.games += 1;
    if (input.result === 'win') rec.wins += 1;
    else if (input.result === 'loss') rec.losses += 1;
    else rec.draws += 1;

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
