import { Injectable, Logger } from '@nestjs/common';
import { getSupabaseClient } from '../config/supabase.config';
import { genresForStations } from '../songs/discover-ranking';
import {
  FeedMedia,
  FeedRankInput,
  FeedTaste,
  decayMap,
  feedEventDelta,
  rerankFeed,
  scoreFeedCandidate,
} from './feed-ranking';

const FEED_EVENTS = new Set([
  'impression',
  'view_dwell',
  'video_complete',
  'video_loop',
  'audio_complete',
  'fast_scroll_skip',
  'like',
  'comment',
  'bookmark',
  'share',
  'profile_open',
]);

@Injectable()
export class FeedRankingService {
  private readonly logger = new Logger(FeedRankingService.name);

  async rankPosts<T extends {
    id: string;
    authorUserId: string;
    mediaType: FeedMedia;
    createdAt: string;
    likeCount: number;
    commentCount: number;
  }>(
    posts: T[],
    viewerUserId: string | null | undefined,
    opts: { seed: string; scope: 'all' | 'following' },
  ): Promise<T[]> {
    if (!viewerUserId || posts.length < 2) return posts;
    try {
      const taste = await this.loadTaste(viewerUserId);
      const authorGenres = await this.genresForAuthors(
        posts.map((post) => post.authorUserId),
      );
      const stats = await this.loadStats(posts.map((post) => post.id));
      const seen = await this.recentImpressions(viewerUserId);
      const reported = await this.reportedIds(posts.map((post) => post.id));
      const collaborative = await this.collaborativeCounts(viewerUserId);
      const now = Date.now();
      const scored = posts.map((post) => {
        const stat = stats.get(post.id);
        const input: FeedRankInput = {
          id: post.id,
          authorId: post.authorUserId,
          mediaType: post.mediaType,
          createdAt: post.createdAt,
          likeCount: post.likeCount,
          commentCount: post.commentCount,
          genreIds: authorGenres.get(post.authorUserId) ?? [],
          impressions: stat?.impressions ?? 0,
          completions: stat?.completions ?? 0,
          loops: stat?.loops ?? 0,
          fastSkips: stat?.fast_skips ?? 0,
          shares: stat?.shares ?? 0,
          bookmarks: stat?.bookmarks ?? 0,
          dwellMs: stat?.total_dwell_ms ?? 0,
          collaborative: collaborative.get(post.id) ?? 0,
          seenRecently: seen.has(post.id),
          reported: reported.has(post.id),
        };
        return {
          post,
          score: scoreFeedCandidate(input, taste, opts.scope, now),
          ...input,
        };
      });
      return rerankFeed(scored, opts.seed || viewerUserId).map((item) => item.post);
    } catch (err) {
      this.logger.warn(`Feed rank fell back to input order: ${String(err)}`);
      return posts;
    }
  }

  async recordEvents(
    userId: string,
    events: Array<{
      postId: string;
      authorUserId?: string | null;
      mediaType?: string | null;
      eventType: string;
      dwellMs?: number | null;
      mediaDurationMs?: number | null;
      completionRatio?: number | null;
      loopCount?: number | null;
      muted?: boolean | null;
    }>,
  ): Promise<{ accepted: number }> {
    const clean = events
      .filter((event) => event.postId && FEED_EVENTS.has(event.eventType))
      .slice(0, 40);
    if (!clean.length) return { accepted: 0 };
    try {
      const supabase = getSupabaseClient();
      const rows = clean.map((event) => ({
        user_id: userId,
        post_id: event.postId,
        author_user_id: event.authorUserId ?? null,
        media_type: normalizeMedia(event.mediaType),
        event_type: event.eventType,
        dwell_ms: event.dwellMs ?? null,
        media_duration_ms: event.mediaDurationMs ?? null,
        completion_ratio: event.completionRatio ?? null,
        loop_count: event.loopCount ?? null,
        muted: event.muted ?? null,
      }));
      const { error } = await supabase.from('feed_interaction_events').insert(rows);
      if (error) {
        this.logger.warn(`Feed events not stored: ${error.message}`);
        return { accepted: 0 };
      }
      for (const event of clean) {
        await this.bumpPost(event.postId, event.eventType, event.dwellMs, event.loopCount);
        await this.foldUser(
          userId,
          event.authorUserId,
          normalizeMedia(event.mediaType),
          event.eventType,
          event.dwellMs,
          event.loopCount,
        );
      }
      return { accepted: clean.length };
    } catch (err) {
      this.logger.warn(`Feed events skipped: ${String(err)}`);
      return { accepted: 0 };
    }
  }

