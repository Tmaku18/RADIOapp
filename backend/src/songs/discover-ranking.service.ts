import { Injectable, Logger } from '@nestjs/common';
import { getSupabaseClient } from '../config/supabase.config';
import {
  STATION_DISPLAY_NAMES,
  STATION_IDS_BY_GENRE,
  stationIdsForGenres,
} from '../radio/station.constants';
import {
  DiscoverRankInput,
  DiscoverTaste,
  discoverEventDelta,
  foldTaste,
  genresForStations,
  rerankDiscover,
  scoreDiscoverCandidate,
} from './discover-ranking';

type PrefRow = {
  genre_scores?: Record<string, number> | null;
  artist_scores?: Record<string, number> | null;
  selected_genres?: string[] | null;
  deck_reset_at?: string | null;
  full_reset_at?: string | null;
  updated_at?: string | null;
};

@Injectable()
export class DiscoverRankingService {
  private readonly logger = new Logger(DiscoverRankingService.name);

  async getPreferences(userId: string): Promise<{
    selectedGenres: string[];
    genreScores: Record<string, number>;
    artistScores: Record<string, number>;
    deckResetAt: string | null;
    fullResetAt: string | null;
    updatedAt: string | null;
  }> {
    const empty = {
      selectedGenres: [] as string[],
      genreScores: {} as Record<string, number>,
      artistScores: {} as Record<string, number>,
      deckResetAt: null as string | null,
      fullResetAt: null as string | null,
      updatedAt: null as string | null,
    };
    try {
      const supabase = getSupabaseClient();
      const { data, error } = await supabase
        .from('user_discover_preferences')
        .select(
          'genre_scores, artist_scores, selected_genres, deck_reset_at, full_reset_at, updated_at',
        )
        .eq('user_id', userId)
        .maybeSingle();
      if (error || !data) return empty;
      const row = data as PrefRow;
      return {
        selectedGenres: row.selected_genres ?? [],
        genreScores: row.genre_scores ?? {},
        artistScores: row.artist_scores ?? {},
        deckResetAt: row.deck_reset_at ?? null,
        fullResetAt: row.full_reset_at ?? null,
        updatedAt: row.updated_at ?? null,
      };
    } catch (err) {
      this.logger.warn(`Discover prefs unavailable: ${String(err)}`);
      return empty;
    }
  }

