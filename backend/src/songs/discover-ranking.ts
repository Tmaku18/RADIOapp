import { STATION_IDS_BY_GENRE } from '../radio/station.constants';

/** Half-life for learned taste so a new habit can overtake an old one. */
export const DISCOVER_TASTE_HALF_LIFE_MS = 21 * 24 * 60 * 60 * 1000;

export const DISCOVER_EVENT_WEIGHTS: Record<string, number> = {
  follow_artist: 3.5,
  playlist_add: 3,
  song_favorite: 2.5,
  swipe_right_like: 2,
  share: 2,
  clip_replay: 1.2,
  clip_complete: 1,
  artist_profile_open: 0.8,
  swipe_left_skip: -1,
  fast_skip: -2.2,
  short_listen: -0.4,
};

export type DiscoverRankInput = {
  id: string;
  artistId: string;
  genreIds: string[];
  createdAt: string;
  likeCount: number;
  playCount: number;
  rightLikes: number;
  leftSkips: number;
  fastSkips: number;
  completions: number;
  impressions: number;
  recentLikes7d: number;
  collaborative: number;
};

export type DiscoverTaste = {
  genreScores: Record<string, number>;
  artistScores: Record<string, number>;
  favoriteGenres: string[];
  followedArtistIds: string[];
};

export function genresForStations(stationIds: string[]): string[] {
  const wanted = new Set(stationIds.filter(Boolean));
  const genres: string[] = [];
  for (const [genre, stations] of Object.entries(STATION_IDS_BY_GENRE)) {
    if (stations.some((id) => wanted.has(id))) genres.push(genre);
  }
  return genres;
}

export function decayScore(score: number, ageMs: number): number {
  if (!Number.isFinite(score) || score === 0) return 0;
  const age = Math.max(0, ageMs);
  return score * Math.pow(0.5, age / DISCOVER_TASTE_HALF_LIFE_MS);
}

export function foldTaste(
  current: Record<string, number>,
  keys: string[],
  delta: number,
  now = Date.now(),
  updatedAt?: string | null,
): Record<string, number> {
  const age = updatedAt ? now - new Date(updatedAt).getTime() : 0;
  const next: Record<string, number> = {};
  for (const [key, value] of Object.entries(current)) {
    const decayed = decayScore(Number(value) || 0, age);
    if (Math.abs(decayed) >= 0.05) next[key] = decayed;
  }
  const unique = [...new Set(keys.filter(Boolean))];
  if (!unique.length || !delta) return next;
  const share = delta / unique.length;
  for (const key of unique) {
    next[key] = (next[key] ?? 0) + share;
  }
  return next;
}

export function discoverEventDelta(input: {
  eventType: string;
  decisionMs?: number | null;
  completionRatio?: number | null;
}): number {
  if (input.eventType === 'swipe_left_skip') {
    if (input.decisionMs != null && input.decisionMs < 2000) {
      return DISCOVER_EVENT_WEIGHTS.fast_skip;
    }
    return DISCOVER_EVENT_WEIGHTS.swipe_left_skip;
  }
  if (input.eventType === 'clip_complete') {
    const ratio = input.completionRatio ?? 1;
    if (ratio < 0.25) return DISCOVER_EVENT_WEIGHTS.short_listen;
    if (ratio >= 0.85) return DISCOVER_EVENT_WEIGHTS.clip_complete;
    return 0.3;
  }
  return DISCOVER_EVENT_WEIGHTS[input.eventType] ?? 0;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

export function scoreDiscoverCandidate(
  row: DiscoverRankInput,
  taste: DiscoverTaste,
  now = Date.now(),
): number {
  let affinity = 0;
  for (const genre of row.genreIds) {
    affinity += taste.genreScores[genre] ?? 0;
    if (taste.favoriteGenres.includes(genre)) affinity += 1.4;
  }
  affinity += taste.artistScores[row.artistId] ?? 0;
  if (taste.followedArtistIds.includes(row.artistId)) affinity += 2.2;

  const trials = row.rightLikes + row.leftSkips;
  const likeRate = (row.rightLikes + 3) / (trials + 10);
  const completionRate =
    row.impressions > 0 ? row.completions / row.impressions : 0.35;
  const fastRate = trials > 0 ? row.fastSkips / (trials + 4) : 0;
  const quality =
    likeRate * 4 +
    completionRate * 1.6 -
    fastRate * 2.2 +
    Math.log1p(row.likeCount + row.playCount) * 0.15 +
    Math.log1p(row.recentLikes7d) * 0.45;

  const ageDays = Math.max(
    0,
    (now - new Date(row.createdAt).getTime()) / 86_400_000,
  );
  const freshness = ageDays <= 14 ? (14 - ageDays) / 14 : 0;
  const underexposed = row.impressions < 25 ? 0.7 : 0;
  const collaborative = Math.log1p(Math.max(0, row.collaborative)) * 0.85;

  return affinity + quality + freshness + underexposed + collaborative;
}

function seededUnit(seed: string, id: string): number {
  let h = 2166136261;
  const text = `${seed}:${id}`;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

/**
 * Author diversity decay, a soft cap on the same genre three times in a row,
 * and about one exploration slot in six.
 */
export function rerankDiscover<T extends DiscoverRankInput & { score: number }>(
  rows: T[],
  seed: string,
): T[] {
  const remaining = [...rows].sort((a, b) => b.score - a.score);
  const placed: T[] = [];
  const artistCounts = new Map<string, number>();
  const exploreEvery = 6;

  while (remaining.length) {
    const wantExplore =
      placed.length > 0 &&
      placed.length % exploreEvery === exploreEvery - 1 &&
      remaining.length > 1;
    let pickIndex = 0;
    if (wantExplore) {
      let best = -1;
      let bestUnit = -1;
      const window = Math.min(remaining.length, 12);
      for (let i = 0; i < window; i += 1) {
        const unit = seededUnit(seed, remaining[i].id);
        const cold =
          remaining[i].impressions < 25 ||
          (Date.now() - new Date(remaining[i].createdAt).getTime()) /
            86_400_000 <
            14;
        const rank = unit + (cold ? 0.35 : 0);
        if (rank > bestUnit) {
          bestUnit = rank;
          best = i;
        }
      }
      pickIndex = best >= 0 ? best : 0;
    } else {
      let bestScore = Number.NEGATIVE_INFINITY;
      const last = placed[placed.length - 1];
      const prev = placed[placed.length - 2];
      for (let i = 0; i < Math.min(remaining.length, 24); i += 1) {
        const row = remaining[i];
        const seen = artistCounts.get(row.artistId) ?? 0;
        const diversity = Math.max(0.25, Math.pow(0.5, seen));
        let penalty = 1;
        if (last && last.artistId === row.artistId) penalty *= 0.35;
        const genre = row.genreIds[0];
        if (
          genre &&
          last &&
          prev &&
          last.genreIds[0] === genre &&
          prev.genreIds[0] === genre
        ) {
          penalty *= 0.72;
        }
        const score = row.score * diversity * penalty;
        if (score > bestScore) {
          bestScore = score;
          pickIndex = i;
        }
      }
    }
    const [picked] = remaining.splice(pickIndex, 1);
    artistCounts.set(picked.artistId, (artistCounts.get(picked.artistId) ?? 0) + 1);
    placed.push(picked);
  }
  return placed;
}

export function stableHash(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i += 1) {
    h = (h * 31 + text.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

export { clamp01 };