  async noteStrongAction(
    userId: string,
    postId: string,
    eventType: 'like' | 'comment' | 'bookmark',
  ): Promise<void> {
    try {
      const supabase = getSupabaseClient();
      const { data } = await supabase
        .from('discover_feed_posts')
        .select('author_user_id, image_url, audio_url')
        .eq('id', postId)
        .eq('moderation_status', 'visible')
        .maybeSingle();
      const row = data as {
        author_user_id?: string;
        image_url?: string;
        audio_url?: string | null;
      } | null;
      if (!row?.author_user_id) return;
      const mediaType = inferMedia(row.image_url ?? '', row.audio_url ?? null);
      await this.recordEvents(userId, [
        {
          postId,
          authorUserId: row.author_user_id,
          mediaType,
          eventType,
        },
      ]);
    } catch (err) {
      this.logger.warn(`Feed action signal skipped: ${String(err)}`);
    }
  }

  private async loadTaste(userId: string): Promise<FeedTaste> {
    const supabase = getSupabaseClient();
    const [feedPrefs, discoverPrefs, userRes, followsRes, artistFollows] =
      await Promise.all([
        supabase
          .from('user_feed_preferences')
          .select('creator_scores, format_scores, updated_at')
          .eq('user_id', userId)
          .maybeSingle(),
        supabase
          .from('user_discover_preferences')
          .select('artist_scores, genre_scores')
          .eq('user_id', userId)
          .maybeSingle(),
        supabase.from('users').select('favorite_genres').eq('id', userId).maybeSingle(),
        supabase
          .from('user_follows')
          .select('followed_user_id')
          .eq('follower_user_id', userId)
          .limit(300),
        supabase.from('artist_follows').select('artist_id').eq('user_id', userId).limit(200),
      ]);
    const followed = new Set<string>();
    for (const row of (followsRes.data ?? []) as Array<{ followed_user_id: string }>) {
      followed.add(row.followed_user_id);
    }
    for (const row of (artistFollows.data ?? []) as Array<{ artist_id: string }>) {
      followed.add(row.artist_id);
    }
    return {
      creatorScores:
        (feedPrefs.data as { creator_scores?: Record<string, number> } | null)
          ?.creator_scores ?? {},
      formatScores:
        (feedPrefs.data as { format_scores?: Record<string, number> } | null)
          ?.format_scores ?? {},
      followedIds: [...followed],
      discoverArtistScores:
        (discoverPrefs.data as { artist_scores?: Record<string, number> } | null)
          ?.artist_scores ?? {},
      discoverGenreScores:
        (discoverPrefs.data as { genre_scores?: Record<string, number> } | null)
          ?.genre_scores ?? {},
      favoriteGenres: Array.isArray(
        (userRes.data as { favorite_genres?: string[] } | null)?.favorite_genres,
      )
        ? ((userRes.data as { favorite_genres: string[] }).favorite_genres ?? [])
        : [],
    };
  }