  async saveSelectedGenres(userId: string, genres: string[]): Promise<string[]> {
    const allowed = new Set(Object.keys(STATION_IDS_BY_GENRE));
    const selected = [...new Set(genres.map((g) => g.trim().toLowerCase()))].filter(
      (g) => allowed.has(g),
    );
    const supabase = getSupabaseClient();
    const { error } = await supabase.from('user_discover_preferences').upsert(
      {
        user_id: userId,
        selected_genres: selected,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' },
    );
    if (error) throw new Error(`Failed to save Discover genres: ${error.message}`);
    return selected;
  }

  async listGenres(userId: string): Promise<{
    selectedGenres: string[];
    genres: Array<{
      id: string;
      label: string;
      songCount: number;
      popularity: number;
      isFavorite: boolean;
    }>;
  }> {
    const supabase = getSupabaseClient();
    const [prefs, userRes, songsRes] = await Promise.all([
      this.getPreferences(userId),
      supabase.from('users').select('favorite_genres').eq('id', userId).maybeSingle(),
      supabase
        .from('songs')
        .select('station_id, station_ids, like_count, play_count')
        .eq('status', 'approved')
        .eq('discover_enabled', true)
        .limit(3000),
    ]);
    const favorites = new Set<string>(
      Array.isArray((userRes.data as { favorite_genres?: string[] } | null)?.favorite_genres)
        ? ((userRes.data as { favorite_genres: string[] }).favorite_genres ?? [])
        : [],
    );
    const tally = new Map<string, { songCount: number; popularity: number }>();
    for (const genre of Object.keys(STATION_IDS_BY_GENRE)) {
      tally.set(genre, { songCount: 0, popularity: 0 });
    }
    for (const row of (songsRes.data ?? []) as Array<{
      station_id?: string | null;
      station_ids?: string[] | null;
      like_count?: number | null;
      play_count?: number | null;
    }>) {
      const stations = [
        row.station_id ?? '',
        ...(Array.isArray(row.station_ids) ? row.station_ids : []),
      ];
      const genres = genresForStations(stations);
      const pop = (row.like_count ?? 0) + (row.play_count ?? 0);
      for (const genre of genres) {
        const current = tally.get(genre) ?? { songCount: 0, popularity: 0 };
        current.songCount += 1;
        current.popularity += pop;
        tally.set(genre, current);
      }
    }
    const learned = prefs.genreScores;
    const genres = [...tally.entries()]
      .map(([id, stats]) => ({
        id,
        label: labelForGenre(id),
        songCount: stats.songCount,
        popularity: stats.popularity + Math.max(0, learned[id] ?? 0) * 10,
        isFavorite: favorites.has(id),
      }))
      .sort((a, b) => {
        if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1;
        if (b.popularity !== a.popularity) return b.popularity - a.popularity;
        return a.label.localeCompare(b.label);
      });
    return { selectedGenres: prefs.selectedGenres, genres };
  }

  /**
   * Drop songs the listener already decided on, unless a deck reset brought
   * likes back or a full reset brought skips back.
   */
  excludeSwiped<T extends { id: string }>(
    rows: T[],
    swipes: Array<{ song_id: string; direction: string; updated_at?: string | null }>,
    prefs: { deckResetAt: string | null; fullResetAt: string | null },
  ): T[] {
    const hidden = new Set<string>();
    const likeCutoff = laterIso(prefs.deckResetAt, prefs.fullResetAt);
    const skipCutoff = prefs.fullResetAt;
    for (const swipe of swipes) {
      const at = swipe.updated_at ?? '9999-12-31T00:00:00.000Z';
      if (swipe.direction === 'left_skip') {
        if (!skipCutoff || at > skipCutoff) hidden.add(swipe.song_id);
      } else if (!likeCutoff || at > likeCutoff) {
        hidden.add(swipe.song_id);
      }
    }
    return rows.filter((row) => !hidden.has(row.id));
  }

  filterGenres<T extends { station_id?: string | null; station_ids?: string[] | null }>(
    rows: T[],
    genreIds: string[],
  ): T[] {
    if (!genreIds.length) return rows;
    const stations = new Set(stationIdsForGenres(genreIds));
    if (!stations.size) return rows;
    return rows.filter((row) => {
      if (row.station_id && stations.has(row.station_id)) return true;
      return (row.station_ids ?? []).some((id) => stations.has(id));
    });
  }

  async rankRows<T extends {
    id: string;
    artist_id: string;
    created_at?: string | null;
    station_id?: string | null;
    station_ids?: string[] | null;
    like_count?: number | null;
    play_count?: number | null;
  }>(
    userId: string,
    rows: T[],
    seed: string,
  ): Promise<T[]> {
    if (rows.length < 2) return rows;
    const taste = await this.loadTaste(userId);
    const stats = await this.loadStats(rows.map((row) => row.id));
    const collaborative = await this.collaborativeCounts(userId, taste);
    const now = Date.now();
    const scored = rows.map((row) => {
      const stations = [
        row.station_id ?? '',
        ...(Array.isArray(row.station_ids) ? row.station_ids : []),
      ];
      const stat = stats.get(row.id);
      const input: DiscoverRankInput = {
        id: row.id,
        artistId: row.artist_id,
        genreIds: genresForStations(stations),
        createdAt: row.created_at ?? new Date(0).toISOString(),
        likeCount: row.like_count ?? 0,
        playCount: row.play_count ?? 0,
        rightLikes: stat?.right_likes ?? 0,
        leftSkips: stat?.left_skips ?? 0,
        fastSkips: stat?.fast_skips ?? 0,
        completions: stat?.completions ?? 0,
        impressions: stat?.impressions ?? 0,
        recentLikes7d: stat?.recent_likes_7d ?? 0,
        collaborative: collaborative.get(row.id) ?? 0,
      };
      return { row, score: scoreDiscoverCandidate(input, taste, now), ...input };
    });
    const ordered = rerankDiscover(scored, seed || userId);
    return ordered.map((item) => item.row);
  }

  async recordEvent(input: {
    userId: string;
    songId: string;
    artistId?: string | null;
    eventType: string;
    decisionMs?: number | null;
    listenMs?: number | null;
    clipDurationMs?: number | null;
    completionRatio?: number | null;
    muted?: boolean | null;
    genreIds?: string[];
  }): Promise<void> {
    const delta = discoverEventDelta(input);
    try {
      const supabase = getSupabaseClient();
      await supabase.from('discover_interaction_events').insert({
        user_id: input.userId,
        song_id: input.songId,
        artist_id: input.artistId ?? null,
        event_type: input.eventType,
        decision_ms: input.decisionMs ?? null,
        listen_ms: input.listenMs ?? null,
        clip_duration_ms: input.clipDurationMs ?? null,
        completion_ratio: input.completionRatio ?? null,
        muted: input.muted ?? null,
        genre_ids: input.genreIds ?? [],
      });
      await this.bumpSongStats(input.songId, input.eventType, input.decisionMs);
      if (!delta || !input.artistId) return;
      const prefs = await this.getPreferences(input.userId);
      const genreScores = foldTaste(
        prefs.genreScores,
        input.genreIds ?? [],
        delta,
        Date.now(),
        prefs.updatedAt,
      );
      const artistScores = foldTaste(
        prefs.artistScores,
        [input.artistId],
        delta,
        Date.now(),
        prefs.updatedAt,
      );
      await supabase.from('user_discover_preferences').upsert(
        {
          user_id: input.userId,
          genre_scores: genreScores,
          artist_scores: artistScores,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id' },
      );
    } catch (err) {
      this.logger.warn(`Discover event skipped: ${String(err)}`);
    }
  }

  async resetDeck(
    userId: string,
    mode: 'keep_preferences' | 'full_reset',
  ): Promise<{ mode: string; availableCount: number }> {
    const supabase = getSupabaseClient();
    const now = new Date().toISOString();
    const patch =
      mode === 'full_reset'
        ? {
            user_id: userId,
            deck_reset_at: now,
            full_reset_at: now,
            genre_scores: {},
            artist_scores: {},
            updated_at: now,
          }
        : {
            user_id: userId,
            deck_reset_at: now,
            updated_at: now,
          };
    const { error } = await supabase
      .from('user_discover_preferences')
      .upsert(patch, { onConflict: 'user_id' });
    if (error) throw new Error(`Failed to reset Discover deck: ${error.message}`);
    const availableCount = await this.countAvailable(userId);
    return { mode, availableCount };
  }

  private async countAvailable(userId: string): Promise<number> {
    try {
      const supabase = getSupabaseClient();
      const [songsRes, swipesRes, prefs] = await Promise.all([
        supabase
          .from('songs')
          .select('id')
          .eq('status', 'approved')
          .eq('discover_enabled', true)
          .limit(3000),
        supabase
          .from('discover_swipes')
          .select('song_id, direction, updated_at')
          .eq('user_id', userId),
        this.getPreferences(userId),
      ]);
      const rows = ((songsRes.data ?? []) as Array<{ id: string }>).map((row) => row);
      return this.excludeSwiped(rows, (swipesRes.data ?? []) as never, prefs).length;
    } catch {
      return 0;
    }
  }

  private async loadTaste(userId: string): Promise<DiscoverTaste> {
    const supabase = getSupabaseClient();
    const prefs = await this.getPreferences(userId);
    const [userRes, followsRes, feedPrefsRes] = await Promise.all([
      supabase.from('users').select('favorite_genres').eq('id', userId).maybeSingle(),
      supabase.from('artist_follows').select('artist_id').eq('user_id', userId).limit(200),
      supabase
        .from('user_feed_preferences')
        .select('creator_scores')
        .eq('user_id', userId)
        .maybeSingle(),
    ]);
    const favoriteGenres = Array.isArray(
      (userRes.data as { favorite_genres?: string[] } | null)?.favorite_genres,
    )
      ? ((userRes.data as { favorite_genres: string[] }).favorite_genres ?? [])
      : [];
    const artistScores = { ...prefs.artistScores };
    const creatorScores =
      (feedPrefsRes.data as { creator_scores?: Record<string, number> } | null)
        ?.creator_scores ?? {};
    for (const [artistId, score] of Object.entries(creatorScores)) {
      artistScores[artistId] = (artistScores[artistId] ?? 0) + Number(score) * 0.35;
    }
    return {
      genreScores: prefs.genreScores,
      artistScores,
      favoriteGenres,
      followedArtistIds: ((followsRes.data ?? []) as Array<{ artist_id: string }>).map(
        (row) => row.artist_id,
      ),
    };
  }

  private async loadStats(songIds: string[]) {
    const map = new Map<
      string,
      {
        right_likes: number;
        left_skips: number;
        fast_skips: number;
        completions: number;
        impressions: number;
        recent_likes_7d: number;
      }
    >();
    if (!songIds.length) return map;
    try {
      const supabase = getSupabaseClient();
      for (let i = 0; i < songIds.length; i += 200) {
        const chunk = songIds.slice(i, i + 200);
        const { data, error } = await supabase
          .from('song_discover_stats')
          .select(
            'song_id, right_likes, left_skips, fast_skips, completions, impressions, recent_likes_7d',
          )
          .in('song_id', chunk);
        if (error) return map;
        for (const row of (data ?? []) as Array<Record<string, number> & { song_id: string }>) {
          map.set(row.song_id, {
            right_likes: row.right_likes ?? 0,
            left_skips: row.left_skips ?? 0,
            fast_skips: row.fast_skips ?? 0,
            completions: row.completions ?? 0,
            impressions: row.impressions ?? 0,
            recent_likes_7d: row.recent_likes_7d ?? 0,
          });
        }
      }
    } catch {
      // Stats are optional until the migration is applied.
    }
    return map;
  }

  private async collaborativeCounts(
    userId: string,
    _taste: DiscoverTaste,
  ): Promise<Map<string, number>> {
    const scores = new Map<string, number>();
    try {
      const supabase = getSupabaseClient();
      const { data: mine, error } = await supabase
        .from('discover_song_likes')
        .select('song_id')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(40);
      if (error || !mine?.length) return scores;
      const mineIds = (mine as Array<{ song_id: string }>).map((row) => row.song_id);
      const { data: neighbors } = await supabase
        .from('discover_song_likes')
        .select('user_id, song_id')
        .in('song_id', mineIds)
        .limit(500);
      const overlap = new Map<string, number>();
      for (const row of (neighbors ?? []) as Array<{ user_id: string; song_id: string }>) {
        if (row.user_id === userId) continue;
        overlap.set(row.user_id, (overlap.get(row.user_id) ?? 0) + 1);
      }
      const similar = [...overlap.entries()]
        .filter(([, count]) => count >= 2)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 30)
        .map(([id]) => id);
      if (!similar.length) return scores;
      const { data: likes } = await supabase
        .from('discover_song_likes')
        .select('song_id')
        .in('user_id', similar)
        .limit(400);
      const mineSet = new Set(mineIds);
      for (const row of (likes ?? []) as Array<{ song_id: string }>) {
        if (mineSet.has(row.song_id)) continue;
        scores.set(row.song_id, (scores.get(row.song_id) ?? 0) + 1);
      }
    } catch {
      return scores;
    }
    return scores;
  }

  private async bumpSongStats(
    songId: string,
    eventType: string,
    decisionMs?: number | null,
  ): Promise<void> {
    const supabase = getSupabaseClient();
    const { data } = await supabase
      .from('song_discover_stats')
      .select(
        'impressions, right_likes, left_skips, fast_skips, completions, replays, playlist_adds, profile_opens, recent_likes_7d',
      )
      .eq('song_id', songId)
      .maybeSingle();
    const row = (data ?? {}) as Record<string, number>;
    const next = {
      song_id: songId,
      impressions: row.impressions ?? 0,
      right_likes: row.right_likes ?? 0,
      left_skips: row.left_skips ?? 0,
      fast_skips: row.fast_skips ?? 0,
      completions: row.completions ?? 0,
      replays: row.replays ?? 0,
      playlist_adds: row.playlist_adds ?? 0,
      profile_opens: row.profile_opens ?? 0,
      recent_likes_7d: row.recent_likes_7d ?? 0,
      updated_at: new Date().toISOString(),
    };
    if (eventType === 'impression') next.impressions += 1;
    if (eventType === 'swipe_right_like') {
      next.right_likes += 1;
      next.recent_likes_7d += 1;
    }
    if (eventType === 'swipe_left_skip') {
      next.left_skips += 1;
      if (decisionMs != null && decisionMs < 2000) next.fast_skips += 1;
    }
    if (eventType === 'clip_complete') next.completions += 1;
    if (eventType === 'clip_replay') next.replays += 1;
    if (eventType === 'playlist_add') next.playlist_adds += 1;
    if (eventType === 'artist_profile_open') next.profile_opens += 1;
    await supabase.from('song_discover_stats').upsert(next, { onConflict: 'song_id' });
  }
}

function laterIso(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return a > b ? a : b;
}

function labelForGenre(genreId: string): string {
  const stations = STATION_IDS_BY_GENRE[genreId] ?? [];
  const named = stations
    .map((id) => STATION_DISPLAY_NAMES[id])
    .find((label) => label && !/radio$/i.test(label));
  if (named) return named;
  return genreId
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}
