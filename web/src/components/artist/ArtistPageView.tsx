'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/contexts/AuthContext';
import { songsApi, songSalesApi, usersApi } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { DiscographyPlayer, type DiscographyTrack } from '@/components/player/DiscographyPlayer';
import { toast } from 'sonner';
import { usePlayback } from '@/components/playback';
import {
  canPlayFullSong,
  toFullPlaybackQueue,
  toSamplePlaybackTrack,
} from '@/lib/discography-playback';
import { SongLikesDialog } from '@/components/songs/SongLikesDialog';
import { FanEmailCard } from '@/components/artist/FanEmailCard';
import { ShareArtistButton } from '@/components/artist/ShareArtistButton';
import { OpenInAppBanner } from '@/components/marketing/OpenInAppBanner';
import { SONG_SORT_OPTIONS, sortSongRows, type SongSortKey } from '@/lib/song-sort';
import { requireAccount } from '@/lib/require-account';

type ArtistSong = {
  id: string;
  title: string;
  artistId: string;
  artistName: string;
  audioUrl: string | null;
  sampleUrl?: string | null;
  previewUrl?: string | null;
  priceCents?: number | null;
  forSale?: boolean;
  owned?: boolean;
  locked?: boolean;
  streamEntitled?: boolean;
  proRadioEligible?: boolean;
  artworkUrl: string | null;
  durationSeconds: number;
  playCount: number;
  profilePlayCount: number;
  listenCount?: number;
  likeCount: number;
  popularityScore: number;
  createdAt: string;
  albumId?: string | null;
  trackNumber?: number | null;
  productKind?: 'song' | 'beat';
  featuredArtists?: Array<{
    id: string;
    displayName: string | null;
    avatarUrl: string | null;
  }>;
};

type ArtistAlbumGroup = {
  id: string;
  title: string;
  releaseType: string;
  artworkUrl: string | null;
  releaseDate: string | null;
  trackCount: number;
  tracks: ArtistSong[];
};

type ArtistProfileResponse = {
  artist: {
    id: string;
    displayName: string | null;
    avatarUrl: string | null;
    bio: string | null;
    headline: string | null;
    role: string;
    socials: {
      instagramUrl: string | null;
      twitterUrl: string | null;
      youtubeUrl: string | null;
      tiktokUrl: string | null;
      websiteUrl: string | null;
      soundcloudUrl: string | null;
      spotifyUrl: string | null;
      appleMusicUrl: string | null;
      facebookUrl: string | null;
      snapchatUrl: string | null;
    };
  };
  stats: {
    totalSongs: number;
    followerCount: number;
    monthlyListenerCount: number;
    totalPlayCount: number;
    totalListenCount?: number;
    earsReached?: number;
  };
  popularSongs: ArtistSong[];
  librarySongs: ArtistSong[];
  albums?: ArtistAlbumGroup[];
};

type LegacyUserResponse = {
  id: string;
  displayName?: string | null;
  avatarUrl?: string | null;
  bio?: string | null;
  headline?: string | null;
  role?: string;
  instagramUrl?: string | null;
  twitterUrl?: string | null;
  youtubeUrl?: string | null;
  tiktokUrl?: string | null;
  websiteUrl?: string | null;
  soundcloudUrl?: string | null;
  spotifyUrl?: string | null;
  appleMusicUrl?: string | null;
  facebookUrl?: string | null;
  snapchatUrl?: string | null;
};

function pickSongSort(song: ArtistSong) {
  return {
    title: song.title ?? '',
    createdAt: song.createdAt,
    likeCount: song.likeCount ?? 0,
    heardCount: song.listenCount ?? song.profilePlayCount ?? song.playCount ?? 0,
  };
}

function formatNumber(n: number) {
  return new Intl.NumberFormat().format(n || 0);
}