  private async genresForAuthors(authorIds: string[]) {
    const map = new Map<string, string[]>();
    const unique = [...new Set(authorIds)];
    if (!unique.length) return map;
    try {
      const supabase = getSupabaseClient();
      const { data, error } = await supabase
        .from('songs')
        .select('artist_id, station_id, station_ids')
        .eq('status', 'approved')
        .in('artist_id', unique.slice(0, 80))
        .limit(800);
      if (error) return map;
      const acc = new Map<string, Set<string>>();
      for (const row of (data ?? []) as Array<{
        artist_id: string;
        station_id?: string | null;
        station_ids?: string[] | null;
      }>) {
        const genres = genresForStations([
          row.station_id ?? '',
          ...(row.station_ids ?? []),
        ]);
        const set = acc.get(row.artist_id) ?? new Set<string>();
        genres.forEach((genre) => set.add(genre));
        acc.set(row.artist_id, set);
      }
      for (const [author, genres] of acc) map.set(author, [...genres]);
    } catch {
      return map;
    }
    return map;
  }

  private async loadStats(postIds: string[]) {
    const map = new Map<
      string,
      {
        impressions: number;
        completions: number;
        loops: number;
        fast_skips: number;
        shares: number;
        bookmarks: number;
        total_dwell_ms: number;
      }
    >();
    if (!postIds.length) return map;
    try {
      const supabase = getSupabaseClient();
      const { data, error } = await supabase
        .from('post_feed_stats')
        .select(
          'post_id, impressions, completions, loops, fast_skips, shares, bookmarks, total_dwell_ms',
        )
        .in('post_id', postIds.slice(0, 400));
      if (error) return map;
      for (const row of (data ?? []) as Array<Record<string, number> & { post_id: string }>) {
        map.set(row.post_id, {
          impressions: row.impressions ?? 0,
          completions: row.completions ?? 0,
          loops: row.loops ?? 0,
          fast_skips: row.fast_skips ?? 0,
          shares: row.shares ?? 0,
          bookmarks: row.bookmarks ?? 0,
          total_dwell_ms: row.total_dwell_ms ?? 0,
        });
      }
    } catch {
      return map;
    }
    return map;
  }

  private async recentImpressions(userId: string): Promise<Set<string>> {
    const seen = new Set<string>();
    try {
      const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
      const supabase = getSupabaseClient();
      const { data, error } = await supabase
        .from('feed_interaction_events')
        .select('post_id')
        .eq('user_id', userId)
        .eq('event_type', 'impression')
        .gte('created_at', since)
        .limit(500);
      if (error) return seen;
      for (const row of (data ?? []) as Array<{ post_id: string }>) seen.add(row.post_id);
    } catch {
      return seen;
    }
    return seen;
  }

  private async reportedIds(postIds: string[]): Promise<Set<string>> {
    const reported = new Set<string>();
    if (!postIds.length) return reported;
    try {
      const supabase = getSupabaseClient();
      const { data } = await supabase
        .from('discover_feed_post_reports')
        .select('post_id')
        .in('post_id', postIds.slice(0, 400));
      for (const row of (data ?? []) as Array<{ post_id: string }>) {
        reported.add(row.post_id);
      }
    } catch {
      return reported;
    }
    return reported;
  }

  private async collaborativeCounts(userId: string): Promise<Map<string, number>> {
    const scores = new Map<string, number>();
    try {
      const supabase = getSupabaseClient();
      const { data: mine } = await supabase
        .from('discover_feed_post_likes')
        .select('post_id')
        .eq('user_id', userId)
        .limit(30);
      const mineIds = ((mine ?? []) as Array<{ post_id: string }>).map((row) => row.post_id);
      if (mineIds.length < 2) return scores;
      const { data: neighbors } = await supabase
        .from('discover_feed_post_likes')
        .select('user_id')
        .in('post_id', mineIds)
        .limit(300);
      const overlap = new Map<string, number>();
      for (const row of (neighbors ?? []) as Array<{ user_id: string }>) {
        if (row.user_id === userId) continue;
        overlap.set(row.user_id, (overlap.get(row.user_id) ?? 0) + 1);
      }
      const similar = [...overlap.entries()]
        .filter(([, count]) => count >= 2)
        .slice(0, 20)
        .map(([id]) => id);
      if (!similar.length) return scores;
      const { data: likes } = await supabase
        .from('discover_feed_post_likes')
        .select('post_id')
        .in('user_id', similar)
        .limit(300);
      const mineSet = new Set(mineIds);
      for (const row of (likes ?? []) as Array<{ post_id: string }>) {
        if (mineSet.has(row.post_id)) continue;
        scores.set(row.post_id, (scores.get(row.post_id) ?? 0) + 1);
      }
    } catch {
      return scores;
    }
    return scores;
  }

