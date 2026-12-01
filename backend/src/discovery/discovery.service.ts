import { Injectable, Logger } from '@nestjs/common';
import { getSupabaseClient } from '../config/supabase.config';
import { deleteStoredObject, storageKeyFromUrl } from '../common/media-store';
import {
  approximatePublicCoords,
  geocodeCityZip,
  LOCATION_VICINITY_RADIUS_KM,
} from '../common/geocode.util';
import {
  hoursSummary,
  parseDirectoryInclude,
  publishStudioLocation,
  sanitizeHours,
  startingAtFromRates,
  normalizePrecision,
} from '../studios/studio-public.util';
import {
  isExplicitFilteredStation,
  stationIdsForGenres,
} from '../radio/station.constants';
import { pinFreshOwnPosts } from './feed-ranking';
import { FeedRankingService } from './feed-ranking.service';
import { ProRadioSubscriptionService } from '../pro-radio-subscription/pro-radio-subscription.service';
import { clampFullSongWindow } from './soundtrack-window';
import { signSongAudioUrl } from '../common/song-audio.util';
import { UsersService } from '../users/users.service';
import { isActionFlood } from '../common/vote-integrity';
import { PushNotificationService } from '../push-notifications/push-notification.service';
import { feedPostIsPublic, shouldAutoHide } from '../moderation/feed-moderation';

export type DiscoveryPeopleSort = 'popularity' | 'songs' | 'recent';

export interface DiscoveryProfile {
  kind?: 'person' | 'studio';
  id: string;
  userId: string;
  displayName: string | null;
  headline: string | null;
  avatarUrl: string | null;
  bio: string | null;
  locationRegion: string | null;
  city?: string | null;
  zipCode?: string | null;
  /** Approximate, not exact — see `vicinityRadiusKm`. */
  lat?: number | null;
  lng?: number | null;
  /** The person is somewhere within this many km of `lat`/`lng`. */
  vicinityRadiusKm?: number | null;
  role: 'artist' | 'service_provider' | 'listener';
  serviceTypes: string[];
  createdAt: string;
  mentorOptIn?: boolean;
  distanceKm?: number;
  isFollowing?: boolean;
  /** Artist catalog stats for glass cards / sort. */
  songCount?: number;
  likeCount?: number;
  playCount?: number;
  listens?: number;
  earsReached?: number;
  /** Studio-only extras. */
  name?: string | null;
  tagline?: string | null;
  heroImageUrl?: string | null;
  locationPrecision?: 'exact' | 'approximate';
  startingAtCents?: number | null;
  startingAtUnit?: string | null;
  ownerUserId?: string | null;
  hoursSummary?: string | null;
}

export interface PeopleDirectoryGroup {
  key: string;
  label: string;
  city: string | null;
  zipCode: string | null;
  count: number;
  people: DiscoveryProfile[];
}

export interface DiscoverFeedPost {
  id: string;
  authorUserId: string;
  authorDisplayName: string | null;
  authorUsername: string | null;
  authorAvatarUrl: string | null;
  authorHeadline: string | null;
  imageUrl: string;
  /** Audio track for 'audio' posts; imageUrl then holds the cover art. */
  audioUrl: string | null;
  /** Still frame for a video post. Empty when the clip has no poster. */
  thumbnailUrl?: string | null;
  mediaType: 'image' | 'video' | 'audio';
  caption: string | null;
  createdAt: string;
  likeCount: number;
  commentCount: number;
  likedByMe: boolean;
  bookmarkedByMe: boolean;
  soundtrackSongId?: string | null;
  soundtrackArtistId?: string | null;
  soundtrackTitle?: string | null;
  soundtrackArtistName?: string | null;
  soundtrackAudioUrl?: string | null;
  soundtrackPlayStartSeconds?: number | null;
  soundtrackPlayEndSeconds?: number | null;
  videoMuted?: boolean;
  tags?: FeedPostTag[];
}

export interface FeedPostTag {
  userId: string;
  displayName: string | null;
  username: string | null;
}

export interface SoundtrackAttachment {
  songId: string;
  artistId: string | null;
  title: string;
  artistName: string;
  audioUrl: string;
  playStartSeconds: number;
  playEndSeconds: number;
}

export interface DiscoverFeedComment {
  id: string;
  postId: string;
  authorUserId: string;
  authorDisplayName: string | null;
  authorAvatarUrl: string | null;
  body: string;
  createdAt: string;
}

export interface DiscoverFeedSearchResult {
  people: Array<{
    userId: string;
    displayName: string | null;
    avatarUrl: string | null;
    headline: string | null;
    role: string | null;
  }>;
  posts: DiscoverFeedPost[];
}

export interface DiscoveryMapHeatBucket {
  lat: number;
  lng: number;
  intensity: number;
  totalLikes: number;
  artistCount: number;
}

export interface DiscoveryMapCluster {
  id: string;
  lat: number;
  lng: number;
  artistCount: number;
  totalLikes: number;
  radiusKm: number;
}

export interface DiscoveryMapArtistMarker {
  artistId: string;
  displayName: string | null;
  avatarUrl: string | null;
  locationRegion: string | null;
  /** Approximate, not exact — see `vicinityRadiusKm`. */
  lat: number;
  lng: number;
  /** The artist is somewhere within this many km of `lat`/`lng`. */
  vicinityRadiusKm: number;
  likeCount: number;
}

type MapRoleFilter = 'artist' | 'service_provider' | 'all';

@Injectable()
export class DiscoveryService {
  private readonly logger = new Logger(DiscoveryService.name);
  private readonly feedRanking = new FeedRankingService();
  private readonly proRadio = new ProRadioSubscriptionService();

  constructor(
    private readonly usersService: UsersService,
    private readonly pushNotification: PushNotificationService,
  ) {}

  private async filterBlockedPosts(
    items: DiscoverFeedPost[],
    viewerUserId?: string | null,
  ): Promise<DiscoverFeedPost[]> {
    if (!viewerUserId || items.length === 0) return items;
    const hidden = await this.usersService.getHiddenAuthorIds(viewerUserId);
    if (!hidden.size) return items;
    return items.filter((post) => !hidden.has(post.authorUserId));
  }

  private inferFeedMediaType(
    url: string,
    audioUrl?: string | null,
  ): 'image' | 'video' | 'audio' {
    if (audioUrl && audioUrl.trim().length > 0) return 'audio';
    const normalized = url.toLowerCase();
    if (
      normalized.includes('.mp4') ||
      normalized.includes('.webm') ||
      normalized.includes('.mov')
    ) {
      return 'video';
    }
    return 'image';
  }

  /** Extract `{userId}/posts/{file}` from a public feed bucket URL. */
  private feedStoragePathFromPublicUrl(imageUrl: string): string | null {
    try {
      const urlObj = new URL(imageUrl);
      const fromStore = storageKeyFromUrl(imageUrl, 'feed');
      if (fromStore) return fromStore;
      const feedMarker = '/storage/v1/object/public/feed/';
      const feedIdx = urlObj.pathname.indexOf(feedMarker);
      if (feedIdx >= 0) {
        return decodeURIComponent(
          urlObj.pathname.slice(feedIdx + feedMarker.length),
        );
      }
      const pathMatch = urlObj.pathname.match(
        /\/storage\/v1\/object\/public\/[^/]+\/(.+)/,
      );
      return pathMatch?.[1] ? decodeURIComponent(pathMatch[1]) : null;
    } catch {
      return null;
    }
  }

  private clampZoom(zoom?: number): number {
    if (zoom == null || !Number.isFinite(zoom)) return 4;
    return Math.max(1, Math.min(16, Math.round(zoom)));
  }

  private gridSizeForHeat(zoom?: number): number {
    const z = this.clampZoom(zoom);
    if (z <= 3) return 6.0;
    if (z <= 5) return 3.0;
    if (z <= 7) return 1.5;
    if (z <= 9) return 0.75;
    if (z <= 11) return 0.35;
    return 0.2;
  }

  private gridSizeForCluster(zoom?: number): number {
    const z = this.clampZoom(zoom);
    if (z <= 3) return 8.0;
    if (z <= 5) return 4.0;
    if (z <= 7) return 2.0;
    if (z <= 9) return 1.0;
    if (z <= 11) return 0.5;
    return 0.25;
  }

  private inBounds(
    lat: number,
    lng: number,
    bounds?: {
      minLat?: number;
      maxLat?: number;
      minLng?: number;
      maxLng?: number;
    },
  ): boolean {
    if (
      bounds?.minLat != null &&
      Number.isFinite(bounds.minLat) &&
      lat < bounds.minLat
    )
      return false;
    if (
      bounds?.maxLat != null &&
      Number.isFinite(bounds.maxLat) &&
      lat > bounds.maxLat
    )
      return false;
    if (
      bounds?.minLng != null &&
      Number.isFinite(bounds.minLng) &&
      lng < bounds.minLng
    )
      return false;
    if (
      bounds?.maxLng != null &&
      Number.isFinite(bounds.maxLng) &&
      lng > bounds.maxLng
    )
      return false;
    return true;
  }

  private toRadians(value: number): number {
    return (value * Math.PI) / 180;
  }

