export const FEED_HALF_LIFE_MS = 21 * 24 * 60 * 60 * 1000;

export type FeedMedia = 'video' | 'image' | 'audio';

export type FeedRankInput = {
  id: string;
  authorId: string;
  mediaType: FeedMedia;
  createdAt: string;
  likeCount: number;
  commentCount: number;
  genreIds: string[];
  impressions: number;
  completions: number;
  loops: number;
  fastSkips: number;
  shares: number;
  bookmarks: number;
  dwellMs: number;
  collaborative: number;
  seenRecently: boolean;
  reported: boolean;
};

export type FeedTaste = {
  creatorScores: Record<string, number>;
  formatScores: Record<string, number>;
  followedIds: string[];
  discoverArtistScores: Record<string, number>;
  favoriteGenres: string[];
  discoverGenreScores: Record<string, number>;
};

export function feedEventDelta(
  eventType: string,
  mediaType: FeedMedia,
  extras?: { dwellMs?: number | null; loopCount?: number | null },
): { creator: number; format: number } {
  const reel = mediaType === 'video';
  switch (eventType) {
    case 'share':
      return { creator: 5, format: 1.2 };
    case 'bookmark':
      return { creator: reel ? 4 : 4.5, format: 1 };
    case 'comment':
      return { creator: 3.5, format: 0.8 };
    case 'like':
      return { creator: 2, format: 0.5 };
    case 'video_loop':
      return {
        creator: Math.min(3, 1.2 * Math.max(1, extras?.loopCount ?? 1)),
        format: 1.4,
      };
    case 'video_complete':
      return { creator: 2.5, format: 1.1 };
    case 'audio_complete':
      return { creator: 2.5, format: 1.1 };
    case 'profile_open':
      return { creator: 1.5, format: 0.2 };
    case 'view_dwell': {
      const dwell = extras?.dwellMs ?? 0;
      if (reel) {
        return { creator: Math.min(1.5, dwell / 1000 * 0.05), format: 0.2 };
      }
      return { creator: dwell >= 4000 ? 1.2 : Math.min(0.6, dwell / 8000), format: 0.15 };
    }
    case 'fast_scroll_skip':
      return { creator: reel ? -2.5 : -0.8, format: reel ? -0.6 : -0.2 };
    default:
      return { creator: 0, format: 0 };
  }
}

export function scoreFeedCandidate(
  row: FeedRankInput,
  taste: FeedTaste,
  scope: 'all' | 'following',
  now = Date.now(),
): number {
  const reel = row.mediaType === 'video';
  let affinity = taste.creatorScores[row.authorId] ?? 0;
  affinity += (taste.discoverArtistScores[row.authorId] ?? 0) * 0.45;
  affinity += (taste.formatScores[row.mediaType] ?? 0) * 0.35;
  if (taste.followedIds.includes(row.authorId)) affinity += scope === 'following' ? 4 : 2.4;
  for (const genre of row.genreIds) {
    if (taste.favoriteGenres.includes(genre)) affinity += 1.1;
    affinity += (taste.discoverGenreScores[genre] ?? 0) * 0.3;
  }

  const impressions = Math.max(row.impressions, row.likeCount);
  const completeRate = (row.completions + 2) / (impressions + 8);
  const fastRate = row.fastSkips / (impressions + 6);
  const quality =
    Math.log1p(row.likeCount) * 0.9 +
    Math.log1p(row.commentCount) * 1.1 +
    Math.log1p(row.shares) * 1.4 +
    Math.log1p(row.bookmarks) * (reel ? 1.1 : 1.35) +
    completeRate * (reel ? 3.2 : 1.4) +
    Math.log1p(row.loops) * (reel ? 1.3 : 0.2) +
    Math.log1p(row.dwellMs / 1000) * 0.25 -
    fastRate * (reel ? 2.4 : 0.8);

  const ageHours = Math.max(0, (now - new Date(row.createdAt).getTime()) / 3_600_000);
  const gravity = 1 / Math.pow(ageHours + 2, scope === 'following' ? 0.85 : 1.15);
  const freshness = ageHours < 48 ? 0.8 : ageHours < 24 * 14 ? 0.25 : 0;
  const underexposed = row.impressions < 30 ? 0.55 : 0;
  const collaborative = Math.log1p(row.collaborative) * 0.7;
  let score =
    (affinity + quality + freshness + underexposed + collaborative) * (0.35 + gravity);
  if (row.seenRecently) score *= 0.15;
  if (row.reported) score *= 0.05;
  return score;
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

export function rerankFeed<T extends FeedRankInput & { score: number }>(
  rows: T[],
  seed: string,
): T[] {
  const remaining = [...rows].sort((a, b) => b.score - a.score);
  const placed: T[] = [];
  const authorCounts = new Map<string, number>();
  while (remaining.length) {
    const explore =
      placed.length > 0 && placed.length % 6 === 5 && remaining.length > 1;
    let pick = 0;
    if (explore) {
      let best = -1;
      for (let i = 0; i < Math.min(remaining.length, 12); i += 1) {
        const cold = remaining[i].impressions < 30;
        const rank = seededUnit(seed, remaining[i].id) + (cold ? 0.4 : 0);
        if (rank > best) {
          best = rank;
          pick = i;
        }
      }
    } else {
      let bestScore = Number.NEGATIVE_INFINITY;
      const last = placed[placed.length - 1];
      for (let i = 0; i < Math.min(remaining.length, 24); i += 1) {
        const row = remaining[i];
        const seen = authorCounts.get(row.authorId) ?? 0;
        const diversity = Math.max(0.25, Math.pow(0.5, seen));
        const backToBack = last && last.authorId === row.authorId ? 0.3 : 1;
        const score = row.score * diversity * backToBack;
        if (score > bestScore) {
          bestScore = score;
          pick = i;
        }
      }
    }
    const [chosen] = remaining.splice(pick, 1);
    authorCounts.set(chosen.authorId, (authorCounts.get(chosen.authorId) ?? 0) + 1);
    placed.push(chosen);
  }
  return placed;
}

const OWN_POST_PIN_MS = 60 * 60 * 1000;

/** The viewer's own posts from the last hour lead the feed, newest first. */
export function pinFreshOwnPosts<
  T extends { id: string; authorUserId: string; createdAt: string },
>(posts: T[], viewerUserId: string | null | undefined, now = Date.now()): T[] {
  if (!viewerUserId || posts.length < 2) return posts;
  const fresh = posts.filter((post) => {
    if (post.authorUserId !== viewerUserId) return false;
    const age = now - new Date(post.createdAt).getTime();
    return age >= -60_000 && age < OWN_POST_PIN_MS;
  });
  if (!fresh.length) return posts;
  fresh.sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
  const pinned = new Set(fresh.map((post) => post.id));
  return [...fresh, ...posts.filter((post) => !pinned.has(post.id))];
}

export function decayMap(
  current: Record<string, number>,
  ageMs: number,
): Record<string, number> {
  const factor = Math.pow(0.5, Math.max(0, ageMs) / FEED_HALF_LIFE_MS);
  const next: Record<string, number> = {};
  for (const [key, value] of Object.entries(current)) {
    const decayed = (Number(value) || 0) * factor;
    if (Math.abs(decayed) >= 0.05) next[key] = decayed;
  }
  return next;
}