  private async bumpPost(
    postId: string,
    eventType: string,
    dwellMs?: number | null,
    loopCount?: number | null,
  ): Promise<void> {
    const supabase = getSupabaseClient();
    const { data } = await supabase
      .from('post_feed_stats')
      .select(
        'impressions, total_dwell_ms, completions, loops, fast_skips, shares, bookmarks, profile_opens',
      )
      .eq('post_id', postId)
      .maybeSingle();
    const row = (data ?? {}) as Record<string, number>;
    const next = {
      post_id: postId,
      impressions: row.impressions ?? 0,
      total_dwell_ms: row.total_dwell_ms ?? 0,
      completions: row.completions ?? 0,
      loops: row.loops ?? 0,
      fast_skips: row.fast_skips ?? 0,
      shares: row.shares ?? 0,
      bookmarks: row.bookmarks ?? 0,
      profile_opens: row.profile_opens ?? 0,
      updated_at: new Date().toISOString(),
    };
    if (eventType === 'impression') next.impressions += 1;
    if (eventType === 'view_dwell') next.total_dwell_ms += Math.max(0, dwellMs ?? 0);
    if (eventType === 'video_complete' || eventType === 'audio_complete') next.completions += 1;
    if (eventType === 'video_loop') next.loops += Math.max(1, loopCount ?? 1);
    if (eventType === 'fast_scroll_skip') next.fast_skips += 1;
    if (eventType === 'share') next.shares += 1;
    if (eventType === 'bookmark') next.bookmarks += 1;
    if (eventType === 'profile_open') next.profile_opens += 1;
    await supabase.from('post_feed_stats').upsert(next, { onConflict: 'post_id' });
  }

  private async foldUser(
    userId: string,
    authorId: string | null | undefined,
    mediaType: FeedMedia,
    eventType: string,
    dwellMs?: number | null,
    loopCount?: number | null,
  ): Promise<void> {
    if (!authorId) return;
    const delta = feedEventDelta(eventType, mediaType, { dwellMs, loopCount });
    if (!delta.creator && !delta.format) return;
    const supabase = getSupabaseClient();
    const { data } = await supabase
      .from('user_feed_preferences')
      .select('creator_scores, format_scores, updated_at')
      .eq('user_id', userId)
      .maybeSingle();
    const row = (data ?? {}) as {
      creator_scores?: Record<string, number>;
      format_scores?: Record<string, number>;
      updated_at?: string;
    };
    const age = row.updated_at ? Date.now() - new Date(row.updated_at).getTime() : 0;
    const creators = decayMap(row.creator_scores ?? {}, age);
    const formats = decayMap(row.format_scores ?? {}, age);
    creators[authorId] = (creators[authorId] ?? 0) + delta.creator;
    formats[mediaType] = (formats[mediaType] ?? 0) + delta.format;
    await supabase.from('user_feed_preferences').upsert(
      {
        user_id: userId,
        creator_scores: creators,
        format_scores: formats,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' },
    );
  }
}

function normalizeMedia(value?: string | null): FeedMedia {
  if (value === 'video' || value === 'audio') return value;
  return 'image';
}

function inferMedia(imageUrl: string, audioUrl: string | null): FeedMedia {
  if (audioUrl) return 'audio';
  if (/\.(mp4|mov|webm|m4v)(\?|$)/i.test(imageUrl)) return 'video';
  return 'image';
}