function formatDuration(seconds: number) {
  const mins = Math.floor((seconds || 0) / 60);
  const secs = (seconds || 0) % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function toDiscographyTrack(
  song: ArtistSong,
  likedMap: Record<string, boolean>,
  ownedIds: Set<string>,
): DiscographyTrack {
  const owned = !!song.owned || ownedIds.has(song.id);
  return {
    id: song.id,
    title: song.title,
    artistName: song.artistName,
    artistId: song.artistId,
    audioUrl: song.audioUrl,
    sampleUrl: song.sampleUrl ?? song.previewUrl ?? null,
    priceCents: song.priceCents ?? 99,
    forSale: song.forSale !== false,
    owned,
    streamEntitled: song.streamEntitled === true || owned,
    proRadioEligible: song.proRadioEligible === true,
    artworkUrl: song.artworkUrl,
    durationSeconds: song.durationSeconds,
    likeCount: song.likeCount,
    individualListenCount: song.listenCount ?? song.profilePlayCount,
    liked: likedMap[song.id] ?? false,
  };
}

export function ArtistPageView({
  artistId,
  mode,
  variant = 'page',
}: {
  artistId: string;
  mode: 'dashboard' | 'public';
  /** `catalog` is the radio discography embedded on a Pro-Networx profile. */
  variant?: 'page' | 'catalog';
}) {
  const { profile } = useAuth();
  const { actions } = usePlayback();
  const [data, setData] = useState<ArtistProfileResponse | null>(null);
  const [likedBySongId, setLikedBySongId] = useState<Record<string, boolean>>({});
  const [following, setFollowing] = useState(false);
  const [favorited, setFavorited] = useState(false);
  const [followLoading, setFollowLoading] = useState(false);
  const [favoriteLoading, setFavoriteLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [likesDialogOpen, setLikesDialogOpen] = useState(false);
  const [likesDialogSongId, setLikesDialogSongId] = useState<string | null>(null);
  const [likesDialogSongTitle, setLikesDialogSongTitle] = useState('');
  const [ownedIds, setOwnedIds] = useState<Set<string>>(new Set());
  const [buyingId, setBuyingId] = useState<string | null>(null);
  const sampleUpsellShownRef = useRef<Set<string>>(new Set());
  const [songSort, setSongSort] = useState<SongSortKey>('newest');

  const refreshFollowState = async (targetUserId: string) => {
    const canRelate = !!profile?.id && profile.id !== targetUserId;
    const [followRes, favoriteRes, countRes] = await Promise.all([
      canRelate
        ? usersApi.isFollowing(targetUserId)
        : Promise.resolve({ data: { following: false } }),
      canRelate
        ? usersApi.isFavorited(targetUserId)
        : Promise.resolve({ data: { favorited: false } }),
      usersApi.getFollowCounts(targetUserId),
    ]);

    setFollowing(!!followRes.data?.following);
    setFavorited(!!favoriteRes.data?.favorited);
    setData((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        stats: {
          ...prev.stats,
          followerCount: Number(countRes.data?.followers ?? 0),
        },
      };
    });
  };

  useEffect(() => {
    let ignore = false;
    const run = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await usersApi.getArtistProfile(artistId);
        if (ignore) return;
        setData(res.data as ArtistProfileResponse);
      } catch (aggregateError) {
        // Compatibility fallback: if aggregate endpoint fails in a not-yet-migrated env,
        // hydrate from legacy endpoints instead of hard-failing the page.
        try {
          const userRes = await usersApi.getById(artistId);
          if (ignore) return;
          const user = userRes.data as LegacyUserResponse;
          let songRows: Array<{
            id: string;
            title: string;
            artist_id: string;
            artist_name: string;
            audio_url: string | null;
            artwork_url: string | null;
            duration_seconds?: number;
            play_count?: number;
            profile_play_count?: number;
            like_count?: number;
            created_at: string;
          }> = [];
          try {
            const songsRes = await songsApi.getAll({
              artistId,
              status: 'approved',
              limit: 300,
            });
            songRows = (Array.isArray(songsRes.data) ? songsRes.data : []) as typeof songRows;
          } catch (songsError) {
            // Keep page usable even when legacy songs endpoint errors.
            console.warn('Artist page fallback songs fetch failed:', songsError);
          }

          const mappedSongs: ArtistSong[] = songRows.map((song) => {
            const playCount = song.play_count || 0;
            const profilePlayCount = song.profile_play_count || 0;
            const likeCount = song.like_count || 0;
            return {
              id: song.id,
              title: song.title,
              artistId: song.artist_id,
              artistName: song.artist_name,
              audioUrl: song.audio_url,
              artworkUrl: song.artwork_url,
              durationSeconds: song.duration_seconds || 0,
              playCount,
              profilePlayCount,
              listenCount: profilePlayCount,
              likeCount,
              popularityScore: profilePlayCount + likeCount * 3,
              createdAt: song.created_at,
              featuredArtists: [],
            };
          });
          const totalListenCount = mappedSongs.reduce(
            (sum, song) => sum + (song.listenCount ?? 0),
            0,
          );
          let followerCount = 0;
          try {
            const followCountsRes = await usersApi.getFollowCounts(artistId);
            followerCount = Number(followCountsRes.data?.followers ?? 0);
          } catch {
            followerCount = 0;
          }

          setData({
            artist: {
              id: user.id,
              displayName: user.displayName ?? null,
              avatarUrl: user.avatarUrl ?? null,
              bio: user.bio ?? null,
              headline: user.headline ?? null,
              role: user.role ?? 'artist',
              socials: {
                instagramUrl: user.instagramUrl ?? null,
                twitterUrl: user.twitterUrl ?? null,
                youtubeUrl: user.youtubeUrl ?? null,
                tiktokUrl: user.tiktokUrl ?? null,
                websiteUrl: user.websiteUrl ?? null,
                soundcloudUrl: user.soundcloudUrl ?? null,
                spotifyUrl: user.spotifyUrl ?? null,
                appleMusicUrl: user.appleMusicUrl ?? null,
                facebookUrl: user.facebookUrl ?? null,
                snapchatUrl: user.snapchatUrl ?? null,
              },
            },
            stats: {
              totalSongs: mappedSongs.length,
              followerCount,
              monthlyListenerCount: 0,
              totalPlayCount: totalListenCount,
              totalListenCount,
            },
            popularSongs: [...mappedSongs]
              .sort((a, b) => b.popularityScore - a.popularityScore)
              .slice(0, 10),
            librarySongs: mappedSongs,
          });
        } catch (fallbackError) {
          console.error('Artist page aggregate/fallback both failed:', {
            artistId,
            aggregateError,
            fallbackError,
          });
          if (!ignore) setError('Unable to load artist page.');
        }
      } finally {
        if (!ignore) setLoading(false);
      }
    };
    void run();
    return () => {
      ignore = true;
    };
  }, [artistId]);

  useEffect(() => {
    if (!data?.librarySongs?.length || !profile?.id) return;
    let cancelled = false;
    (async () => {
      const entries: Array<[string, boolean]> = [];
      for (const song of data.librarySongs) {
        try {
          const res = await songsApi.getLikeStatus(song.id);
          entries.push([song.id, !!res.data?.liked]);
        } catch {
          entries.push([song.id, false]);
        }
      }
      if (!cancelled) setLikedBySongId(Object.fromEntries(entries));
    })();
    return () => {
      cancelled = true;
    };
  }, [data?.librarySongs, profile?.id]);

  useEffect(() => {
    const targetUserId = data?.artist?.id;
    if (!targetUserId) return;
    let ignore = false;

    (async () => {
      try {
        await refreshFollowState(targetUserId);
      } catch {
        if (!ignore) {
          setFollowing(false);
          setFavorited(false);
        }
      }
    })();

    return () => {
      ignore = true;
    };
    // refreshFollowState closes over profile; reload when viewer or artist changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.id, data?.artist?.id]);

  // Load the viewer's purchased song ids so owned tracks unlock full playback.
  useEffect(() => {
    let ignore = false;
    if (!profile?.id) {
      setOwnedIds(new Set());
      return;
    }
    (async () => {
      try {
        const res = await songsApi.getPurchases();
        if (ignore) return;
        const ids = new Set<string>(
          (Array.isArray(res.data) ? res.data : []).map((p) => p.id),
        );
        setOwnedIds(ids);
      } catch {
        if (!ignore) setOwnedIds(new Set());
      }
    })();
    return () => {
      ignore = true;
    };
  }, [profile?.id]);

  const tracks = useMemo(
    () =>
      (Array.isArray(data?.librarySongs) ? data.librarySongs : []).map((song) =>
        toDiscographyTrack(song, likedBySongId, ownedIds),
      ),
    [data?.librarySongs, likedBySongId, ownedIds],
  );

  const albumGroups = useMemo(() => {
    return (data?.albums ?? []).map((album) => ({
      ...album,
      tracks: sortSongRows(
        Array.isArray(album.tracks) ? album.tracks : [],
        songSort,
        pickSongSort,
      ),
    }));
  }, [data?.albums, songSort]);

  const singles = useMemo(() => {
    const inAlbum = new Set(
      (data?.albums ?? []).flatMap((album) =>
        (Array.isArray(album.tracks) ? album.tracks : []).map((track) => track.id),
      ),
    );
    const rows = (Array.isArray(data?.librarySongs) ? data.librarySongs : []).filter(
      (song) => !inAlbum.has(song.id),
    );
    return sortSongRows(rows, songSort, pickSongSort);
  }, [data?.albums, data?.librarySongs, songSort]);

  const handleBuy = async (songId: string) => {
    if (!requireAccount()) return;
    if (buyingId) return;
    setBuyingId(songId);
    try {
      const res = await songSalesApi.buySong(songId);
      const url = res.data?.url;
      if (url) {
        window.location.href = url;
      }
    } catch (e) {
      const msg =
        (e as { response?: { data?: { message?: string } } })?.response?.data
          ?.message ?? 'Unable to start checkout. Please try again.';
      setError(typeof msg === 'string' ? msg : 'Unable to start checkout.');
      setBuyingId(null);
    }
  };

  const handleDownload = async (songId: string) => {
    try {
      const res = await songsApi.getDownloadUrl(songId);
      const url = res.data?.url;
      if (url) window.open(url, '_blank', 'noopener');
    } catch {
      setError('Unable to download this song.');
    }
  };

  const handleToggleLike = async (songId: string, nextLiked: boolean) => {
    if (!requireAccount()) return;
    if (nextLiked) await songsApi.like(songId);
    else await songsApi.unlike(songId);
    setLikedBySongId((prev) => ({ ...prev, [songId]: nextLiked }));
  };

  const handleRecordListen = async (songId: string) => {
    try {
      await songsApi.recordProfileListen(songId);
    } catch {
      // Best effort; do not break playback UX.
    }
  };

  const noteSampleUpsell = (songId: string) => {
    const song = data?.librarySongs.find((row) => row.id === songId);
    if (!song?.proRadioEligible) return;
    if (sampleUpsellShownRef.current.has(songId)) return;
    sampleUpsellShownRef.current.add(songId);
    toast.message('Playing a 30-second sample', {
      description: 'Pro-Radio plays the full song, and you can skip around it.',
      action: {
        label: 'Get Pro',
        onClick: () => {
          window.location.assign('/pro-radio');
        },
      },
    });
  };

  const catalogTracks = () =>
    (data?.librarySongs ?? [])
      .filter((song) => song.productKind !== 'beat')
      .map((song) => toDiscographyTrack(song, likedBySongId, ownedIds));

  const handlePlayPopular = async (song: ArtistSong) => {
    if (song.productKind === 'beat') {
      const owned = !!song.owned || ownedIds.has(song.id);
      const url = owned
        ? song.audioUrl ?? song.sampleUrl ?? song.previewUrl ?? null
        : song.sampleUrl ?? song.previewUrl ?? song.audioUrl ?? null;
      if (!url) return;
      actions.loadTrack(
        {
          id: song.id,
          title: song.title,
          artistName: song.artistName,
          artistId: song.artistId,
          artworkUrl: song.artworkUrl,
          audioUrl: url,
          durationSeconds: owned ? song.durationSeconds : 30,
          isSample: !owned,
        },
        'discography',
      );
      await actions.play();
      return;
    }

    const track = toDiscographyTrack(song, likedBySongId, ownedIds);
    if (canPlayFullSong(track)) {
      const queue = toFullPlaybackQueue(catalogTracks());
      const start = queue.findIndex((item) => item.id === song.id);
      const playQueue = start >= 0 ? queue : toFullPlaybackQueue([track]);
      const startAt = start >= 0 ? start : 0;
      if (!playQueue.length) {
        setError('Could not play the full song.');
        return;
      }
      try {
        await actions.playProRadioQueue(playQueue, startAt);
        await actions.play();
        void handleRecordListen(song.id);
      } catch {
        setError('Could not play the full song.');
      }
      return;
    }

    const sample = toSamplePlaybackTrack({
      ...track,
      sampleUrl: track.sampleUrl ?? song.previewUrl ?? null,
    });
    if (!sample) return;
    actions.loadTrack(sample, 'discography');
    noteSampleUpsell(song.id);
    await actions.play();
  };

  // Shared links from the radio player ("?song=<id>") auto-play that song's
  // sample once the profile loads. window.location is read in-effect instead
  // of useSearchParams to avoid the Suspense-boundary requirement.
  const sharedSongAutoPlayedRef = useRef(false);
  useEffect(() => {
    if (!data || sharedSongAutoPlayedRef.current) return;
    const songId = new URLSearchParams(window.location.search).get('song');
    if (!songId) return;
    sharedSongAutoPlayedRef.current = true;
    const song = [
      ...(Array.isArray(data.popularSongs) ? data.popularSongs : []),
      ...(Array.isArray(data.librarySongs) ? data.librarySongs : []),
    ].find(
      (s) => s.id === songId,
    );
    // Browser autoplay policy may still require a tap; the track is loaded
    // into the player bar either way.
    if (song) void handlePlayPopular(song);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const toggleFollow = async () => {
    if (!requireAccount()) return;
    if (!data?.artist?.id || profile?.id === data.artist.id) return;
    const targetUserId = data.artist.id;
    const nextFollowing = !following;
    setFollowLoading(true);
    setFollowing(nextFollowing);
    if (!nextFollowing) setFavorited(false);
    setData((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        stats: {
          ...prev.stats,
          followerCount: Math.max(
            0,
            prev.stats.followerCount + (nextFollowing ? 1 : -1),
          ),
        },
      };
    });
    try {
      if (nextFollowing) {
        await usersApi.follow(targetUserId);
      } else {
        await usersApi.unfollow(targetUserId);
      }
    } catch (error) {
      console.error('Failed to toggle follow state:', error);
      setFollowing(!nextFollowing);
      setData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          stats: {
            ...prev.stats,
            followerCount: Math.max(
              0,
              prev.stats.followerCount + (nextFollowing ? -1 : 1),
            ),
          },
        };
      });
    } finally {
      try {
        await refreshFollowState(targetUserId);
      } catch (refreshError) {
        console.error('Failed to refresh follow state:', refreshError);
      }
      setFollowLoading(false);
    }
  };

  const toggleFavorite = async () => {
    if (!requireAccount()) return;
    if (!data?.artist?.id || profile?.id === data.artist.id) return;
    const targetUserId = data.artist.id;
    const nextFavorited = !favorited;
    setFavoriteLoading(true);
    setFavorited(nextFavorited);
    if (nextFavorited && !following) {
      setFollowing(true);
      setData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          stats: {
            ...prev.stats,
            followerCount: prev.stats.followerCount + 1,
          },
        };
      });
    }
    try {
      if (nextFavorited) {
        await usersApi.favorite(targetUserId);
      } else {
        await usersApi.unfavorite(targetUserId);
      }
    } catch (error) {
      console.error('Failed to toggle favorite state:', error);
      setFavorited(!nextFavorited);
    } finally {
      try {
        await refreshFollowState(targetUserId);
      } catch (refreshError) {
        console.error('Failed to refresh favorite state:', refreshError);
      }
      setFavoriteLoading(false);
    }
  };

  const openInApp =
    variant === 'page' && mode === 'public' ? (
      <OpenInAppBanner kind="artist" id={artistId} />
    ) : null;

  if (loading) {
    if (variant === 'catalog') return null;
    return (
      <div className="space-y-6">
        {openInApp}
        <div className="p-6 text-muted-foreground">Loading artist page...</div>
      </div>
    );
  }

  if (error || !data) {
    if (variant === 'catalog') return null;
    return (
      <div className="space-y-6">
        {openInApp}
        <div className="p-6 text-destructive">{error ?? 'Artist not found.'}</div>
      </div>
    );
  }

  const librarySongs = Array.isArray(data.librarySongs) ? data.librarySongs : [];
  const popularSongs = Array.isArray(data.popularSongs) ? data.popularSongs : [];
  if (variant === 'catalog' && librarySongs.length === 0) {
    return null;
  }

  const artistProfileHref = (id: string) =>
    variant === 'catalog' ? `/pro-networx/u/${id}` : `/artist/${id}`;

  return (
    <div className="space-y-6">
      {openInApp}
      {variant === 'page' && (
      <div className="rounded-xl overflow-hidden bg-gradient-to-b from-primary/40 to-card border border-border">
        <div className="p-6 md:p-8">
          <div className="flex flex-col md:flex-row md:items-end gap-4">
            <Avatar className="h-28 w-28 ring-2 ring-background/60">
              <AvatarImage src={data.artist.avatarUrl ?? undefined} />
              <AvatarFallback className="text-3xl">
                {(data.artist.displayName || 'A')[0].toUpperCase()}
              </AvatarFallback>
            </Avatar>
            <div className="min-w-0">
              <p className="text-xs uppercase tracking-wide text-muted-foreground">
                Artist
              </p>
              <h1 className="text-4xl md:text-6xl font-black text-foreground truncate">
                {data.artist.displayName || 'Artist'}
              </h1>
              <p className="text-sm text-muted-foreground mt-2">
                {formatNumber(data.stats.monthlyListenerCount)} monthly listeners
              </p>
              {data.artist.headline && (
                <p className="text-sm text-muted-foreground mt-1">{data.artist.headline}</p>
              )}
            </div>
            <div className="md:ml-auto flex w-full md:w-auto flex-wrap items-center gap-2">
              <ShareArtistButton
                artistId={data.artist.id}
                artistName={data.artist.displayName || 'This artist'}
              />
              {profile?.id && profile.id !== data.artist.id && (
                <>
                  <Button
                    variant={following ? 'secondary' : 'default'}
                    onClick={toggleFollow}
                    disabled={followLoading || favoriteLoading}
                    className="w-full sm:w-auto"
                  >
                    {followLoading ? '...' : following ? 'Following' : 'Follow'}
                  </Button>
                  <Button
                    variant={favorited ? 'secondary' : 'outline'}
                    onClick={toggleFavorite}
                    disabled={favoriteLoading || followLoading}
                    className="w-full sm:w-auto"
                    title="Favorite for radio notifications"
                  >
                    {favoriteLoading
                      ? '...'
                      : favorited
                        ? 'Favorited'
                        : 'Favorite'}
                  </Button>
                  <Link href={`/messages?with=${data.artist.id}`}>
                    <Button variant="outline" className="w-full sm:w-auto">
                      Message
                    </Button>
                  </Link>
                </>
              )}
              {mode === 'dashboard' ? (
                <Link href="/listen">
                  <Button variant="outline" className="w-full sm:w-auto">Back to Radio</Button>
                </Link>
              ) : (
                <Link href="/">
                  <Button variant="outline" className="w-full sm:w-auto">Back Home</Button>
                </Link>
              )}
            </div>
          </div>
        </div>
      </div>
      )}

      {variant === 'page' && (
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <Card><CardContent className="pt-4"><p className="text-xs text-muted-foreground">Followers</p><p className="text-xl font-bold">{formatNumber(data.stats.followerCount)}</p></CardContent></Card>
        <Card><CardContent className="pt-4"><p className="text-xs text-muted-foreground">Listens</p><p className="text-xl font-bold">{formatNumber(data.stats.totalListenCount ?? 0)}</p></CardContent></Card>
        <Card><CardContent className="pt-4"><p className="text-xs text-muted-foreground">Ears Reached</p><p className="text-xl font-bold">{formatNumber(data.stats.earsReached ?? 0)}</p></CardContent></Card>
        <Card><CardContent className="pt-4"><p className="text-xs text-muted-foreground">Songs</p><p className="text-xl font-bold">{formatNumber(data.stats.totalSongs)}</p></CardContent></Card>
        <Card><CardContent className="pt-4"><p className="text-xs text-muted-foreground">Monthly listeners</p><p className="text-xl font-bold">{formatNumber(data.stats.monthlyListenerCount)}</p></CardContent></Card>
      </div>
      )}

      {variant === 'page' && data.artist.bio && (
        <Card>
          <CardContent className="pt-6">
            <h2 className="font-semibold mb-2">About</h2>
            <p className="text-sm text-muted-foreground whitespace-pre-wrap">{data.artist.bio}</p>
          </CardContent>
        </Card>
      )}

      {variant === 'page' && data.artist.socials && (data.artist.socials.instagramUrl ||
        data.artist.socials.twitterUrl ||
        data.artist.socials.youtubeUrl ||
        data.artist.socials.tiktokUrl ||
        data.artist.socials.websiteUrl ||
        data.artist.socials.soundcloudUrl ||
        data.artist.socials.spotifyUrl ||
        data.artist.socials.appleMusicUrl ||
        data.artist.socials.facebookUrl ||
        data.artist.socials.snapchatUrl) && (
        <Card>
          <CardContent className="pt-6">
            <h2 className="font-semibold mb-3">Social links</h2>
            <div className="flex flex-wrap gap-3">
              {data.artist.socials.instagramUrl && (
                <a className="inline-flex items-center gap-1.5 text-sm underline text-primary" href={data.artist.socials.instagramUrl} target="_blank" rel="noreferrer">
                  <img src="/brand/instagram-glyph-black.svg" alt="" className="h-4 w-4 dark:hidden" />
                  <img src="/brand/instagram-glyph-white.svg" alt="" className="hidden h-4 w-4 dark:block" />
                  Instagram
                </a>
              )}
              {data.artist.socials.twitterUrl && <a className="text-sm underline text-primary" href={data.artist.socials.twitterUrl} target="_blank" rel="noreferrer">X</a>}
              {data.artist.socials.youtubeUrl && <a className="text-sm underline text-primary" href={data.artist.socials.youtubeUrl} target="_blank" rel="noreferrer">YouTube</a>}
              {data.artist.socials.tiktokUrl && <a className="text-sm underline text-primary" href={data.artist.socials.tiktokUrl} target="_blank" rel="noreferrer">TikTok</a>}
              {data.artist.socials.soundcloudUrl && <a className="text-sm underline text-primary" href={data.artist.socials.soundcloudUrl} target="_blank" rel="noreferrer">SoundCloud</a>}
              {data.artist.socials.spotifyUrl && <a className="text-sm underline text-primary" href={data.artist.socials.spotifyUrl} target="_blank" rel="noreferrer">Spotify</a>}
              {data.artist.socials.appleMusicUrl && <a className="text-sm underline text-primary" href={data.artist.socials.appleMusicUrl} target="_blank" rel="noreferrer">Apple Music</a>}
              {data.artist.socials.facebookUrl && <a className="text-sm underline text-primary" href={data.artist.socials.facebookUrl} target="_blank" rel="noreferrer">Facebook</a>}
              {data.artist.socials.snapchatUrl && <a className="text-sm underline text-primary" href={data.artist.socials.snapchatUrl} target="_blank" rel="noreferrer">Snapchat</a>}
              {data.artist.socials.websiteUrl && <a className="text-sm underline text-primary" href={data.artist.socials.websiteUrl} target="_blank" rel="noreferrer">Website</a>}
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="pt-6">
          <h2 className="font-semibold text-xl mb-4">Popular</h2>
          <div className="space-y-2">
            {popularSongs.slice(0, 5).map((song, idx) => {
              const isLiked = !!likedBySongId[song.id];
              return (
                <div
                  key={song.id}
                  className="grid grid-cols-[24px_1fr_auto] items-center gap-3 rounded-lg px-2 py-2 hover:bg-muted/40"
                >
                  <span className="text-sm text-muted-foreground">{idx + 1}</span>
                  <div className="min-w-0">
                    <p className="font-medium truncate">{song.title}</p>
                    {(song.featuredArtists?.length ?? 0) > 0 && (
                      <p className="text-xs text-muted-foreground truncate">
                        Feat:{' '}
                        {song.featuredArtists?.map((artist, index) => (
                          <span key={artist.id}>
                            {index > 0 ? ', ' : ''}
                            <Link
                              href={artistProfileHref(artist.id)}
                              className="text-primary hover:underline"
                            >
                              {artist.displayName || 'Artist'}
                            </Link>
                          </span>
                        ))}
                      </p>
                    )}
                    <p className="text-xs text-muted-foreground">
                      {formatNumber(song.listenCount ?? song.profilePlayCount)} listens
                      {' · '}
                      <button
                        type="button"
                        className="text-primary hover:underline"
                        onClick={() => {
                          setLikesDialogSongId(song.id);
                          setLikesDialogSongTitle(song.title);
                          setLikesDialogOpen(true);
                        }}
                      >
                        {formatNumber(song.likeCount)} likes
                      </button>
                    </p>
                  </div>
                  <div className="flex items-center justify-end gap-2 shrink-0">
                    <span className="hidden sm:block text-xs text-muted-foreground">
                      {formatDuration(song.durationSeconds)}
                    </span>
                    {profile?.id && (
                      <Button
                        size="sm"
                        variant={isLiked ? 'default' : 'outline'}
                        onClick={() => void handleToggleLike(song.id, !isLiked)}
                        aria-pressed={isLiked}
                        title={isLiked ? 'Unlike' : 'Like'}
                      >
                        {isLiked ? '♥ Liked' : '♡ Like'}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void handlePlayPopular(song)}
                      disabled={
                        !(song.owned || ownedIds.has(song.id) || song.streamEntitled) &&
                        !(song.sampleUrl ?? song.previewUrl ?? song.audioUrl)
                      }
                    >
                      {song.productKind === 'beat' ||
                      song.owned ||
                      ownedIds.has(song.id) ||
                      song.streamEntitled
                        ? 'Play'
                        : 'Play sample'}
                    </Button>
                    {!(song.owned || ownedIds.has(song.id)) &&
                    song.forSale !== false ? (
                      <Button
                        size="sm"
                        onClick={() => void handleBuy(song.id)}
                        disabled={buyingId === song.id}
                      >
                        {buyingId === song.id
                          ? '…'
                          : `Buy $${(((song.priceCents ?? 99) as number) / 100).toFixed(2)}`}
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="pt-6 space-y-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-semibold text-xl">
              {variant === 'catalog' ? 'On Networx Radio' : 'Discography'}
            </h2>
            {variant === 'catalog' && profile?.id && profile.id !== data.artist.id && (
              <Button
                size="sm"
                variant={favorited ? 'secondary' : 'outline'}
                onClick={toggleFavorite}
                disabled={favoriteLoading}
              >
                {favorited ? 'Favorited' : 'Favorite'}
              </Button>
            )}
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              Sort
              <select
                value={songSort}
                onChange={(event) => setSongSort(event.target.value as SongSortKey)}
                className="rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground"
              >
                {SONG_SORT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {tracks.length === 0 ? (
            <p className="text-sm text-muted-foreground">No approved songs yet.</p>
          ) : (
            <>
              {albumGroups.map((album) => (
                <div key={album.id} className="space-y-3">
                  <div className="flex items-center gap-3">
                    {album.artworkUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={album.artworkUrl}
                        alt=""
                        className="h-14 w-14 rounded-md object-cover"
                      />
                    ) : (
                      <div className="h-14 w-14 rounded-md bg-muted" />
                    )}
                    <div>
                      <h3 className="font-semibold text-lg leading-tight">
                        {album.title}
                      </h3>
                      <p className="text-xs text-muted-foreground capitalize">
                        {album.releaseType}
                        {album.trackCount
                          ? ` · ${album.trackCount} track${album.trackCount === 1 ? '' : 's'}`
                          : ''}
                        {album.releaseDate
                          ? ` · ${new Date(album.releaseDate).getFullYear()}`
                          : ''}
                      </p>
                    </div>
                  </div>
                  <DiscographyPlayer
                    tracks={album.tracks.map((song) =>
                      toDiscographyTrack(song, likedBySongId, ownedIds),
                    )}
                    catalog={(data?.librarySongs ?? [])
                      .filter((song) => song.productKind !== 'beat')
                      .map((song) => toDiscographyTrack(song, likedBySongId, ownedIds))}
                    onToggleLike={handleToggleLike}
                    onRecordListen={handleRecordListen}
                    onBuy={handleBuy}
                    onDownload={handleDownload}
                    onSamplePlayed={noteSampleUpsell}
                  />
                </div>
              ))}
              {singles.length > 0 && (
                <div className="space-y-3">
                  {albumGroups.length > 0 && (
                    <h3 className="font-semibold text-lg">Singles</h3>
                  )}
                  <DiscographyPlayer
                    tracks={singles.map((song) =>
                      toDiscographyTrack(song, likedBySongId, ownedIds),
                    )}
                    catalog={(data?.librarySongs ?? [])
                      .filter((song) => song.productKind !== 'beat')
                      .map((song) => toDiscographyTrack(song, likedBySongId, ownedIds))}
                    onToggleLike={handleToggleLike}
                    onRecordListen={handleRecordListen}
                    onBuy={handleBuy}
                    onDownload={handleDownload}
                    onSamplePlayed={noteSampleUpsell}
                  />
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {variant === 'page' && (
      <FanEmailCard
        artistId={data.artist.id}
        artistName={data.artist.displayName || 'this artist'}
        isOwner={profile?.id === data.artist.id}
      />
      )}

      <SongLikesDialog
        open={likesDialogOpen}
        onOpenChange={setLikesDialogOpen}
        songId={likesDialogSongId}
        songTitle={likesDialogSongTitle}
      />

    </div>
  );
}