  private haversineKm(
    lat1: number,
    lng1: number,
    lat2: number,
    lng2: number,
  ): number {
    const r = 6371;
    const dLat = this.toRadians(lat2 - lat1);
    const dLng = this.toRadians(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(this.toRadians(lat1)) *
        Math.cos(this.toRadians(lat2)) *
        Math.sin(dLng / 2) *
        Math.sin(dLng / 2);
    return 2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  private async loadMapArtistRows(params: {
    stationId?: string;
    role?: MapRoleFilter;
    minLat?: number;
    maxLat?: number;
    minLng?: number;
    maxLng?: number;
  }): Promise<
    Array<{
      id: string;
      display_name: string | null;
      avatar_url: string | null;
      location_region: string | null;
      role: string | null;
      artist_lat: number;
      artist_lng: number;
      like_count: number;
    }>
  > {
    const supabase = getSupabaseClient();

    let userQuery = supabase
      .from('users')
      .select(
        'id, display_name, avatar_url, location_region, role, artist_lat, artist_lng',
      )
      .eq('discoverable', true)
      .eq('is_banned', false)
      .not('artist_lat', 'is', null)
      .not('artist_lng', 'is', null);

    if (params.role === 'artist') {
      userQuery = userQuery.eq('role', 'artist');
    } else if (params.role === 'service_provider') {
      userQuery = userQuery.eq('role', 'service_provider');
    } else {
      userQuery = userQuery.in('role', ['artist', 'service_provider']);
    }

    // Coordinates get shifted below, so widen the stored-coord filter by the
    // shift distance. Without the padding, someone whose approximate pin lands
    // inside the viewport would be dropped here for sitting just outside it.
    const { latPad, lngPad } = this.vicinityBoundsPadding(
      params.minLat,
      params.maxLat,
    );
    if (params.minLat != null)
      userQuery = userQuery.gte('artist_lat', params.minLat - latPad);
    if (params.maxLat != null)
      userQuery = userQuery.lte('artist_lat', params.maxLat + latPad);
    if (params.minLng != null)
      userQuery = userQuery.gte('artist_lng', params.minLng - lngPad);
    if (params.maxLng != null)
      userQuery = userQuery.lte('artist_lng', params.maxLng + lngPad);

    const { data: users, error: usersError } = await userQuery.limit(3000);
    if (usersError) {
      throw new Error(`Failed to load artist map users: ${usersError.message}`);
    }
    const userRows = (users ?? []) as Array<{
      id: string;
      display_name: string | null;
      avatar_url: string | null;
      location_region: string | null;
      role: string | null;
      artist_lat: number | null;
      artist_lng: number | null;
    }>;
    if (!userRows.length) return [];

    const artistIds = userRows.map((u) => u.id);
    let songsQuery = supabase
      .from('songs')
      .select('artist_id, like_count, station_id')
      .eq('status', 'approved')
      .in('artist_id', artistIds);
    if (params.stationId?.trim()) {
      const stationId = params.stationId.trim();
      songsQuery = songsQuery.or(
        `station_id.eq.${stationId},station_ids.cs.{${stationId}}`,
      );
      if (isExplicitFilteredStation(stationId)) {
        songsQuery = songsQuery.eq('is_explicit', false);
      }
    }
    const { data: songs, error: songsError } = await songsQuery.limit(10000);
    if (songsError) {
      throw new Error(`Failed to load map like totals: ${songsError.message}`);
    }

    const likeMap = new Map<string, number>();
    for (const row of songs ?? []) {
      const artistId = (row as any).artist_id as string | undefined;
      if (!artistId) continue;
      const likes = Number((row as any).like_count ?? 0);
      likeMap.set(
        artistId,
        (likeMap.get(artistId) ?? 0) + (Number.isFinite(likes) ? likes : 0),
      );
    }

    return userRows
      .filter(
        (u) =>
          u.artist_lat != null &&
          u.artist_lng != null &&
          Number.isFinite(u.artist_lat) &&
          Number.isFinite(u.artist_lng),
      )
      .map((u) => {
        // Approximate here rather than at each call site: heat buckets and
        // clusters are built from these rows too, and a bucket holding a
        // single artist would otherwise publish that artist's exact point.
        const approx = approximatePublicCoords(
          u.artist_lat as number,
          u.artist_lng as number,
          u.id,
        );
        return {
          id: u.id,
          display_name: u.display_name ?? null,
          avatar_url: u.avatar_url ?? null,
          location_region: u.location_region ?? null,
          role: u.role ?? null,
          artist_lat: approx.lat,
          artist_lng: approx.lng,
          like_count: likeMap.get(u.id) ?? 0,
        };
      });
  }

  /**
   * Degrees of slack to add to a stored-coordinate bounding box so people whose
   * approximate pin falls inside the viewport survive the database filter.
   */
  private vicinityBoundsPadding(
    minLat?: number,
    maxLat?: number,
  ): { latPad: number; lngPad: number } {
    const latPad = LOCATION_VICINITY_RADIUS_KM / 110.574;
    // A degree of longitude covers less ground toward the poles, so size the
    // padding off whichever edge of the viewport is nearest a pole.
    const edgeLat = Math.max(Math.abs(minLat ?? 0), Math.abs(maxLat ?? 0));
    const cosLat = Math.max(0.01, Math.cos((edgeLat * Math.PI) / 180));
    return { latPad, lngPad: latPad / cosLat };
  }

  async getMapHeat(params: {
    stationId?: string;
    role?: MapRoleFilter;
    zoom?: number;
    minLat?: number;
    maxLat?: number;
    minLng?: number;
    maxLng?: number;
  }): Promise<{ buckets: DiscoveryMapHeatBucket[]; maxIntensity: number }> {
    const rows = await this.loadMapArtistRows(params);
    const grid = this.gridSizeForHeat(params.zoom);
    const buckets = new Map<
      string,
      {
        latSum: number;
        lngSum: number;
        totalLikes: number;
        artistCount: number;
      }
    >();

    for (const row of rows) {
      if (
        !this.inBounds(row.artist_lat, row.artist_lng, {
          minLat: params.minLat,
          maxLat: params.maxLat,
          minLng: params.minLng,
          maxLng: params.maxLng,
        })
      ) {
        continue;
      }
      const keyLat = Math.floor(row.artist_lat / grid);
      const keyLng = Math.floor(row.artist_lng / grid);
      const key = `${keyLat}:${keyLng}`;
      const existing = buckets.get(key) ?? {
        latSum: 0,
        lngSum: 0,
        totalLikes: 0,
        artistCount: 0,
      };
      existing.latSum += row.artist_lat;
      existing.lngSum += row.artist_lng;
      existing.artistCount += 1;
      existing.totalLikes += Math.max(0, row.like_count);
      buckets.set(key, existing);
    }

    let maxIntensity = 0;
    const out: DiscoveryMapHeatBucket[] = [];
    for (const value of buckets.values()) {
      const intensity = value.totalLikes;
      if (intensity > maxIntensity) maxIntensity = intensity;
      out.push({
        lat: value.latSum / value.artistCount,
        lng: value.lngSum / value.artistCount,
        intensity,
        totalLikes: value.totalLikes,
        artistCount: value.artistCount,
      });
    }

    return {
      buckets: out.sort((a, b) => b.intensity - a.intensity).slice(0, 600),
      maxIntensity,
    };
  }

  async getMapClusters(params: {
    stationId?: string;
    role?: MapRoleFilter;
    zoom?: number;
    minLat?: number;
    maxLat?: number;
    minLng?: number;
    maxLng?: number;
  }): Promise<{ clusters: DiscoveryMapCluster[] }> {
    const rows = await this.loadMapArtistRows(params);
    const grid = this.gridSizeForCluster(params.zoom);
    const clusters = new Map<
      string,
      {
        latSum: number;
        lngSum: number;
        totalLikes: number;
        artistCount: number;
      }
    >();

    for (const row of rows) {
      if (
        !this.inBounds(row.artist_lat, row.artist_lng, {
          minLat: params.minLat,
          maxLat: params.maxLat,
          minLng: params.minLng,
          maxLng: params.maxLng,
        })
      ) {
        continue;
      }
      const keyLat = Math.floor(row.artist_lat / grid);
      const keyLng = Math.floor(row.artist_lng / grid);
      const key = `${keyLat}:${keyLng}`;
      const existing = clusters.get(key) ?? {
        latSum: 0,
        lngSum: 0,
        totalLikes: 0,
        artistCount: 0,
      };
      existing.latSum += row.artist_lat;
      existing.lngSum += row.artist_lng;
      existing.artistCount += 1;
      existing.totalLikes += Math.max(0, row.like_count);
      clusters.set(key, existing);
    }

    const out: DiscoveryMapCluster[] = [];
    for (const [key, value] of clusters.entries()) {
      const lat = value.latSum / value.artistCount;
      const lng = value.lngSum / value.artistCount;
      out.push({
        id: key,
        lat,
        lng,
        artistCount: value.artistCount,
        totalLikes: value.totalLikes,
        radiusKm: Math.max(8, Math.round(grid * 55)),
      });
    }
    return {
      clusters: out
        .sort(
          (a, b) =>
            b.artistCount - a.artistCount || b.totalLikes - a.totalLikes,
        )
        .slice(0, 300),
    };
  }

  async getMapArtists(params: {
    stationId?: string;
    role?: MapRoleFilter;
    minLat?: number;
    maxLat?: number;
    minLng?: number;
    maxLng?: number;
    clusterLat?: number;
    clusterLng?: number;
    clusterRadiusKm?: number;
    limit?: number;
    offset?: number;
  }): Promise<{ items: DiscoveryMapArtistMarker[]; total: number }> {
    const rows = await this.loadMapArtistRows(params);
    const filtered = rows.filter((row) => {
      if (
        !this.inBounds(row.artist_lat, row.artist_lng, {
          minLat: params.minLat,
          maxLat: params.maxLat,
          minLng: params.minLng,
          maxLng: params.maxLng,
        })
      ) {
        return false;
      }
      if (
        params.clusterLat != null &&
        params.clusterLng != null &&
        params.clusterRadiusKm != null &&
        Number.isFinite(params.clusterRadiusKm)
      ) {
        const distance = this.haversineKm(
          row.artist_lat,
          row.artist_lng,
          params.clusterLat,
          params.clusterLng,
        );
        if (distance > params.clusterRadiusKm) return false;
      }
      return true;
    });

    const sorted = filtered.sort(
      (a, b) =>
        b.like_count - a.like_count ||
        a.display_name?.localeCompare(b.display_name ?? '') ||
        0,
    );
    const offset = Math.max(0, params.offset ?? 0);
    const limit = Math.min(200, Math.max(1, params.limit ?? 100));
    const paged = sorted.slice(offset, offset + limit);

    return {
      total: sorted.length,
      items: paged.map((row) => ({
        artistId: row.id,
        displayName: row.display_name ?? null,
        avatarUrl: row.avatar_url ?? null,
        locationRegion: row.location_region ?? null,
        // Already approximated in loadMapArtistRows.
        lat: row.artist_lat,
        lng: row.artist_lng,
        vicinityRadiusKm: LOCATION_VICINITY_RADIUS_KM,
        likeCount: row.like_count,
      })),
    };
  }

  private deterministicSeededRank(id: string, seed: string): number {
    const input = `${seed}:${id}`;
    let hash = 0;
    for (let i = 0; i < input.length; i += 1) {
      hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
    }
    return hash;
  }

  /**
   * Nearby People directory: discoverable users with a city / region / ZIP.
   * Map pins are approximate (city-level + fuzzed) — never exact GPS.
   * Lazy-geocodes missing coords so older profiles still appear on the map.
   */
  async listPeopleDirectory(params: {
    viewerUserId?: string;
    lat?: number;
    lng?: number;
    radiusKm?: number;
    limit?: number;
    include?: string;
    role?: 'artist' | 'service_provider' | 'listener';
  }): Promise<{
    items: DiscoveryProfile[];
    byCity: PeopleDirectoryGroup[];
    byZip: PeopleDirectoryGroup[];
    total: number;
  }> {
    const limit = Math.min(Math.max(params.limit ?? 200, 1), 500);
    const include = parseDirectoryInclude(params.include);
    const supabase = getSupabaseClient();

    const roles = params.role
      ? [params.role]
      : (['artist', 'service_provider', 'listener'] as const);

    const { data: users, error } = include.people
      ? await supabase
          .from('users')
          .select(
            'id, display_name, headline, avatar_url, bio, location_region, city, zip_code, artist_lat, artist_lng, role, created_at',
          )
          .eq('discoverable', true)
          .eq('is_banned', false)
          .in('role', [...roles])
          .or('city.not.is.null,zip_code.not.is.null,location_region.not.is.null')
          .order('city', { ascending: true, nullsFirst: false })
          .limit(limit)
      : { data: [], error: null };

    if (error) {
      throw new Error(`Failed to load people directory: ${error.message}`);
    }

    type RawUser = {
      id: string;
      display_name: string | null;
      headline: string | null;
      avatar_url: string | null;
      bio: string | null;
      location_region: string | null;
      city: string | null;
      zip_code: string | null;
      artist_lat: number | null;
      artist_lng: number | null;
      role: DiscoveryProfile['role'];
      created_at: string;
    };

    const eligible = ((users || []) as RawUser[]).filter((u) => {
      if (params.viewerUserId && u.id === params.viewerUserId) return false;
      const city = (u.city ?? '').toString().trim();
      const zip = (u.zip_code ?? '').toString().trim();
      const region = (u.location_region ?? '').toString().trim();
      return city.length > 0 || zip.length > 0 || region.length > 0;
    });

    // Resolve map coords from ZIP whenever we have one (backfills older
    // city-centroid pins). City is only used when ZIP is missing.
    const zipOf = (u: RawUser) => (u.zip_code ?? '').toString().trim();
    const cityOf = (u: RawUser) =>
      (u.city ?? '').toString().trim() ||
      (u.location_region ?? '').toString().trim();
    const missingCoords = (u: RawUser) => {
      const lat = u.artist_lat != null ? Number(u.artist_lat) : NaN;
      const lng = u.artist_lng != null ? Number(u.artist_lng) : NaN;
      return !Number.isFinite(lat) || !Number.isFinite(lng);
    };

    const uniqueZips = [
      ...new Set(eligible.map(zipOf).filter((z) => z.length > 0)),
    ].slice(0, 40);
    const uniqueCities = [
      ...new Set(
        eligible
          .filter((u) => !zipOf(u) && missingCoords(u))
          .map(cityOf)
          .filter((c) => c.length > 0),
      ),
    ].slice(0, 15);

    const placeGeo = new Map<string, { lat: number; lng: number }>();
    await Promise.all([
      ...uniqueZips.map(async (zip) => {
        const geo = await geocodeCityZip('', zip);
        if (geo) placeGeo.set(`zip:${zip.toLowerCase()}`, geo);
      }),
      ...uniqueCities.map(async (city) => {
        const geo = await geocodeCityZip(city, null);
        if (geo) placeGeo.set(`city:${city.toLowerCase()}`, geo);
      }),
    ]);

    const persistUpdates: Array<{ id: string; lat: number; lng: number }> = [];
    for (const u of eligible) {
      const zip = zipOf(u);
      const city = cityOf(u);
      const geo = zip
        ? placeGeo.get(`zip:${zip.toLowerCase()}`)
        : city
          ? placeGeo.get(`city:${city.toLowerCase()}`)
          : undefined;
      if (!geo) continue;

      const prevLat =
        u.artist_lat != null && Number.isFinite(Number(u.artist_lat))
          ? Number(u.artist_lat)
          : null;
      const prevLng =
        u.artist_lng != null && Number.isFinite(Number(u.artist_lng))
          ? Number(u.artist_lng)
          : null;
      // Persist when unset, or when a ZIP centroid replaces an old city pin
      // (more than ~500 m apart — Open-Meteo jitter alone is smaller).
      const shouldPersist =
        prevLat == null ||
        prevLng == null ||
        (zip.length > 0 &&
          this.haversineKm(prevLat, prevLng, geo.lat, geo.lng) > 0.5);

      u.artist_lat = geo.lat;
      u.artist_lng = geo.lng;
      if (shouldPersist) {
        persistUpdates.push({ id: u.id, lat: geo.lat, lng: geo.lng });
      }
    }
    // Best-effort persist so the next load doesn't re-geocode.
    if (persistUpdates.length > 0) {
      void Promise.all(
        persistUpdates.map((p) =>
          supabase
            .from('users')
            .update({ artist_lat: p.lat, artist_lng: p.lng })
            .eq('id', p.id),
        ),
      ).catch(() => undefined);
    }

    let items: DiscoveryProfile[] = eligible.map((u) => {
      const city =
        (u.city ?? '').toString().trim() ||
        (u.location_region ?? '').toString().trim() ||
        null;
      const zipCode = (u.zip_code ?? '').toString().trim() || null;
      const rawLat =
        u.artist_lat != null && Number.isFinite(Number(u.artist_lat))
          ? Number(u.artist_lat)
          : null;
      const rawLng =
        u.artist_lng != null && Number.isFinite(Number(u.artist_lng))
          ? Number(u.artist_lng)
          : null;
      // Never expose exact stored coords — publish a point inside the
      // person's general vicinity instead.
      let lat: number | null = null;
      let lng: number | null = null;
      if (rawLat != null && rawLng != null) {
        const approx = approximatePublicCoords(rawLat, rawLng, u.id);
        lat = approx.lat;
        lng = approx.lng;
      }
      let distanceKm: number | undefined;
      if (
        params.lat != null &&
        params.lng != null &&
        lat != null &&
        lng != null
      ) {
        distanceKm = this.haversineKm(params.lat, params.lng, lat, lng);
      }
      return {
        kind: 'person' as const,
        id: u.id,
        userId: u.id,
        displayName: u.display_name ?? null,
        headline: u.headline ?? null,
        avatarUrl: u.avatar_url ?? null,
        bio: u.bio ?? null,
        locationRegion: u.location_region ?? null,
        city,
        zipCode,
        lat,
        lng,
        vicinityRadiusKm: lat != null ? LOCATION_VICINITY_RADIUS_KM : null,
        role: u.role,
        serviceTypes: [] as string[],
        createdAt: u.created_at,
        distanceKm,
      };
    });

    if (include.studios) {
      const studioItems = await this.listStudioDirectoryItems({
        viewerUserId: params.viewerUserId,
        lat: params.lat,
        lng: params.lng,
        limit,
      });
      items = items.concat(studioItems);
    }

    if (
      params.lat != null &&
      params.lng != null &&
      params.radiusKm != null &&
      params.radiusKm > 0
    ) {
      items = items.filter(
        (p) => p.distanceKm != null && p.distanceKm <= params.radiusKm!,
      );
      items.sort(
        (a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity),
      );
    } else {
      items.sort((a, b) => {
        const ca = (a.city ?? '').toLowerCase();
        const cb = (b.city ?? '').toLowerCase();
        if (ca !== cb) return ca.localeCompare(cb);
        return (a.displayName ?? '').localeCompare(b.displayName ?? '');
      });
    }

    const byCityMap = new Map<string, DiscoveryProfile[]>();
    const byZipMap = new Map<string, DiscoveryProfile[]>();
    for (const person of items) {
      const cityKey = (person.city ?? '').trim() || 'Unknown city';
      const zipKey = (person.zipCode ?? '').trim();
      const cityList = byCityMap.get(cityKey) ?? [];
      cityList.push(person);
      byCityMap.set(cityKey, cityList);
      if (zipKey) {
        const zipList = byZipMap.get(zipKey) ?? [];
        zipList.push(person);
        byZipMap.set(zipKey, zipList);
      }
    }

    const byCity: PeopleDirectoryGroup[] = [...byCityMap.entries()]
      .map(([key, people]) => ({
        key: `city:${key}`,
        label: key,
        city: key === 'Unknown city' ? null : key,
        zipCode: null,
        count: people.length,
        people,
      }))
      .sort((a, b) => a.label.localeCompare(b.label));

    const byZip: PeopleDirectoryGroup[] = [...byZipMap.entries()]
      .map(([key, people]) => ({
        key: `zip:${key}`,
        label: key,
        city: people[0]?.city ?? null,
        zipCode: key,
        count: people.length,
        people,
      }))
      .sort((a, b) => a.label.localeCompare(b.label));

    return { items, byCity, byZip, total: items.length };
  }

  private async listStudioDirectoryItems(params: {
    viewerUserId?: string;
    lat?: number;
    lng?: number;
    limit: number;
  }): Promise<DiscoveryProfile[]> {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('studios')
      .select(
        `
        id,
        owner_user_id,
        name,
        tagline,
        hero_image_url,
        hours,
        city,
        zip_code,
        lat,
        lng,
        location_precision,
        is_published,
        created_at,
        studio_rates ( price_cents, unit )
      `,
      )
      .eq('is_published', true)
      .order('name', { ascending: true })
      .limit(params.limit);
    if (error) {
      this.logger.warn(`Studio directory failed: ${error.message}`);
      return [];
    }

    const rows = (data ?? []) as Array<{
      id: string;
      owner_user_id: string;
      name: string;
      tagline: string | null;
      hero_image_url: string | null;
      hours?: unknown;
      city: string | null;
      zip_code: string | null;
      lat: number | null;
      lng: number | null;
      location_precision: string;
      created_at: string;
      studio_rates?: Array<{ price_cents: number | null; unit: string | null }>;
    }>;

    return rows
      .filter((s) => !params.viewerUserId || s.owner_user_id !== params.viewerUserId)
      .map((s) => {
        const precision = normalizePrecision(s.location_precision);
        const rawLat =
          s.lat != null && Number.isFinite(Number(s.lat)) ? Number(s.lat) : null;
        const rawLng =
          s.lng != null && Number.isFinite(Number(s.lng)) ? Number(s.lng) : null;
        let lat: number | null = null;
        let lng: number | null = null;
        let vicinityRadiusKm: number | null = null;
        if (rawLat != null && rawLng != null) {
          const pub = publishStudioLocation(rawLat, rawLng, s.id, precision);
          lat = pub.lat;
          lng = pub.lng;
          vicinityRadiusKm = pub.vicinityRadiusKm;
        }
        const starting = startingAtFromRates(s.studio_rates ?? []);
        let distanceKm: number | undefined;
        if (
          params.lat != null &&
          params.lng != null &&
          lat != null &&
          lng != null
        ) {
          distanceKm = this.haversineKm(params.lat, params.lng, lat, lng);
        }
        return {
          kind: 'studio' as const,
          id: s.id,
          userId: s.owner_user_id,
          ownerUserId: s.owner_user_id,
          displayName: s.name,
          name: s.name,
          headline: s.tagline,
          tagline: s.tagline,
          avatarUrl: s.hero_image_url,
          heroImageUrl: s.hero_image_url,
          bio: null,
          locationRegion: null,
          city: (s.city ?? '').trim() || null,
          zipCode: (s.zip_code ?? '').trim() || null,
          lat,
          lng,
          vicinityRadiusKm,
          locationPrecision: precision,
          startingAtCents: starting.cents,
          startingAtUnit: starting.unit,
          hoursSummary: hoursSummary(sanitizeHours(s.hours)),
          role: 'service_provider' as const,
          serviceTypes: [] as string[],
          createdAt: s.created_at,
          distanceKm,
        };
      });
  }

  private async loadArtistSongStats(
    artistIds: string[],
  ): Promise<
    Map<
      string,
      {
        songCount: number;
        likeCount: number;
        playCount: number;
        listens: number;
        earsReached: number;
        stationIds: Set<string>;
      }
    >
  > {
    const stats = new Map<
      string,
      {
        songCount: number;
        likeCount: number;
        playCount: number;
        listens: number;
        earsReached: number;
        stationIds: Set<string>;
      }
    >();
    if (artistIds.length === 0) return stats;
    const supabase = getSupabaseClient();
    const { data: songs } = await supabase
      .from('songs')
      .select(
        'artist_id, like_count, play_count, profile_play_count, station_id, station_ids, status',
      )
      .in('artist_id', artistIds)
      .eq('status', 'approved');
    for (const song of (songs ?? []) as Array<{
      artist_id: string | null;
      like_count: number | null;
      play_count: number | null;
      profile_play_count: number | null;
      station_id: string | null;
      station_ids: string[] | null;
    }>) {
      if (!song.artist_id) continue;
      const current = stats.get(song.artist_id) ?? {
        songCount: 0,
        likeCount: 0,
        playCount: 0,
        listens: 0,
        earsReached: 0,
        stationIds: new Set<string>(),
      };
      current.songCount += 1;
      current.likeCount += song.like_count ?? 0;
      const plays =
        (song.play_count ?? 0) + (song.profile_play_count ?? 0);
      current.playCount += plays;
      current.listens += plays;
      current.earsReached += plays;
      if (song.station_id) current.stationIds.add(song.station_id);
      if (Array.isArray(song.station_ids)) {
        for (const id of song.station_ids) {
          if (id) current.stationIds.add(String(id));
        }
      }
      stats.set(song.artist_id, current);
    }
    return stats;
  }

  async listPeople(params: {
    viewerUserId?: string;
    serviceType?: string;
    location?: string;
    search?: string;
    role?: 'artist' | 'service_provider' | 'all';
    includeListeners?: boolean;
    mode?: 'default' | 'random';
    sort?: DiscoveryPeopleSort;
    genre?: string;
    seed?: string;
    limit?: number;
    offset?: number;
    minRateCents?: number;
    maxRateCents?: number;
    lat?: number;
    lng?: number;
    radiusKm?: number;
  }): Promise<{ items: DiscoveryProfile[]; total: number }> {
    const limit = Math.min(params.limit ?? 20, 50);
    const offset = params.offset ?? 0;
    const supabase = getSupabaseClient();
    const mode = params.mode ?? 'default';
    const sort: DiscoveryPeopleSort =
      params.sort === 'popularity' || params.sort === 'songs'
        ? params.sort
        : 'recent';
    const genreStations = stationIdsForGenres(
      params.genre?.trim() ? [params.genre.trim()] : [],
    );
    const needsFullScan =
      mode === 'random' ||
      sort !== 'recent' ||
      genreStations.length > 0;
    const seed =
      (params.seed ?? '').trim() || new Date().toISOString().slice(0, 10);

    // Build list of Catalyst (service provider) user_ids with their types and mentor flag
    const { data: providerRows } = await supabase
      .from('service_providers')
      .select('id, user_id, bio, location_region, mentor_opt_in');
    const providerByUserId = new Map(
      (providerRows || []).map((p: any) => [p.user_id, p]),
    );
    const providerIds = (providerRows || []).map((p: any) => p.id);

    const { data: typeRows } = await supabase
      .from('service_provider_types')
      .select('provider_id, service_type')
      .in('provider_id', providerIds);
    const typesByProviderId = new Map<string, string[]>();
    for (const t of typeRows || []) {
      const list = typesByProviderId.get(t.provider_id) ?? [];
      list.push(t.service_type);
      typesByProviderId.set(t.provider_id, list);
    }

    // Nearby: get provider user_ids and distance from PostGIS RPC
    let nearbyMap = new Map<string, number>();
    if (
      params.role === 'service_provider' &&
      params.lat != null &&
      params.lng != null &&
      params.radiusKm != null &&
      params.radiusKm > 0
    ) {
      const { data: nearby } = await supabase.rpc('get_provider_ids_nearby', {
        p_lat: params.lat,
        p_lng: params.lng,
        p_radius_km: params.radiusKm,
      });
      if (Array.isArray(nearby)) {
        nearbyMap = new Map(
          (nearby as { user_id: string; distance_km: number }[]).map((r) => [
            r.user_id,
            r.distance_km,
          ]),
        );
      }
    }

    // Price range: user_ids of providers that have at least one active listing in range
    const providerIdToUserId = new Map(
      (providerRows || []).map((p: any) => [p.id, p.user_id]),
    );
    let userIdsInPriceRange: Set<string> | null = null;
    if (
      (params.minRateCents != null || params.maxRateCents != null) &&
      providerIds.length > 0
    ) {
      const { data: listingRows } = await supabase
        .from('service_listings')
        .select('provider_id, rate_cents')
        .eq('status', 'active')
        .in('provider_id', providerIds);
      const minR = params.minRateCents ?? 0;
      const maxR = params.maxRateCents ?? Number.MAX_SAFE_INTEGER;
      const providerIdsInRange = new Set(
        (listingRows || [])
          .filter((l: any) => {
            const rate = l.rate_cents;
            if (rate == null) return false;
            return rate >= minR && rate <= maxR;
          })
          .map((l: any) => l.provider_id),
      );
      userIdsInPriceRange = new Set(
        [...providerIdsInRange]
          .map((pid) => providerIdToUserId.get(pid))
          .filter(Boolean) as string[],
      );
    }

    let userQuery = supabase
      .from('users')
      .select(
        'id, display_name, username, headline, avatar_url, bio, location_region, role, created_at',
        { count: 'exact' },
      )
      .in(
        'role',
        params.includeListeners
          ? ['artist', 'service_provider', 'listener', 'admin']
          : ['artist', 'service_provider'],
      )
      .eq('discoverable', true)
      .eq('is_banned', false);

    if (params.role === 'artist') userQuery = userQuery.eq('role', 'artist');
    if (params.role === 'service_provider') {
      userQuery = userQuery.eq('role', 'service_provider');
      const nearbyIds = nearbyMap.size > 0 ? [...nearbyMap.keys()] : null;
      const priceIds =
        userIdsInPriceRange != null && userIdsInPriceRange.size > 0
          ? [...userIdsInPriceRange]
          : null;
      if (nearbyIds && priceIds) {
        const intersection = nearbyIds.filter((id) =>
          userIdsInPriceRange!.has(id),
        );
        if (intersection.length > 0)
          userQuery = userQuery.in('id', intersection);
        else return { items: [], total: 0 };
      } else if (nearbyIds) {
        userQuery = userQuery.in('id', nearbyIds);
      } else if (priceIds) {
        userQuery = userQuery.in('id', priceIds);
      }
    }

    if (params.location?.trim()) {
      userQuery = userQuery.ilike(
        'location_region',
        `%${params.location.trim()}%`,
      );
    }
    if (params.search?.trim()) {
      // Escape commas/% so PostgREST or() filter stays valid for artist names.
      const raw = params.search.trim().replace(/[,()]/g, ' ');
      const term = `%${raw}%`;
      userQuery = userQuery.or(
        `display_name.ilike.${term},username.ilike.${term},headline.ilike.${term},bio.ilike.${term}`,
      );
    }

    let usersResult: { data: any[] | null; count: number | null } | null = null;
    if (needsFullScan) {
      const { data: users, count: totalCount } = await userQuery.order(
        'created_at',
        { ascending: false },
      );
      usersResult = { data: users as any[] | null, count: totalCount ?? null };
    } else {
      const { data: users, count: totalCount } = await userQuery
        .order('created_at', { ascending: false })
        .range(offset, offset + limit - 1);
      usersResult = { data: users as any[] | null, count: totalCount ?? null };
    }
    const users = usersResult.data;
    const totalCount = usersResult.count;

    if (!users?.length) {
      return { items: [], total: totalCount ?? 0 };
    }

    let filtered = users;
    if (params.viewerUserId) {
      filtered = filtered.filter((u) => u.id !== params.viewerUserId);
    }
    if (params.serviceType?.trim()) {
      const st = params.serviceType.trim();
      filtered = filtered.filter((u) => {
        if (u.role === 'artist') return true;
        const prov = providerByUserId.get(u.id);
        if (!prov) return false;
        const types = typesByProviderId.get(prov.id) ?? [];
        return types.some((t) => t.toLowerCase() === st.toLowerCase());
      });
    }

    const followMap = new Set<string>();
    if (params.viewerUserId && filtered.length > 0) {
      const targetIds = filtered.map((u: any) => u.id);
      const { data: followRows } = await supabase
        .from('user_follows')
        .select('followed_user_id')
        .eq('follower_user_id', params.viewerUserId)
        .in('followed_user_id', targetIds);
      for (const r of followRows || []) {
        followMap.add((r as any).followed_user_id);
      }
    }

    const artistIds = filtered
      .filter((u) => u.role === 'artist')
      .map((u) => u.id as string);
    const songStats = await this.loadArtistSongStats(artistIds);

    if (genreStations.length > 0) {
      const genreSet = new Set(genreStations);
      filtered = filtered.filter((u) => {
        if (u.role !== 'artist') return false;
        const stats = songStats.get(u.id);
        if (!stats) return false;
        for (const stationId of stats.stationIds) {
          if (genreSet.has(stationId)) return true;
        }
        return false;
      });
    }

    let items: DiscoveryProfile[] = filtered.map((u) => {
      const prov = providerByUserId.get(u.id);
      const providerId = prov?.id;
      const serviceTypes = providerId
        ? (typesByProviderId.get(providerId) ?? [])
        : [];
      const distanceKm = nearbyMap.get(u.id);
      const stats = songStats.get(u.id);
      return {
        id: u.id,
        userId: u.id,
        displayName: u.display_name ?? null,
        headline: u.headline ?? null,
        avatarUrl: u.avatar_url ?? null,
        bio: u.bio ?? null,
        locationRegion: u.location_region ?? prov?.location_region ?? null,
        role: u.role,
        serviceTypes,
        createdAt: u.created_at,
        mentorOptIn: prov?.mentor_opt_in ?? false,
        distanceKm,
        isFollowing: followMap.has(u.id),
        songCount: stats?.songCount ?? 0,
        likeCount: stats?.likeCount ?? 0,
        playCount: stats?.playCount ?? 0,
        listens: stats?.listens ?? 0,
        earsReached: stats?.earsReached ?? 0,
      };
    });

    // Sort by distance when nearby was used
    if (nearbyMap.size > 0) {
      items.sort((a, b) => {
        const da = a.distanceKm ?? Infinity;
        const db = b.distanceKm ?? Infinity;
        return da - db;
      });
    } else if (mode === 'random') {
      items.sort(
        (a, b) =>
          this.deterministicSeededRank(a.userId, seed) -
          this.deterministicSeededRank(b.userId, seed),
      );
    } else if (sort === 'popularity') {
      const score = (p: DiscoveryProfile) =>
        (p.earsReached ?? 0) + (p.likeCount ?? 0) * 5;
      items.sort((a, b) => score(b) - score(a));
    } else if (sort === 'songs') {
      items.sort(
        (a, b) =>
          (b.songCount ?? 0) - (a.songCount ?? 0) ||
          (b.likeCount ?? 0) - (a.likeCount ?? 0),
      );
    } else {
      items.sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );
    }

    const total = needsFullScan ? items.length : (totalCount ?? items.length);
    if (needsFullScan) {
      items = items.slice(offset, offset + limit);
    }

    return { items, total };
  }

  /**
   * Hydrate raw discover_feed_posts rows with author + engagement totals so
   * every surface (Pro Networks Home, Search, Networks Radio Social) returns
   * the same shape.
   */
  private async hydrateFeedPosts(
    rows: any[],
    viewerUserId?: string | null,
  ): Promise<DiscoverFeedPost[]> {
    if (!rows.length) return [];
    const supabase = getSupabaseClient();
    const postIds = rows.map((r) => r.id as string);

    const [likeAgg, commentAgg, viewerLikes, viewerBookmarks] =
      await Promise.all([
        supabase
          .from('discover_feed_post_likes')
          .select('post_id')
          .in('post_id', postIds),
        supabase
          .from('discover_feed_post_comments')
          .select('post_id, deleted_at')
          .in('post_id', postIds)
          .is('deleted_at', null),
        viewerUserId
          ? supabase
              .from('discover_feed_post_likes')
              .select('post_id')
              .eq('user_id', viewerUserId)
              .in('post_id', postIds)
          : Promise.resolve({ data: [] as Array<{ post_id: string }> }),
        viewerUserId
          ? supabase
              .from('discover_feed_post_bookmarks')
              .select('post_id')
              .eq('user_id', viewerUserId)
              .in('post_id', postIds)
          : Promise.resolve({ data: [] as Array<{ post_id: string }> }),
      ]);

    const likeCounts = new Map<string, number>();
    for (const row of (likeAgg.data ?? []) as Array<{ post_id: string }>) {
      likeCounts.set(row.post_id, (likeCounts.get(row.post_id) ?? 0) + 1);
    }
    const commentCounts = new Map<string, number>();
    for (const row of (commentAgg.data ?? []) as Array<{ post_id: string }>) {
      commentCounts.set(row.post_id, (commentCounts.get(row.post_id) ?? 0) + 1);
    }
    const viewerLikedSet = new Set<string>(
      ((viewerLikes.data ?? []) as Array<{ post_id: string }>).map(
        (r) => r.post_id,
      ),
    );
    const viewerBookmarkedSet = new Set<string>(
      ((viewerBookmarks.data ?? []) as Array<{ post_id: string }>).map(
        (r) => r.post_id,
      ),
    );

    const mapped = rows.map((r) => {
      const u = r.users;
      const imageUrl = r.image_url as string;
      const audioUrl = (r.audio_url as string | null) ?? null;
      return {
        id: r.id,
        authorUserId: r.author_user_id,
        authorDisplayName: u?.display_name ?? null,
        authorUsername: u?.username ?? null,
        authorAvatarUrl: u?.avatar_url ?? null,
        authorHeadline: u?.headline ?? null,
        imageUrl,
        audioUrl,
        thumbnailUrl: (r.thumbnail_url as string | null) ?? null,
        mediaType: this.inferFeedMediaType(String(imageUrl ?? ''), audioUrl),
        caption: r.caption ?? null,
        createdAt: r.created_at,
        likeCount: likeCounts.get(r.id) ?? 0,
        commentCount: commentCounts.get(r.id) ?? 0,
        likedByMe: viewerLikedSet.has(r.id),
        bookmarkedByMe: viewerBookmarkedSet.has(r.id),
      };
    });
    return this.attachPostExtras(mapped);
  }

  /**
   * List discover feed posts (endless scroll). Cursor is created_at of last item.
   * scope='following' returns only posts authored by users the viewer follows
   * (per user_follows). scope='all' returns the global feed.
   */
  async listFeedPosts(params: {
    limit?: number;
    cursor?: string; // ISO date string, exclusive (posts before this)
    viewerUserId?: string | null;
    scope?: 'all' | 'following';
    seed?: string;
    mediaType?: 'all' | 'video' | 'posts';
  }): Promise<{ items: DiscoverFeedPost[]; nextCursor: string | null }> {
    if (params.seed) {
      return this.listRankedFeedPosts(params);
    }
    const limit = Math.min(params.limit ?? 20, 50);
    const supabase = getSupabaseClient();

    let query = supabase
      .from('discover_feed_posts')
      .select(
        `
        id,
        author_user_id,
        image_url,
        thumbnail_url,
        audio_url,
        caption,
        created_at,
        users!author_user_id(display_name, username, avatar_url, headline)
      `,
      )
      .eq('moderation_status', 'visible')
      .order('created_at', { ascending: false })
      .limit(limit + 1);

    if (params.cursor) {
      query = query.lt('created_at', params.cursor);
    }

    if (params.scope === 'following' && params.viewerUserId) {
      const { data: follows } = await supabase
        .from('user_follows')
        .select('followed_user_id')
        .eq('follower_user_id', params.viewerUserId);
      const followedIds = (follows ?? []).map(
        (r: any) => r.followed_user_id as string,
      );
      if (!followedIds.length) {
        return { items: [], nextCursor: null };
      }
      query = query.in('author_user_id', followedIds);
    }

    const { data: rows, error } = await query;
    if (error)
      throw new Error(`Failed to fetch discover feed: ${error.message}`);

    const list = (rows || []) as any[];
    const hasMore = list.length > limit;
    const slice = hasMore ? list.slice(0, limit) : list;
    const nextCursor =
      hasMore && slice.length > 0 ? slice[slice.length - 1].created_at : null;

    const hydrated = await this.filterBlockedPosts(
      await this.hydrateFeedPosts(slice, params.viewerUserId ?? null),
      params.viewerUserId ?? null,
    );
    const ranked = await this.feedRanking.rankPosts(hydrated, params.viewerUserId, {
      seed: 'chronological-page',
      scope: params.scope === 'following' ? 'following' : 'all',
    });
    const items = pinFreshOwnPosts(ranked, params.viewerUserId);

    return { items, nextCursor };
  }

  /**
   * Personalized Reels and Posts. The cursor is `r:<offset>` into a ranked
   * candidate window so paging stays stable for one seed.
   */
  private async listRankedFeedPosts(params: {
    limit?: number;
    cursor?: string;
    viewerUserId?: string | null;
    scope?: 'all' | 'following';
    seed?: string;
    mediaType?: 'all' | 'video' | 'posts';
  }): Promise<{ items: DiscoverFeedPost[]; nextCursor: string | null }> {
    const limit = Math.min(params.limit ?? 20, 50);
    const offset = params.cursor?.startsWith('r:')
      ? Math.max(0, Number.parseInt(params.cursor.slice(2), 10) || 0)
      : 0;
    const supabase = getSupabaseClient();
    let query = supabase
      .from('discover_feed_posts')
      .select(
        `
        id,
        author_user_id,
        image_url,
        thumbnail_url,
        audio_url,
        caption,
        created_at,
        users!author_user_id(display_name, username, avatar_url, headline)
      `,
      )
      .eq('moderation_status', 'visible')
      .order('created_at', { ascending: false })
      .limit(400);

    if (params.scope === 'following' && params.viewerUserId) {
      const { data: follows } = await supabase
        .from('user_follows')
        .select('followed_user_id')
        .eq('follower_user_id', params.viewerUserId);
      const followedIds = (follows ?? []).map(
        (r: { followed_user_id: string }) => r.followed_user_id,
      );
      if (!followedIds.length) return { items: [], nextCursor: null };
      query = query.in('author_user_id', followedIds);
    }

    const { data: rows, error } = await query;
    if (error) throw new Error(`Failed to fetch discover feed: ${error.message}`);
    const hydrated = await this.filterBlockedPosts(
      await this.hydrateFeedPosts((rows || []) as never[], params.viewerUserId ?? null),
      params.viewerUserId ?? null,
    );
    const media = params.mediaType ?? 'all';
    const filtered =
      media === 'video'
        ? hydrated.filter((post) => post.mediaType === 'video')
        : media === 'posts'
          ? hydrated.filter((post) => post.mediaType !== 'video')
          : hydrated;
    const ranked = pinFreshOwnPosts(
      await this.feedRanking.rankPosts(filtered, params.viewerUserId, {
        seed: params.seed || 'feed',
        scope: params.scope === 'following' ? 'following' : 'all',
      }),
      params.viewerUserId,
    );
    const page = ranked.slice(offset, offset + limit);
    const nextCursor =
      ranked.length > offset + limit ? `r:${offset + limit}` : null;
    return { items: page, nextCursor };
  }

  /** One post in the same shape as a feed item. Null when it is gone. */
  async getFeedPost(
    postId: string,
    viewerUserId?: string | null,
  ): Promise<DiscoverFeedPost | null> {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('discover_feed_posts')
      .select(
        `
        id,
        author_user_id,
        image_url,
        thumbnail_url,
        audio_url,
        caption,
        created_at,
        moderation_status,
        users!author_user_id(display_name, username, avatar_url, headline)
      `,
      )
      .eq('id', postId)
      .maybeSingle();
    if (error) throw new Error(`Failed to load post: ${error.message}`);
    if (!data) return null;
    const row = data as { moderation_status?: string; author_user_id?: string };
    if (
      !feedPostIsPublic(
        row.moderation_status,
        String(row.author_user_id ?? ''),
        viewerUserId,
      )
    ) {
      return null;
    }
    const hydrated = await this.filterBlockedPosts(
      await this.hydrateFeedPosts([data], viewerUserId ?? null),
      viewerUserId ?? null,
    );
    return hydrated[0] ?? null;
  }

  /** People who liked a post, newest first. */
  async listFeedPostLikes(
    postId: string,
    limit = 100,
  ): Promise<{
    postId: string;
    totalLikes: number;
    likes: Array<{
      userId: string;
      displayName: string | null;
      avatarUrl: string | null;
      likedAt: string | null;
    }>;
  }> {
    const supabase = getSupabaseClient();
    const capped = Math.min(Math.max(limit, 1), 200);
    const { count, error: countError } = await supabase
      .from('discover_feed_post_likes')
      .select('*', { count: 'exact', head: true })
      .eq('post_id', postId);
    if (countError) {
      throw new Error(`Failed to count post likes: ${countError.message}`);
    }
    const { data: likeRows, error } = await supabase
      .from('discover_feed_post_likes')
      .select('user_id, created_at')
      .eq('post_id', postId)
      .order('created_at', { ascending: false })
      .limit(capped);
    if (error) throw new Error(`Failed to load post likes: ${error.message}`);
    const rows = (likeRows ?? []) as Array<{
      user_id: string;
      created_at: string | null;
    }>;
    const userIds = [...new Set(rows.map((row) => row.user_id).filter(Boolean))];
    const usersById = new Map<
      string,
      { displayName: string | null; avatarUrl: string | null }
    >();
    if (userIds.length > 0) {
      const { data: userRows, error: usersError } = await supabase
        .from('users')
        .select('id, display_name, avatar_url')
        .in('id', userIds);
      if (usersError) {
        throw new Error(`Failed to load like users: ${usersError.message}`);
      }
      for (const user of (userRows ?? []) as Array<{
        id: string;
        display_name: string | null;
        avatar_url: string | null;
      }>) {
        usersById.set(user.id, {
          displayName: user.display_name ?? null,
          avatarUrl: user.avatar_url ?? null,
        });
      }
    }
    return {
      postId,
      totalLikes: count ?? rows.length,
      likes: rows.map((row) => {
        const user = usersById.get(row.user_id);
        return {
          userId: row.user_id,
          displayName: user?.displayName ?? null,
          avatarUrl: user?.avatarUrl ?? null,
          likedAt: row.created_at,
        };
      }),
    };
  }

  /**
   * Engagement with time decay. Reported posts drop to the bottom of the page.
   */
  private async rankDiscoverFeed(
    items: DiscoverFeedPost[],
  ): Promise<DiscoverFeedPost[]> {
    if (items.length < 2) return items;
    const supabase = getSupabaseClient();
    const ids = items.map((item) => item.id);
    const { data: reports } = await supabase
      .from('discover_feed_post_reports')
      .select('post_id')
      .in('post_id', ids);
    const reported = new Set(
      (reports ?? []).map((row: { post_id: string }) => row.post_id),
    );
    const now = Date.now();
    return [...items].sort((a, b) => {
      const score = (post: DiscoverFeedPost) => {
        const ageHours = Math.max(
          0,
          (now - new Date(post.createdAt).getTime()) / 3_600_000,
        );
        const engagement = post.likeCount * 3 + post.commentCount * 2 + 1;
        const raw = engagement / Math.pow(ageHours + 2, 1.3);
        return reported.has(post.id) ? raw * 0.1 : raw;
      };
      return score(b) - score(a);
    });
  }

  /**
   * Report a discover feed post for moderation review.
   */
  async reportPost(
    viewerUserId: string,
    postId: string,
    reason: string,
  ): Promise<{ reported: true }> {
    const trimmed = reason.trim().slice(0, 2000);
    if (!trimmed) {
      throw new Error('Report reason is required');
    }
    const supabase = getSupabaseClient();
    const { data: post, error: postError } = await supabase
      .from('discover_feed_posts')
      .select('id, author_user_id')
      .eq('id', postId)
      .maybeSingle();
    if (postError || !post) {
      throw new Error('Post not found');
    }
    if (post.author_user_id === viewerUserId) {
      throw new Error('Cannot report your own post');
    }
    const { error } = await supabase.from('discover_feed_post_reports').upsert(
      {
        user_id: viewerUserId,
        post_id: postId,
        reason: trimmed,
      },
      { onConflict: 'user_id,post_id' },
    );
    if (error) {
      throw new Error(`Failed to submit report: ${error.message}`);
    }
    await supabase.from('content_reports').upsert(
      {
        reporter_user_id: viewerUserId,
        author_user_id: post.author_user_id,
        target_type: 'post',
        target_id: postId,
        reason: trimmed,
        status: 'open',
      },
      { onConflict: 'reporter_user_id,target_type,target_id' },
    );
    await this.hidePostIfReportedEnough(postId, String(post.author_user_id));
    return { reported: true };
  }

  /** Pull the post from public feeds once enough different people report it. */
  private async hidePostIfReportedEnough(
    postId: string,
    authorUserId: string,
  ): Promise<void> {
    const threshold = Number(process.env.FEED_REPORT_HIDE_THRESHOLD ?? 3);
    const supabase = getSupabaseClient();
    const { count, error } = await supabase
      .from('discover_feed_post_reports')
      .select('user_id', { count: 'exact', head: true })
      .eq('post_id', postId);
    if (error || !shouldAutoHide(count ?? 0, threshold)) return;
    const hiddenAt = new Date().toISOString();
    const { data: hidden, error: hideError } = await supabase
      .from('discover_feed_posts')
      .update({ moderation_status: 'hidden_review', hidden_at: hiddenAt })
      .eq('id', postId)
      .eq('moderation_status', 'visible')
      .select('id')
      .maybeSingle();
    if (hideError || !hidden) return;
    const { error: notifyError } = await supabase.from('notifications').insert({
      user_id: authorUserId,
      type: 'feed_post_under_review',
      title: 'Your post is under review',
      message:
        'People reported this post, so it is hidden from the feed until we review it.',
      metadata: { postId },
      read: false,
    });
    if (notifyError) {
      this.logger.warn(
        `Could not notify ${authorUserId} about post ${postId}: ${notifyError.message}`,
      );
    }
  }

  /**
   * List a single user's discover feed posts, newest first. Used for the
   * Instagram-style portfolio grid on Pro-Networx profiles.
   */
  async listPostsByAuthor(params: {
    authorUserId: string;
    limit?: number;
    cursor?: string;
    viewerUserId?: string | null;
  }): Promise<{ items: DiscoverFeedPost[]; nextCursor: string | null }> {
    const limit = Math.min(params.limit ?? 24, 60);
    const supabase = getSupabaseClient();

    let query = supabase
      .from('discover_feed_posts')
      .select(
        `
        id,
        author_user_id,
        image_url,
        thumbnail_url,
        audio_url,
        caption,
        created_at,
        users!author_user_id(display_name, username, avatar_url, headline)
      `,
      )
      .eq('author_user_id', params.authorUserId)
      .order('created_at', { ascending: false })
      .limit(limit + 1);
    query =
      params.viewerUserId && params.viewerUserId === params.authorUserId
        ? query.neq('moderation_status', 'removed')
        : query.eq('moderation_status', 'visible');

    if (params.cursor) {
      query = query.lt('created_at', params.cursor);
    }

    const { data: rows, error } = await query;
    if (error) throw new Error(`Failed to fetch user posts: ${error.message}`);

    const list = (rows || []) as any[];
    const hasMore = list.length > limit;
    const slice = hasMore ? list.slice(0, limit) : list;
    const nextCursor =
      hasMore && slice.length > 0 ? slice[slice.length - 1].created_at : null;
    const items = await this.filterBlockedPosts(
      await this.hydrateFeedPosts(slice, params.viewerUserId ?? null),
      params.viewerUserId ?? null,
    );
    return { items, nextCursor };
  }

  // ---------------------------------------------------------------------------
  // Engagement: likes + comments
  // ---------------------------------------------------------------------------
  async likePost(viewerUserId: string, postId: string): Promise<void> {
    const supabase = getSupabaseClient();

    const { data: existing } = await supabase
      .from('discover_feed_post_likes')
      .select('post_id')
      .eq('post_id', postId)
      .eq('user_id', viewerUserId)
      .maybeSingle();
    if (existing) return;

    if (
      await isActionFlood(supabase, {
        table: 'discover_feed_post_likes',
        userId: viewerUserId,
        limit: 20,
        reason: 'like_flood',
        detail: 'Liked feed posts faster than a person usually can',
      })
    ) {
      return;
    }

    const { data: post, error: postError } = await supabase
      .from('discover_feed_posts')
      .select('id, author_user_id, moderation_status')
      .eq('id', postId)
      .maybeSingle();
    if (
      postError ||
      !post ||
      !feedPostIsPublic(
        (post as { moderation_status?: string }).moderation_status,
        String(post.author_user_id ?? ''),
        viewerUserId,
      )
    ) {
      throw new Error(`Failed to like post: post not found`);
    }

    const { error } = await supabase.from('discover_feed_post_likes').insert({
      post_id: postId,
      user_id: viewerUserId,
    });
    if (error) {
      if ((error as { code?: string }).code === '23505') return;
      throw new Error(`Failed to like post: ${error.message}`);
    }

    const authorId = post.author_user_id as string;
    if (!authorId || authorId === viewerUserId) return;

    void this.feedRanking.noteStrongAction(viewerUserId, postId, 'like');
    void this.notifyFeedPostLiked(authorId, viewerUserId, postId).catch(
      (err) =>
        this.logger.warn(
          `Feed-like notify failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        ),
    );
  }

  private async notifyFeedPostLiked(
    authorUserId: string,
    likerUserId: string,
    postId: string,
  ): Promise<void> {
    const supabase = getSupabaseClient();
    const { data: author } = await supabase
      .from('users')
      .select('notify_feed_post_like, notifications_enabled')
      .eq('id', authorUserId)
      .maybeSingle();
    if (author?.notify_feed_post_like === false) return;

    const { data: liker } = await supabase
      .from('users')
      .select('display_name, username')
      .eq('id', likerUserId)
      .maybeSingle();
    const name =
      (liker?.display_name as string | null)?.trim() ||
      (liker?.username as string | null)?.trim() ||
      'Someone';
    const title = 'New like on your post';
    const body = `${name} liked your feed post`;
    await this.pushNotification.sendPushNotification({
      userId: authorUserId,
      title,
      body,
      data: {
        type: 'feed_post_liked',
        postId,
        likerId: likerUserId,
        action: 'open_post',
        route: `/social/post/${postId}?likes=1`,
      },
    });
  }

  async unlikePost(viewerUserId: string, postId: string): Promise<void> {
    const supabase = getSupabaseClient();
    const { error } = await supabase
      .from('discover_feed_post_likes')
      .delete()
      .eq('post_id', postId)
      .eq('user_id', viewerUserId);
    if (error) throw new Error(`Failed to unlike post: ${error.message}`);
  }

  async listComments(
    postId: string,
    limit = 50,
    before?: string,
  ): Promise<DiscoverFeedComment[]> {
    const supabase = getSupabaseClient();
    let query = supabase
      .from('discover_feed_post_comments')
      .select(
        `
          id,
          post_id,
          author_user_id,
          body,
          created_at,
          users!author_user_id(display_name, avatar_url)
        `,
      )
      .eq('post_id', postId)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(Math.min(limit, 100));
    if (before) query = query.lt('created_at', before);
    const { data, error } = await query;
    if (error) throw new Error(`Failed to load comments: ${error.message}`);
    return ((data ?? []) as any[]).map((row) => {
      const u = row.users;
      return {
        id: row.id,
        postId: row.post_id,
        authorUserId: row.author_user_id,
        authorDisplayName: u?.display_name ?? null,
        authorAvatarUrl: u?.avatar_url ?? null,
        body: row.body,
        createdAt: row.created_at,
      };
    });
  }

  async createComment(
    viewerUserId: string,
    postId: string,
    body: string,
  ): Promise<DiscoverFeedComment> {
    const supabase = getSupabaseClient();
    const trimmed = body.trim();
    if (!trimmed) {
      throw new Error('Comment body required');
    }
    if (
      await isActionFlood(supabase, {
        table: 'discover_feed_post_comments',
        userId: viewerUserId,
        userColumn: 'author_user_id',
        limit: 8,
        reason: 'comment_flood',
        detail: 'Posted feed comments faster than a person usually can',
      })
    ) {
      throw new Error('Please slow down before commenting again.');
    }
    const { data, error } = await supabase
      .from('discover_feed_post_comments')
      .insert({
        post_id: postId,
        author_user_id: viewerUserId,
        body: trimmed,
      })
      .select(
        `
          id,
          post_id,
          author_user_id,
          body,
          created_at,
          users!author_user_id(display_name, avatar_url)
        `,
      )
      .single();
    if (error) throw new Error(`Failed to create comment: ${error.message}`);
    void this.feedRanking.noteStrongAction(viewerUserId, postId, 'comment');
    const row = data as any;
    const u = row.users;
    return {
      id: row.id,
      postId: row.post_id,
      authorUserId: row.author_user_id,
      authorDisplayName: u?.display_name ?? null,
      authorAvatarUrl: u?.avatar_url ?? null,
      body: row.body,
      createdAt: row.created_at,
    };
  }

  async deleteComment(
    viewerUserId: string,
    commentId: string,
  ): Promise<void> {
    const supabase = getSupabaseClient();
    const { error } = await supabase
      .from('discover_feed_post_comments')
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', commentId)
      .eq('author_user_id', viewerUserId);
    if (error) throw new Error(`Failed to delete comment: ${error.message}`);
  }

  // ---------------------------------------------------------------------------
  // Search + explore
  // ---------------------------------------------------------------------------
  async searchTop(
    query: string,
    viewerUserId?: string | null,
  ): Promise<DiscoverFeedSearchResult> {
    const term = query.trim();
    if (!term) return { people: [], posts: [] };
    const supabase = getSupabaseClient();
    const ilike = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

    const [peopleRes, postsRes] = await Promise.all([
      supabase
        .from('users')
        .select('id, display_name, avatar_url, headline, role')
        .or(
          `display_name.ilike.${ilike},headline.ilike.${ilike},bio.ilike.${ilike}`,
        )
        .eq('is_banned', false)
        .eq('discoverable', true)
        .limit(10),
      supabase
        .from('discover_feed_posts')
        .select(
          `
            id,
            author_user_id,
            image_url,
            thumbnail_url,
            audio_url,
            caption,
            created_at,
            users!author_user_id(display_name, username, avatar_url, headline)
          `,
        )
        .ilike('caption', ilike)
        .eq('moderation_status', 'visible')
        .order('created_at', { ascending: false })
        .limit(20),
    ]);

    const people = ((peopleRes.data ?? []) as any[]).map((u) => ({
      userId: u.id,
      displayName: u.display_name ?? null,
      avatarUrl: u.avatar_url ?? null,
      headline: u.headline ?? null,
      role: u.role ?? null,
    }));
    const posts = await this.filterBlockedPosts(
      await this.hydrateFeedPosts(
        (postsRes.data ?? []) as any[],
        viewerUserId ?? null,
      ),
      viewerUserId ?? null,
    );

    return { people, posts };
  }

  /**
   * Default-state Search tab tile grid: a small, randomized batch of recent
   * top posts. Uses likeCount * recency as a soft "top" signal, then
   * deterministically shuffles by a daily seed so two users see different
   * orderings without hammering the DB.
   */
  async listExploreTiles(params: {
    viewerUserId?: string | null;
    limit?: number;
    seed?: string;
  }): Promise<{ items: DiscoverFeedPost[] }> {
    const limit = Math.min(params.limit ?? 60, 120);
    const supabase = getSupabaseClient();
    const sinceCutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
      .toISOString();
    const { data, error } = await supabase
      .from('discover_feed_posts')
      .select(
        `
          id,
          author_user_id,
          image_url,
          thumbnail_url,
          audio_url,
          caption,
          created_at,
          users!author_user_id(display_name, username, avatar_url, headline)
        `,
      )
      .eq('moderation_status', 'visible')
      .gte('created_at', sinceCutoff)
      .order('created_at', { ascending: false })
      .limit(Math.max(limit * 3, 60));
    if (error) throw new Error(`Failed to load explore: ${error.message}`);

    const seed =
      (params.seed ?? '').trim() || new Date().toISOString().slice(0, 10);
    const ranked = ((data ?? []) as any[]).slice().sort(
      (a, b) =>
        this.deterministicSeededRank(a.id, seed) -
        this.deterministicSeededRank(b.id, seed),
    );

    const items = await this.filterBlockedPosts(
      await this.hydrateFeedPosts(
        ranked.slice(0, limit),
        params.viewerUserId ?? null,
      ),
      params.viewerUserId ?? null,
    );
    return { items };
  }

  /**
   * Endless vertical scroll on the Search tab once a user taps a tile.
   * Anchors to the tapped post on first request, then returns more random top
   * posts across users. We simulate "infinite" by paging on a randomized
   * order keyed off the seed.
   */
  async streamExplore(params: {
    viewerUserId?: string | null;
    cursor?: string | null; // base64 JSON {seed, offset}
    limit?: number;
    anchorPostId?: string | null;
  }): Promise<{
    items: DiscoverFeedPost[];
    nextCursor: string | null;
  }> {
    const limit = Math.min(params.limit ?? 12, 30);
    let seed: string;
    let offset = 0;
    let lockedAuthorId: string | null = null;
    if (params.cursor) {
      try {
        const parsed = JSON.parse(
          Buffer.from(params.cursor, 'base64').toString('utf8'),
        ) as { seed?: string; offset?: number; authorId?: string };
        seed = (parsed.seed ?? '').toString();
        offset = Math.max(0, Number(parsed.offset ?? 0));
        const authorFromCursor = (parsed.authorId ?? '').toString().trim();
        lockedAuthorId = authorFromCursor || null;
      } catch {
        seed = new Date().toISOString();
      }
    } else {
      seed = `${Date.now()}-${Math.random()}`;
    }
    const supabase = getSupabaseClient();
    const sinceCutoff = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000)
      .toISOString();
    const { data, error } = await supabase
      .from('discover_feed_posts')
      .select(
        `
          id,
          author_user_id,
          image_url,
          thumbnail_url,
          audio_url,
          caption,
          created_at,
          users!author_user_id(display_name, username, avatar_url, headline)
        `,
      )
      .eq('moderation_status', 'visible')
      .gte('created_at', sinceCutoff)
      .order('created_at', { ascending: false })
      .limit(600);
    if (error) {
      throw new Error(`Failed to load explore stream: ${error.message}`);
    }

    let ranked = ((data ?? []) as any[]).slice().sort(
      (a, b) =>
        this.deterministicSeededRank(a.id, seed) -
        this.deterministicSeededRank(b.id, seed),
    );

    if (params.anchorPostId && offset === 0) {
      let idx = ranked.findIndex((r) => r.id === params.anchorPostId);
      // Portfolio taps can point at a post older than the explore window.
      // Without it, the stream starts on someone else's recent video.
      if (idx < 0) {
        const { data: anchor } = await supabase
          .from('discover_feed_posts')
          .select(
            `
          id,
          author_user_id,
          image_url,
          thumbnail_url,
          audio_url,
          caption,
          created_at,
          users!author_user_id(display_name, username, avatar_url, headline)
        `,
          )
          .eq('id', params.anchorPostId)
          .eq('moderation_status', 'visible')
          .maybeSingle();
        if (anchor) {
          const authorId = (anchor as { author_user_id?: string }).author_user_id;
          const { data: authorRows } = authorId
            ? await supabase
                .from('discover_feed_posts')
                .select(
                  `
          id,
          author_user_id,
          image_url,
          thumbnail_url,
          audio_url,
          caption,
          created_at,
          users!author_user_id(display_name, username, avatar_url, headline)
        `,
                )
                .eq('author_user_id', authorId)
                .eq('moderation_status', 'visible')
                .order('created_at', { ascending: false })
                .limit(60)
            : { data: null };
          const own = ((authorRows ?? []) as any[]).filter(
            (row) => row.id !== params.anchorPostId,
          );
          ranked = [anchor, ...own];
          lockedAuthorId = authorId ?? null;
          idx = 0;
        }
      } else if (idx > 0) {
        ranked = [
          ranked[idx],
          ...ranked.slice(0, idx),
          ...ranked.slice(idx + 1),
        ];
      }
    }

    if (lockedAuthorId && offset > 0) {
      const { data: authorRows } = await supabase
        .from('discover_feed_posts')
        .select(
          `
          id,
          author_user_id,
          image_url,
          thumbnail_url,
          audio_url,
          caption,
          created_at,
          users!author_user_id(display_name, username, avatar_url, headline)
        `,
        )
        .eq('author_user_id', lockedAuthorId)
        .eq('moderation_status', 'visible')
        .order('created_at', { ascending: false })
        .limit(60);
      ranked = (authorRows ?? []) as any[];
    }

    const slice = ranked.slice(offset, offset + limit);
    const items = await this.filterBlockedPosts(
      await this.hydrateFeedPosts(slice, params.viewerUserId ?? null),
      params.viewerUserId ?? null,
    );
    const nextOffset = offset + slice.length;
    const hasMore = nextOffset < ranked.length;
    const nextCursor = hasMore
      ? Buffer.from(
          JSON.stringify({
            seed,
            offset: nextOffset,
            ...(lockedAuthorId ? { authorId: lockedAuthorId } : {}),
          }),
          'utf8',
        ).toString('base64')
      : null;
    return { items, nextCursor };
  }

  /**
   * Delete a feed post. Authors can delete their own; admins can delete any.
   * Also removes the media object from the `feed` storage bucket.
   */
  async deleteFeedPost(params: {
    postId: string;
    requesterUserId: string;
    isAdmin: boolean;
  }): Promise<{ deleted: true }> {
    const supabase = getSupabaseClient();
    const { data: post, error: loadError } = await supabase
      .from('discover_feed_posts')
      .select('id, author_user_id, image_url, audio_url, thumbnail_url')
      .eq('id', params.postId)
      .maybeSingle();
    if (loadError) {
      throw new Error(`Failed to load feed post: ${loadError.message}`);
    }
    if (!post) {
      throw new Error('Post not found');
    }
    if (
      !params.isAdmin &&
      (post.author_user_id as string) !== params.requesterUserId
    ) {
      throw new Error('Forbidden');
    }

    for (const mediaUrl of [
      post.image_url as string | null,
      post.audio_url as string | null,
      post.thumbnail_url as string | null,
    ]) {
      if (!mediaUrl) continue;
      try {
        const storagePath = this.feedStoragePathFromPublicUrl(mediaUrl);
        if (storagePath) {
          await deleteStoredObject('feed', storagePath);
        }
      } catch {
        // Best-effort storage cleanup.
      }
    }

    const { error } = await supabase
      .from('discover_feed_posts')
      .delete()
      .eq('id', params.postId);
    if (error) {
      throw new Error(`Failed to delete feed post: ${error.message}`);
    }
    return { deleted: true };
  }

  /**
   * Songs the viewer has liked, with the windows a post can attach.
   * The full file is included only when Pro Radio (or beta) allows it.
   */
  async listSoundtrackOptions(userId: string): Promise<{
    canUseFullSong: boolean;
    betaFree: boolean;
    songs: Array<{
      songId: string;
      title: string;
      artistId: string | null;
      artistName: string;
      durationSeconds: number;
      discoverClipUrl: string | null;
      discoverStartSeconds: number;
      discoverEndSeconds: number;
      sampleUrl: string | null;
      sampleStartSeconds: number;
      sampleEndSeconds: number;
      audioUrl: string | null;
    }>;
  }> {
    const access = await this.proRadio.getAccess(userId);
    const supabase = getSupabaseClient();
    const [discoverLikes, favorites] = await Promise.all([
      supabase
        .from('discover_song_likes')
        .select('song_id')
        .eq('user_id', userId)
        .limit(200),
      supabase
        .from('song_favorites')
        .select('song_id')
        .eq('user_id', userId)
        .limit(200),
    ]);
    const ids = [
      ...new Set(
        [
          ...((discoverLikes.data ?? []) as Array<{ song_id: string }>),
          ...((favorites.data ?? []) as Array<{ song_id: string }>),
        ].map((row) => row.song_id),
      ),
    ];
    if (!ids.length) {
      return {
        canUseFullSong: access.hasAccess,
        betaFree: access.betaFree,
        songs: [],
      };
    }
    const { data, error } = await supabase
      .from('songs')
      .select(
        `
        id, title, artist_id, artist_name, duration_seconds,
        discover_clip_url, discover_clip_start_seconds, discover_clip_end_seconds,
        sample_url, sample_start_seconds, sample_end_seconds, audio_url
      `,
      )
      .in('id', ids);
    if (error) throw new Error(`Failed to load liked songs: ${error.message}`);
    const songs = await Promise.all(
      ((data ?? []) as any[]).map(async (song) => {
        const discoverStart = Number(song.discover_clip_start_seconds ?? 0) || 0;
        const discoverEndRaw = Number(song.discover_clip_end_seconds ?? 0) || 0;
        const sampleStart = Number(song.sample_start_seconds ?? 0) || 0;
        const sampleEndRaw = Number(song.sample_end_seconds ?? 0) || 0;
        const [discoverClipUrl, sampleUrl, audioUrl] = await Promise.all([
          signSongAudioUrl((song.discover_clip_url as string | null) ?? null),
          signSongAudioUrl((song.sample_url as string | null) ?? null),
          access.hasAccess
            ? signSongAudioUrl((song.audio_url as string | null) ?? null)
            : Promise.resolve(null),
        ]);
        return {
          songId: song.id as string,
          title: (song.title as string) || 'Untitled',
          artistId: (song.artist_id as string | null) ?? null,
          artistName: (song.artist_name as string) || 'Artist',
          durationSeconds: Number(song.duration_seconds ?? 0) || 0,
          discoverClipUrl,
          discoverStartSeconds: discoverStart,
          discoverEndSeconds:
            discoverEndRaw > discoverStart ? discoverEndRaw : discoverStart + 15,
          sampleUrl,
          sampleStartSeconds: sampleStart,
          sampleEndSeconds:
            sampleEndRaw > sampleStart ? sampleEndRaw : sampleStart + 30,
          audioUrl,
        };
      }),
    );
    songs.sort((a, b) => a.title.localeCompare(b.title));
    return {
      canUseFullSong: access.hasAccess,
      betaFree: access.betaFree,
      songs,
    };
  }

  /**
   * Turn a liked song into the short clip a post is allowed to play.
   * Custom regions of the full file require Pro Radio.
   */
  async resolveSoundtrack(
    userId: string,
    input: {
      songId: string;
      source: 'discover' | 'sample' | 'full';
      startSeconds?: number;
      endSeconds?: number;
    },
  ): Promise<SoundtrackAttachment> {
    const supabase = getSupabaseClient();
    const [discoverLike, favorite] = await Promise.all([
      supabase
        .from('discover_song_likes')
        .select('song_id')
        .eq('user_id', userId)
        .eq('song_id', input.songId)
        .maybeSingle(),
      supabase
        .from('song_favorites')
        .select('song_id')
        .eq('user_id', userId)
        .eq('song_id', input.songId)
        .maybeSingle(),
    ]);
    if (!discoverLike.data && !favorite.data) {
      throw new Error('You can only use songs you have liked.');
    }
    const { data: song, error } = await supabase
      .from('songs')
      .select(
        `
        id, title, artist_id, artist_name, duration_seconds, audio_url,
        discover_clip_url, discover_clip_start_seconds, discover_clip_end_seconds,
        sample_url, sample_start_seconds, sample_end_seconds
      `,
      )
      .eq('id', input.songId)
      .maybeSingle();
    if (error || !song) throw new Error('That song is not available.');
    const row = song as any;
    const title = (row.title as string) || 'Untitled';
    const artistName = (row.artist_name as string) || 'Artist';
    const artistId = (row.artist_id as string | null) ?? null;

    if (input.source === 'full') {
      const access = await this.proRadio.getAccess(userId);
      if (!access.hasAccess) {
        throw new Error(
          'Choosing any part of the full song is a Pro Radio feature.',
        );
      }
      const window = clampFullSongWindow(
        Number(input.startSeconds ?? 0),
        Number(input.endSeconds ?? 0),
        Number(row.duration_seconds ?? 0) || 0,
      );
      const audioUrl = (row.audio_url as string | null) ?? '';
      if (!audioUrl) throw new Error('That song does not have a full audio file.');
      return {
        songId: row.id,
        artistId,
        title,
        artistName,
        audioUrl,
        playStartSeconds: window.start,
        playEndSeconds: window.end,
      };
    }

    if (input.source === 'sample') {
      const audioUrl = (row.sample_url as string | null) ?? '';
      if (!audioUrl) throw new Error('That song does not have a sample yet.');
      const start = Number(row.sample_start_seconds ?? 0) || 0;
      const end = Number(row.sample_end_seconds ?? 0) || start + 30;
      const length = Math.max(1, Math.min(60, end - start));
      return {
        songId: row.id,
        artistId,
        title,
        artistName,
        audioUrl,
        playStartSeconds: 0,
        playEndSeconds: length,
      };
    }

    const audioUrl = (row.discover_clip_url as string | null) ?? '';
    if (!audioUrl) throw new Error('That song does not have a Discover clip yet.');
    const start = Number(row.discover_clip_start_seconds ?? 0) || 0;
    const end = Number(row.discover_clip_end_seconds ?? 0) || start + 15;
    const length = Math.max(1, Math.min(15, end - start));
    return {
      songId: row.id,
      artistId,
      title,
      artistName,
      audioUrl,
      playStartSeconds: 0,
      playEndSeconds: length,
    };
  }

  async searchTaggableUsers(
    query: string,
    limit = 15,
  ): Promise<
    Array<{
      userId: string;
      displayName: string | null;
      username: string | null;
      avatarUrl: string | null;
    }>
  > {
    const safe = query.replace(/[%_,]/g, '').trim().slice(0, 40);
    if (safe.length < 1) return [];
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('users')
      .select('id, display_name, username, avatar_url')
      .or(`username.ilike.%${safe}%,display_name.ilike.%${safe}%`)
      .limit(Math.min(limit, 20));
    if (error) return [];
    return ((data ?? []) as any[]).map((row) => ({
      userId: row.id as string,
      displayName: (row.display_name as string | null) ?? null,
      username: (row.username as string | null) ?? null,
      avatarUrl: (row.avatar_url as string | null) ?? null,
    }));
  }

  async listTaggedPosts(params: {
    userId: string;
    viewerUserId?: string | null;
    limit?: number;
  }): Promise<{ items: DiscoverFeedPost[]; nextCursor: string | null }> {
    const supabase = getSupabaseClient();
    const limit = Math.min(params.limit ?? 24, 50);
    const { data: tags, error } = await supabase
      .from('discover_feed_post_tags')
      .select('post_id, created_at')
      .eq('tagged_user_id', params.userId)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error || !tags?.length) return { items: [], nextCursor: null };
    const ids = (tags as Array<{ post_id: string }>).map((row) => row.post_id);
    const { data: rows, error: postError } = await supabase
      .from('discover_feed_posts')
      .select(
        `
        id,
        author_user_id,
        image_url,
        thumbnail_url,
        audio_url,
        caption,
        created_at,
        users!author_user_id(display_name, username, avatar_url, headline)
      `,
      )
      .in('id', ids)
      .eq('moderation_status', 'visible');
    if (postError || !rows?.length) return { items: [], nextCursor: null };
    const order = new Map(ids.map((id, index) => [id, index]));
    const sorted = [...rows].sort(
      (a: any, b: any) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0),
    );
    const items = await this.hydrateFeedPosts(
      sorted,
      params.viewerUserId ?? null,
    );
    return { items, nextCursor: null };
  }

  /**
   * Create a discover feed post (catalyst only). Caller must ensure user is service_provider.
   */
  async createFeedPost(params: {
    authorUserId: string;
    imageUrl: string;
    audioUrl?: string | null;
    thumbnailUrl?: string | null;
    mediaType: 'image' | 'video' | 'audio';
    caption?: string | null;
    soundtrack?: SoundtrackAttachment | null;
    videoMuted?: boolean;
    taggedUserIds?: string[];
  }): Promise<DiscoverFeedPost> {
    const supabase = getSupabaseClient();
    const soundtrack = params.soundtrack ?? null;
    const videoMuted =
      params.mediaType === 'video' &&
      (params.videoMuted === true || soundtrack != null);
    const insert: Record<string, unknown> = {
      author_user_id: params.authorUserId,
      image_url: params.imageUrl,
      audio_url: params.audioUrl ?? null,
      thumbnail_url: params.thumbnailUrl ?? null,
      caption: params.caption ?? null,
    };
    if (soundtrack) {
      insert.soundtrack_song_id = soundtrack.songId;
      insert.soundtrack_artist_id = soundtrack.artistId;
      insert.soundtrack_title = soundtrack.title;
      insert.soundtrack_artist_name = soundtrack.artistName;
      insert.soundtrack_audio_url = soundtrack.audioUrl;
      insert.soundtrack_play_start_seconds = soundtrack.playStartSeconds;
      insert.soundtrack_play_end_seconds = soundtrack.playEndSeconds;
    }
    if (videoMuted || soundtrack) {
      insert.video_muted = videoMuted;
    }
    const { data: row, error } = await supabase
      .from('discover_feed_posts')
      .insert(insert)
      .select(
        `
        id,
        author_user_id,
        image_url,
        thumbnail_url,
        audio_url,
        caption,
        created_at,
        users!author_user_id(display_name, username, avatar_url, headline)
      `,
      )
      .single();

    if (error) throw new Error(`Failed to create feed post: ${error.message}`);
    const r = row as any;
    const u = r.users;
    const tags = await this.insertPostTags(r.id, params.taggedUserIds ?? []);
    return {
      id: r.id,
      authorUserId: r.author_user_id,
      authorDisplayName: u?.display_name ?? null,
      authorUsername: u?.username ?? null,
      authorAvatarUrl: u?.avatar_url ?? null,
      authorHeadline: u?.headline ?? null,
      imageUrl: r.image_url,
      audioUrl: r.audio_url ?? null,
      thumbnailUrl: r.thumbnail_url ?? params.thumbnailUrl ?? null,
      mediaType: params.mediaType,
      caption: r.caption ?? null,
      createdAt: r.created_at,
      likeCount: 0,
      commentCount: 0,
      likedByMe: false,
      bookmarkedByMe: false,
      soundtrackSongId: soundtrack?.songId ?? null,
      soundtrackArtistId: soundtrack?.artistId ?? null,
      soundtrackTitle: soundtrack?.title ?? null,
      soundtrackArtistName: soundtrack?.artistName ?? null,
      soundtrackAudioUrl: soundtrack?.audioUrl ?? null,
      soundtrackPlayStartSeconds: soundtrack?.playStartSeconds ?? null,
      soundtrackPlayEndSeconds: soundtrack?.playEndSeconds ?? null,
      videoMuted,
      tags,
    };
  }

  private async insertPostTags(
    postId: string,
    userIds: string[],
  ): Promise<FeedPostTag[]> {
    const unique = [...new Set(userIds)].slice(0, 20);
    if (!unique.length) return [];
    const supabase = getSupabaseClient();
    const { data: people } = await supabase
      .from('users')
      .select('id, display_name, username')
      .in('id', unique);
    const rows = ((people ?? []) as any[]).map((person) => ({
      post_id: postId,
      tagged_user_id: person.id as string,
    }));
    if (!rows.length) return [];
    const { error } = await supabase.from('discover_feed_post_tags').insert(rows);
    if (error) {
      this.logger.warn(`Feed tags were not saved: ${error.message}`);
      return [];
    }
    return ((people ?? []) as any[]).map((person) => ({
      userId: person.id as string,
      displayName: (person.display_name as string | null) ?? null,
      username: (person.username as string | null) ?? null,
    }));
  }

  /** Soundtrack credit and tags. Missing columns (pre-migration) leave posts unchanged. */
  private async attachPostExtras(
    posts: DiscoverFeedPost[],
  ): Promise<DiscoverFeedPost[]> {
    if (!posts.length) return posts;
    const supabase = getSupabaseClient();
    const ids = posts.map((post) => post.id);
    const [meta, tags] = await Promise.all([
      supabase
        .from('discover_feed_posts')
        .select(
          `
          id, soundtrack_song_id, soundtrack_artist_id, soundtrack_title,
          soundtrack_artist_name, soundtrack_audio_url,
          soundtrack_play_start_seconds, soundtrack_play_end_seconds, video_muted
        `,
        )
        .in('id', ids),
      supabase
        .from('discover_feed_post_tags')
        .select(
          'post_id, tagged_user_id, users!tagged_user_id(display_name, username)',
        )
        .in('post_id', ids),
    ]);
    if (meta.error) return posts;
    const byId = new Map<string, any>(
      ((meta.data ?? []) as any[]).map((row) => [row.id as string, row]),
    );
    const tagsByPost = new Map<string, FeedPostTag[]>();
    if (!tags.error) {
      for (const row of (tags.data ?? []) as any[]) {
        const list = tagsByPost.get(row.post_id) ?? [];
        const person = row.users;
        list.push({
          userId: row.tagged_user_id as string,
          displayName: person?.display_name ?? null,
          username: person?.username ?? null,
        });
        tagsByPost.set(row.post_id, list);
      }
    }
    return posts.map((post) => {
      const row = byId.get(post.id);
      if (!row) return post;
      return {
        ...post,
        soundtrackSongId: row.soundtrack_song_id ?? null,
        soundtrackArtistId: row.soundtrack_artist_id ?? null,
        soundtrackTitle: row.soundtrack_title ?? null,
        soundtrackArtistName: row.soundtrack_artist_name ?? null,
        soundtrackAudioUrl: row.soundtrack_audio_url ?? null,
        soundtrackPlayStartSeconds:
          row.soundtrack_play_start_seconds != null
            ? Number(row.soundtrack_play_start_seconds)
            : null,
        soundtrackPlayEndSeconds:
          row.soundtrack_play_end_seconds != null
            ? Number(row.soundtrack_play_end_seconds)
            : null,
        videoMuted: row.video_muted === true,
        tags: tagsByPost.get(post.id) ?? [],
      };
    });
  }

  // ---------------------------------------------------------------------------
  // Bookmarks (saved posts) + liked posts
  // ---------------------------------------------------------------------------
  async bookmarkPost(viewerUserId: string, postId: string): Promise<void> {
    const supabase = getSupabaseClient();
    const { error } = await supabase
      .from('discover_feed_post_bookmarks')
      .upsert(
        { post_id: postId, user_id: viewerUserId },
        { onConflict: 'post_id,user_id', ignoreDuplicates: true },
      );
    if (error) throw new Error(`Failed to bookmark post: ${error.message}`);
    void this.feedRanking.noteStrongAction(viewerUserId, postId, 'bookmark');
  }

  async recordFeedEvents(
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
  ) {
    return this.feedRanking.recordEvents(userId, events);
  }

  async unbookmarkPost(viewerUserId: string, postId: string): Promise<void> {
    const supabase = getSupabaseClient();
    const { error } = await supabase
      .from('discover_feed_post_bookmarks')
      .delete()
      .eq('post_id', postId)
      .eq('user_id', viewerUserId);
    if (error) throw new Error(`Failed to remove bookmark: ${error.message}`);
  }

  /**
   * Posts the viewer has bookmarked, newest-saved first. Joins the bookmark
   * rows back to discover_feed_posts then reuses the standard hydration.
   */
  async listBookmarkedPosts(params: {
    viewerUserId: string;
    limit?: number;
    cursor?: string; // bookmark created_at, exclusive
  }): Promise<{ items: DiscoverFeedPost[]; nextCursor: string | null }> {
    const limit = Math.min(params.limit ?? 24, 60);
    const supabase = getSupabaseClient();

    let query = supabase
      .from('discover_feed_post_bookmarks')
      .select(
        `
        created_at,
        discover_feed_posts!post_id(
          id,
          author_user_id,
          image_url,
          thumbnail_url,
          audio_url,
          caption,
          created_at,
          moderation_status,
          users!author_user_id(display_name, username, avatar_url, headline)
        )
      `,
      )
      .eq('user_id', params.viewerUserId)
      .order('created_at', { ascending: false })
      .limit(limit + 1);
    if (params.cursor) query = query.lt('created_at', params.cursor);

    const { data: rows, error } = await query;
    if (error) throw new Error(`Failed to load saved posts: ${error.message}`);

    const list = (rows || []) as any[];
    const hasMore = list.length > limit;
    const slice = hasMore ? list.slice(0, limit) : list;
    const nextCursor =
      hasMore && slice.length > 0 ? slice[slice.length - 1].created_at : null;

    const postRows = slice
      .map((r) => r.discover_feed_posts)
      .filter(
        (post) =>
          post &&
          feedPostIsPublic(
            post.moderation_status,
            String(post.author_user_id ?? ''),
            params.viewerUserId,
          ),
      ) as any[];
    const items = await this.filterBlockedPosts(
      await this.hydrateFeedPosts(postRows, params.viewerUserId),
      params.viewerUserId,
    );
    return { items, nextCursor };
  }

  /**
   * Posts the viewer has liked, newest-liked first.
   */
  async listLikedPosts(params: {
    viewerUserId: string;
    limit?: number;
    cursor?: string; // like created_at, exclusive
  }): Promise<{ items: DiscoverFeedPost[]; nextCursor: string | null }> {
    const limit = Math.min(params.limit ?? 24, 60);
    const supabase = getSupabaseClient();

    let query = supabase
      .from('discover_feed_post_likes')
      .select(
        `
        created_at,
        discover_feed_posts!post_id(
          id,
          author_user_id,
          image_url,
          thumbnail_url,
          audio_url,
          caption,
          created_at,
          moderation_status,
          users!author_user_id(display_name, username, avatar_url, headline)
        )
      `,
      )
      .eq('user_id', params.viewerUserId)
      .order('created_at', { ascending: false })
      .limit(limit + 1);
    if (params.cursor) query = query.lt('created_at', params.cursor);

    const { data: rows, error } = await query;
    if (error) throw new Error(`Failed to load liked posts: ${error.message}`);

    const list = (rows || []) as any[];
    const hasMore = list.length > limit;
    const slice = hasMore ? list.slice(0, limit) : list;
    const nextCursor =
      hasMore && slice.length > 0 ? slice[slice.length - 1].created_at : null;

    const postRows = slice
      .map((r) => r.discover_feed_posts)
      .filter(
        (post) =>
          post &&
          feedPostIsPublic(
            post.moderation_status,
            String(post.author_user_id ?? ''),
            params.viewerUserId,
          ),
      ) as any[];
    const items = await this.filterBlockedPosts(
      await this.hydrateFeedPosts(postRows, params.viewerUserId),
      params.viewerUserId,
    );
    return { items, nextCursor };
  }

  /**
   * Lightweight single-post fetch used when sharing a post into a DM so the
   * message can carry a snapshot (image, caption, author).
   */
  async getPostSnapshot(postId: string): Promise<{
    id: string;
    authorUserId: string;
    authorDisplayName: string | null;
    authorUsername: string | null;
    authorAvatarUrl: string | null;
    imageUrl: string;
    mediaType: 'image' | 'video' | 'audio';
    caption: string | null;
  } | null> {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('discover_feed_posts')
      .select(
        `
        id,
        author_user_id,
        image_url,
        thumbnail_url,
        audio_url,
        caption,
        users!author_user_id(display_name, username, avatar_url)
      `,
      )
      .eq('id', postId)
      .eq('moderation_status', 'visible')
      .maybeSingle();
    if (error || !data) return null;
    const r = data as any;
    const u = r.users;
    const imageUrl = r.image_url as string;
    return {
      id: r.id,
      authorUserId: r.author_user_id,
      authorDisplayName: u?.display_name ?? null,
      authorUsername: u?.username ?? null,
      authorAvatarUrl: u?.avatar_url ?? null,
      imageUrl,
      mediaType: this.inferFeedMediaType(
        String(imageUrl ?? ''),
        r.audio_url ?? null,
      ),
      caption: r.caption ?? null,
    };
  }
}
