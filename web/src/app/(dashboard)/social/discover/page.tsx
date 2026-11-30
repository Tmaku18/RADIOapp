'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import Image from 'next/image';
import {
  discoverAudioApi,
  proRadioPlaylistsApi,
  songsApi,
  usersApi,
  type DiscoverAudioSongCard,
  type ProRadioPlaylist,
} from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { ClipWindowEditor } from '@/components/songs/ClipWindowEditor';

const PAGE_SIZE = 12;
const SWIPE_THRESHOLD_PX = 90;

function generateDiscoverSeed(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const DISCOVER_MIN_CLIP = 5;
const DISCOVER_MAX_CLIP = 15;

function roundHalf(n: number): number {
  return Math.round(n * 2) / 2;
}

type GenreOption = {
  id: string;
  label: string;
  songCount: number;
  isFavorite: boolean;
};

export default function SocialDiscoverSwipePage() {
  const router = useRouter();
  const [cards, setCards] = useState<DiscoverAudioSongCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [busySwipe, setBusySwipe] = useState(false);
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [shownAt, setShownAt] = useState<number>(Date.now());
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [librarySongs, setLibrarySongs] = useState<
    Array<{
      id: string;
      title: string;
      artistName: string;
      audioUrl: string;
      artworkUrl: string | null;
      status: string;
      discoverEnabled: boolean;
      discoverClipStartSeconds?: number | null;
      discoverClipEndSeconds?: number | null;
      discoverBackgroundUrl?: string | null;
    }>
  >([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [publishBusy, setPublishBusy] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [forgiveBusy, setForgiveBusy] = useState(false);
  const [genres, setGenres] = useState<GenreOption[]>([]);
  const [selectedGenres, setSelectedGenres] = useState<string[]>([]);
  const selectedGenresRef = useRef<string[]>([]);
  const [genreOpen, setGenreOpen] = useState(false);
  const [playlistOpen, setPlaylistOpen] = useState(false);
  const [playlists, setPlaylists] = useState<ProRadioPlaylist[]>([]);
  const [playlistsLoading, setPlaylistsLoading] = useState(false);
  const [playlistBusyId, setPlaylistBusyId] = useState<string | null>(null);
  const [newPlaylistTitle, setNewPlaylistTitle] = useState('');
  const [libraryScopeLabel, setLibraryScopeLabel] = useState('your saved library');
  const [selectedSongId, setSelectedSongId] = useState('');
  const [clipStart, setClipStart] = useState(0);
  const [clipEnd, setClipEnd] = useState(DISCOVER_MAX_CLIP);
  const [audioPositionSeconds, setAudioPositionSeconds] = useState(0);
  const [audioIsPlaying, setAudioIsPlaying] = useState(false);

  const pointerStartX = useRef<number | null>(null);
  const pointerIdRef = useRef<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCapSecondsRef = useRef<number>(15);
  const discoverSeedRef = useRef<string>(generateDiscoverSeed());
  const nextCursorRef = useRef<string | undefined>(undefined);
  const prefetchingRef = useRef(false);
  const lastSearchNavRef = useRef<string>('');

  useEffect(() => {
    const q = searchQuery.trim();
    const timer = setTimeout(() => {
      const href = q
        ? `/discover?tab=artist&q=${encodeURIComponent(q)}`
        : '';
      if (!href || href === lastSearchNavRef.current) return;
      lastSearchNavRef.current = href;
      router.push(href);
    }, 280);
    return () => clearTimeout(timer);
  }, [searchQuery, router]);

  const currentCard = cards[0] ?? null;
  const currentCardClipCapSeconds = Math.max(
    1,
    Math.min(15, currentCard?.clipDurationSeconds || 15),
  );

  const loadFeed = useCallback(async () => {
    // New seed on refresh = new random order while keeping pagination stable.
    discoverSeedRef.current = generateDiscoverSeed();
    nextCursorRef.current = undefined;
    setLoading(true);
    setError(null);
    try {
      const bySongId = new Map<string, DiscoverAudioSongCard>();
      let cursor: string | undefined;
      // Two pages is enough to paint and swipe; the rest loads as the deck thins.
      for (let page = 0; page < 2; page += 1) {
        const res = await discoverAudioApi.getFeed({
          limit: PAGE_SIZE,
          cursor,
          seed: discoverSeedRef.current,
          genres: selectedGenresRef.current.join(',') || undefined,
        });
        const data = res.data;
        for (const card of data.items ?? []) {
          if (!bySongId.has(card.songId)) {
            bySongId.set(card.songId, card);
          }
        }
        if (!data.nextCursor) {
          cursor = undefined;
          break;
        }
        cursor = data.nextCursor;
      }
      nextCursorRef.current = cursor;
      setCards(Array.from(bySongId.values()));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load discover feed');
    } finally {
      setLoading(false);
    }
  }, []);

  const prefetchMore = useCallback(async () => {
    const cursor = nextCursorRef.current;
    if (!cursor || prefetchingRef.current) return;
    prefetchingRef.current = true;
    try {
      const res = await discoverAudioApi.getFeed({
        limit: PAGE_SIZE,
        cursor,
        seed: discoverSeedRef.current,
        genres: selectedGenresRef.current.join(',') || undefined,
      });
      const data = res.data;
      nextCursorRef.current = data.nextCursor || undefined;
      const incoming = data.items ?? [];
      if (incoming.length === 0) return;
      setCards((prev) => {
        const seen = new Set(prev.map((card) => card.songId));
        const extra = incoming.filter((card) => !seen.has(card.songId));
        return extra.length ? [...prev, ...extra] : prev;
      });
    } catch {
      // Keep the current deck; the next swipe can retry.
    } finally {
      prefetchingRef.current = false;
    }
  }, []);

  useEffect(() => {
    void loadFeed();
  }, [loadFeed]);

  useEffect(() => {
    if (cards.length > 0 && cards.length <= PAGE_SIZE) {
      void prefetchMore();
    }
  }, [cards.length, prefetchMore]);

  useEffect(() => {
    setShownAt(Date.now());
    setDragX(0);
    setDragging(false);
    setAudioPositionSeconds(0);
    setAudioIsPlaying(false);
  }, [currentCard?.songId]);

  useEffect(() => {
    const audio = audioRef.current;
    const card = currentCard;
    if (!audio || !card) return;
    const clipCap = Math.max(1, Math.min(15, card.clipDurationSeconds || 15));
    audioCapSecondsRef.current = clipCap;
    setAudioPositionSeconds(0);
    audio.currentTime = 0;
    void audio.play().catch(() => {
      // Browser autoplay policy may block without user gesture.
    });
    const stopTimer = window.setTimeout(() => {
      audio.pause();
      audio.currentTime = 0;
      setAudioPositionSeconds(0);
    }, Math.max(1000, clipCap * 1000));
    return () => window.clearTimeout(stopTimer);
  }, [currentCard, currentCard?.songId, currentCard?.clipDurationSeconds]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const capPlaybackToClip = () => {
      const cap = audioCapSecondsRef.current;
      if (audio.currentTime > cap) {
        audio.currentTime = cap;
      }
      setAudioPositionSeconds(Math.min(audio.currentTime, cap));
    };

    const stopAtClipEnd = () => {
      const cap = audioCapSecondsRef.current;
      setAudioPositionSeconds(Math.min(audio.currentTime, cap));
      if (audio.currentTime >= cap) {
        audio.pause();
        audio.currentTime = 0;
        setAudioPositionSeconds(0);
      }
    };

    const onPlay = () => setAudioIsPlaying(true);
    const onPause = () => setAudioIsPlaying(false);

    audio.addEventListener('seeking', capPlaybackToClip);
    audio.addEventListener('timeupdate', stopAtClipEnd);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    return () => {
      audio.removeEventListener('seeking', capPlaybackToClip);
      audio.removeEventListener('timeupdate', stopAtClipEnd);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
    };
  }, [currentCard?.songId]);

  const formatPlaybackClock = useCallback((seconds: number) => {
    const safeSeconds = Math.max(0, Math.floor(seconds));
    const minutes = Math.floor(safeSeconds / 60);
    const rem = safeSeconds % 60;
    return `${minutes}:${rem.toString().padStart(2, '0')}`;
  }, []);

  const toggleTopCardPlayback = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      void audio.play();
      return;
    }
    audio.pause();
  }, []);

  const seekTopCardPlayback = useCallback((nextSeconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const cap = audioCapSecondsRef.current;
    const bounded = Math.max(0, Math.min(cap, nextSeconds));
    audio.currentTime = bounded;
    setAudioPositionSeconds(bounded);
  }, []);

  const resetDeck = useCallback(async (mode: 'keep_preferences' | 'full_reset') => {
    if (mode === 'full_reset') {
      const confirmed = window.confirm(
        'Reset the deck entirely? This clears learned Discover taste and brings skipped clips back. Saved likes stay in your library.',
      );
      if (!confirmed) return;
    }
    setError(null);
    setForgiveBusy(true);
    try {
      const res = await discoverAudioApi.resetDeck(mode);
      if (mode === 'keep_preferences' && res.data.availableCount === 0) {
        setError(
          'Saved songs are back, but skipped clips stay hidden. Reset entirely or clear the genre filter to see more.',
        );
      }
      await loadFeed();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to reset Discover');
    } finally {
      setForgiveBusy(false);
    }
  }, [loadFeed]);

  useEffect(() => {
    void discoverAudioApi.getGenres().then((res) => {
      setGenres(res.data.genres ?? []);
      const selected = res.data.selectedGenres ?? [];
      selectedGenresRef.current = selected;
      setSelectedGenres(selected);
    }).catch(() => undefined);
  }, []);

  const applySwipe = useCallback(
    async (direction: 'left_skip' | 'right_like') => {
      if (!currentCard || busySwipe) return;
      setBusySwipe(true);
      const decisionMs = Math.max(0, Date.now() - shownAt);
      try {
        await discoverAudioApi.swipe({
          songId: currentCard.songId,
          direction,
          decisionMs,
          listenMs: decisionMs,
          clipDurationMs: Math.round(currentCardClipCapSeconds * 1000),
        });
        setCards((prev) => prev.slice(1));
        setDragX(0);
        setDragging(false);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Swipe failed');
      } finally {
        setBusySwipe(false);
      }
    },
    [busySwipe, currentCard, shownAt],
  );

  const openPlaylistDialog = useCallback(async () => {
    if (!currentCard) return;
    setPlaylistOpen(true);
    setPlaylistsLoading(true);
    try {
      const res = await proRadioPlaylistsApi.listMine();
      setPlaylists(res.data?.playlists ?? []);
    } catch {
      setError('Could not load playlists.');
    } finally {
      setPlaylistsLoading(false);
    }
  }, [currentCard]);

  const addCurrentToPlaylist = useCallback(
    async (playlistId: string) => {
      if (!currentCard) return;
      setPlaylistBusyId(playlistId);
      try {
        await proRadioPlaylistsApi.addTrack(playlistId, currentCard.songId);
        setPlaylistOpen(false);
      } catch {
        setError('Could not add this track to the playlist.');
      } finally {
        setPlaylistBusyId(null);
      }
    },
    [currentCard],
  );

  const createPlaylistAndAdd = useCallback(async () => {
    if (!currentCard) return;
    const title = newPlaylistTitle.trim();
    if (!title) return;
    setPlaylistBusyId('new');
    try {
      const created = await proRadioPlaylistsApi.create({ title });
      await proRadioPlaylistsApi.addTrack(created.data.id, currentCard.songId);
      setNewPlaylistTitle('');
      setPlaylistOpen(false);
    } catch {
      setError('Could not create playlist.');
    } finally {
      setPlaylistBusyId(null);
    }
  }, [currentCard, newPlaylistTitle]);

  const loadLibrarySongs = useCallback(async () => {
    setLibraryLoading(true);
    setPublishError(null);
    try {
      const meRes = await usersApi.getMe();
      const myRole = (meRes.data as { role?: string } | null)?.role ?? null;
      const isAdmin = myRole === 'admin';
      setLibraryScopeLabel(isAdmin ? 'all songs' : 'your saved library');

      const res = isAdmin
        ? await songsApi.getAll({ limit: 500 })
        : await songsApi.getMine();
      const rows = (res.data as unknown[]) ?? [];
      const songs = rows
        .map((row) => (row && typeof row === 'object' ? (row as Record<string, unknown>) : null))
        .filter((row): row is Record<string, unknown> => {
          const audioUrl = row?.audioUrl ?? row?.audio_url;
          return typeof audioUrl === 'string' && audioUrl.trim().length > 0;
        })
        .map((row) => ({
          id: typeof row.id === 'string' ? row.id : '',
          title: typeof row.title === 'string' ? row.title : 'Untitled',
          artistName:
            typeof row.artistName === 'string'
              ? row.artistName
              : typeof row.artist_name === 'string'
                ? row.artist_name
                : 'Unknown artist',
          audioUrl: (row.audioUrl ?? row.audio_url) as string,
          artworkUrl:
            typeof row.artworkUrl === 'string'
              ? row.artworkUrl
              : typeof row.artwork_url === 'string'
                ? row.artwork_url
                : null,
          status: typeof row.status === 'string' ? row.status : 'pending',
          discoverEnabled: row.discoverEnabled === true,
          discoverClipStartSeconds:
            typeof row.discoverClipStartSeconds === 'number'
              ? row.discoverClipStartSeconds
              : null,
          discoverClipEndSeconds:
            typeof row.discoverClipEndSeconds === 'number'
              ? row.discoverClipEndSeconds
              : null,
          discoverBackgroundUrl:
            typeof row.discoverBackgroundUrl === 'string'
              ? row.discoverBackgroundUrl
              : null,
        }))
        .filter((song) => song.id.length > 0);
      setLibrarySongs(songs);
      if (!selectedSongId && songs[0]?.id) {
        setSelectedSongId(songs[0].id);
      }
    } catch (e) {
      setPublishError(e instanceof Error ? e.message : 'Failed to load your library');
      setLibrarySongs([]);
    } finally {
      setLibraryLoading(false);
    }
  }, [selectedSongId]);

  useEffect(() => {
    if (!libraryOpen) return;
    void loadLibrarySongs();
  }, [libraryOpen, loadLibrarySongs]);

  // Seed the trim window from the selected song's existing Discover clip (or
  // default to the first 15s) whenever the selection changes.
  useEffect(() => {
    const song = librarySongs.find((s) => s.id === selectedSongId);
    if (!song) return;
    const s =
      typeof song.discoverClipStartSeconds === 'number'
        ? song.discoverClipStartSeconds
        : 0;
    const e =
      typeof song.discoverClipEndSeconds === 'number' &&
      song.discoverClipEndSeconds > s
        ? song.discoverClipEndSeconds
        : s + DISCOVER_MAX_CLIP;
    setClipStart(s);
    setClipEnd(e);
  }, [selectedSongId, librarySongs]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (!currentCard || busySwipe) return;
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        void applySwipe('left_skip');
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        void applySwipe('right_like');
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [applySwipe, busySwipe, currentCard]);

  const dragStyle = useMemo(
    () => ({
      transform: `translateX(${dragX}px) rotate(${dragX / 28}deg)`,
      transition: dragging ? 'none' : 'transform 180ms ease',
    }),
    [dragX, dragging],
  );

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!currentCard || busySwipe) return;
    pointerIdRef.current = event.pointerId;
    pointerStartX.current = event.clientX;
    setDragging(true);
    (event.target as Element).setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging || pointerStartX.current == null) return;
    if (pointerIdRef.current !== event.pointerId) return;
    setDragX(event.clientX - pointerStartX.current);
  };

  const onPointerUp = () => {
    if (!dragging) return;
    setDragging(false);
    if (dragX >= SWIPE_THRESHOLD_PX) {
      void applySwipe('right_like');
      return;
    }
    if (dragX <= -SWIPE_THRESHOLD_PX) {
      void applySwipe('left_skip');
      return;
    }
    setDragX(0);
  };

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-foreground">Discover</h1>
          <p className="text-sm text-muted-foreground">
            Swipe right to like, left to skip. Clip playback is capped at 15
            seconds.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setGenreOpen(true)}>
            {selectedGenres.length === 0
              ? 'All genres'
              : `${selectedGenres.length} genres`}
          </Button>
          <Dialog open={genreOpen} onOpenChange={setGenreOpen}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Filter by genre</DialogTitle>
              </DialogHeader>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setSelectedGenres(genres.map((genre) => genre.id))}
                >
                  Select all
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setSelectedGenres([])}
                >
                  Clear all
                </Button>
              </div>
              <div className="max-h-80 space-y-2 overflow-y-auto">
                {genres.some((genre) => genre.isFavorite) && (
                  <p className="text-xs font-medium text-muted-foreground">Your favorite genres</p>
                )}
                {genres.filter((genre) => genre.isFavorite).map((genre) => (
                  <label key={genre.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={selectedGenres.includes(genre.id)}
                      onChange={(event) => {
                        setSelectedGenres((prev) =>
                          event.target.checked
                            ? [...prev, genre.id]
                            : prev.filter((id) => id !== genre.id),
                        );
                      }}
                    />
                    <span>{genre.label}</span>
                    <span className="text-muted-foreground">{genre.songCount}</span>
                  </label>
                ))}
                <p className="pt-2 text-xs font-medium text-muted-foreground">Most popular</p>
                {genres.filter((genre) => !genre.isFavorite).map((genre) => (
                  <label key={genre.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={selectedGenres.includes(genre.id)}
                      onChange={(event) => {
                        setSelectedGenres((prev) =>
                          event.target.checked
                            ? [...prev, genre.id]
                            : prev.filter((id) => id !== genre.id),
                        );
                      }}
                    />
                    <span>{genre.label}</span>
                    <span className="text-muted-foreground">{genre.songCount}</span>
                  </label>
                ))}
              </div>
              <Button
                onClick={() => {
                  selectedGenresRef.current = selectedGenres;
                  void discoverAudioApi.savePreferences(selectedGenres).catch(() => undefined);
                  setGenreOpen(false);
                  void loadFeed();
                }}
              >
                Apply
              </Button>
            </DialogContent>
          </Dialog>
          <Button variant="outline" asChild>
            <Link href="/social">Open Feed</Link>
          </Button>
          <Dialog
            open={libraryOpen}
            onOpenChange={(open) => {
              setLibraryOpen(open);
              if (!open) setPublishError(null);
            }}
          >
            <DialogTrigger asChild>
              <Button variant="outline">Upload from library</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Publish Discover Clip</DialogTitle>
              </DialogHeader>
              <div className="space-y-4">
                <p className="text-sm text-muted-foreground">
                  Choose a song from {libraryScopeLabel} and trim a 15-second Discover clip.
                </p>
                {libraryLoading ? (
                  <p className="text-sm text-muted-foreground">Loading your library...</p>
                ) : librarySongs.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No songs in your library yet. Upload a song first, then come back.
                  </p>
                ) : (
                  <>
                    <div className="rounded-md border border-border p-2 text-xs text-muted-foreground">
                      Selected song discover status:{' '}
                      {librarySongs.find((song) => song.id === selectedSongId)
                        ?.discoverEnabled
                        ? 'Published'
                        : 'Not published'}
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="library-song">Song</Label>
                      <select
                        id="library-song"
                        value={selectedSongId}
                        onChange={(e) => setSelectedSongId(e.target.value)}
                        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                      >
                        {librarySongs.map((song) => (
                          <option key={song.id} value={song.id}>
                            {song.title} - {song.artistName} ({song.status})
                          </option>
                        ))}
                      </select>
                    </div>
                    <ClipWindowEditor
                      audioUrl={
                        librarySongs.find((song) => song.id === selectedSongId)
                          ?.audioUrl ?? null
                      }
                      durationSeconds={null}
                      minLength={DISCOVER_MIN_CLIP}
                      maxLength={DISCOVER_MAX_CLIP}
                      startSeconds={clipStart}
                      endSeconds={clipEnd}
                      disabled={publishBusy || !selectedSongId}
                      onChange={(s, e) => {
                        setClipStart(s);
                        setClipEnd(e);
                      }}
                    />
                    {publishError && (
                      <p className="text-sm text-destructive">{publishError}</p>
                    )}
                    <Button
                      disabled={publishBusy || !selectedSongId}
                      onClick={async () => {
                        const start = roundHalf(clipStart);
                        const end = roundHalf(clipEnd);
                        if (end <= start) {
                          setPublishError('Clip end must be greater than start.');
                          return;
                        }
                        if (end - start > DISCOVER_MAX_CLIP) {
                          setPublishError(
                            `Clip range must be ${DISCOVER_MAX_CLIP} seconds or less.`,
                          );
                          return;
                        }
                        if (end - start < DISCOVER_MIN_CLIP) {
                          setPublishError(
                            `Clip must be at least ${DISCOVER_MIN_CLIP} seconds.`,
                          );
                          return;
                        }
                        setPublishBusy(true);
                        setPublishError(null);
                        try {
                          await songsApi.publishDiscoverFromLibrary(selectedSongId, {
                            clipStartSeconds: start,
                            clipEndSeconds: end,
                          });
                          setLibraryOpen(false);
                          await loadFeed();
                        } catch (e) {
                          const apiMessage =
                            (e as { response?: { data?: { message?: string | string[] } } })
                              ?.response?.data?.message;
                          const normalizedApiMessage = Array.isArray(apiMessage)
                            ? apiMessage.join(', ')
                            : apiMessage;
                          setPublishError(
                            normalizedApiMessage ||
                              (e instanceof Error
                                ? e.message
                                : 'Failed to publish discover clip'),
                          );
                        } finally {
                          setPublishBusy(false);
                        }
                      }}
                    >
                      {publishBusy ? 'Publishing...' : 'Publish to Discover'}
                    </Button>
                    <Button
                      variant="outline"
                      disabled={publishBusy || !selectedSongId}
                      onClick={async () => {
                        setPublishBusy(true);
                        setPublishError(null);
                        try {
                          await songsApi.unpublishDiscoverFromLibrary(selectedSongId);
                          setLibrarySongs((prev) =>
                            prev.map((song) =>
                              song.id === selectedSongId
                                ? { ...song, discoverEnabled: false }
                                : song,
                            ),
                          );
                        } catch (e) {
                          const apiMessage =
                            (e as { response?: { data?: { message?: string | string[] } } })
                              ?.response?.data?.message;
                          const normalizedApiMessage = Array.isArray(apiMessage)
                            ? apiMessage.join(', ')
                            : apiMessage;
                          setPublishError(
                            normalizedApiMessage ||
                              (e instanceof Error
                                ? e.message
                                : 'Failed to delete discover swipe clip'),
                          );
                        } finally {
                          setPublishBusy(false);
                        }
                      }}
                    >
                      {publishBusy ? 'Working...' : 'Unpublish Discover Clip'}
                    </Button>
                  </>
                )}
              </div>
            </DialogContent>
          </Dialog>
          <Button asChild>
            <Link href="/social/discover/list">Discover library</Link>
          </Button>
        </div>
      </div>

      {error && (
        <Card className="border-destructive/40">
          <CardContent className="pt-4 text-sm text-destructive">{error}</CardContent>
        </Card>
      )}

      {loading ? (
        <div className="flex justify-center py-16">
          <div className="h-12 w-12 animate-spin rounded-full border-b-2 border-primary" />
        </div>
      ) : !currentCard ? (
        <Card>
          <CardContent className="pt-8 pb-8 text-center space-y-3">
            <p className="text-muted-foreground">You&apos;re out of clips in this deck.</p>
            <div className="flex flex-wrap justify-center gap-2">
              <Button
                disabled={forgiveBusy}
                onClick={() => void resetDeck('keep_preferences')}
              >
                Reset deck and save preferences
              </Button>
              <Button
                variant="outline"
                disabled={forgiveBusy}
                onClick={() => void resetDeck('full_reset')}
              >
                Reset deck entirely
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          <div className="relative h-[520px] sm:h-[560px]">
            {cards.slice(0, 3).reverse().map((card, reversedIndex) => {
              const actualIndex = cards.slice(0, 3).length - 1 - reversedIndex;
              const isTop = actualIndex === 0;
              const layerOffset = (cards.slice(0, 3).length - 1 - actualIndex) * 8;
              return (
                <div
                  key={card.songId}
                  className="absolute inset-0"
                  style={{
                    zIndex: isTop ? 20 : 10 - actualIndex,
                    transform: isTop
                      ? undefined
                      : `translateY(${layerOffset}px) scale(${1 - layerOffset / 300})`,
                  }}
                >
                  <Card
                    className="h-full overflow-hidden border-border/80"
                    style={isTop ? dragStyle : undefined}
                    onPointerDown={isTop ? onPointerDown : undefined}
                    onPointerMove={isTop ? onPointerMove : undefined}
                    onPointerUp={isTop ? onPointerUp : undefined}
                    onPointerCancel={isTop ? onPointerUp : undefined}
                  >
                    <CardContent className="p-0 h-full">
                      <div className="relative h-full">
                        {card.backgroundUrl ? (
                          <Image
                            src={card.backgroundUrl}
                            alt={card.title}
                            fill
                            className="object-cover"
                            sizes="(max-width: 768px) 100vw, 720px"
                            unoptimized={card.backgroundUrl.includes('supabase')}
                          />
                        ) : (
                          <div className="absolute inset-0 bg-gradient-to-br from-primary/40 via-black/40 to-black/70" />
                        )}
                        <div className="absolute inset-0 bg-black/45" />
                        <div className="absolute inset-0 p-5 flex flex-col justify-between">
                          <div className="flex justify-between items-start gap-3">
                            <button
                              type="button"
                              className="rounded-full bg-black/55 px-3 py-1 text-xs text-white hover:bg-black/70"
                              onClick={() => void applySwipe('right_like')}
                              disabled={busySwipe || !isTop}
                            >
                              Save
                            </button>
                            <div className="rounded-full bg-black/55 px-3 py-1 text-xs text-white">
                              {card.clipDurationSeconds}s clip
                            </div>
                            <div className="rounded-full bg-black/55 px-3 py-1 text-xs text-white">
                              {card.likeCount} likes
                            </div>
                          </div>

                          <div className="space-y-3 text-white">
                            <div className="flex items-center gap-3">
                              {card.artistAvatarUrl ? (
                                <Image
                                  src={card.artistAvatarUrl}
                                  alt={card.artistDisplayName ?? card.artistName}
                                  width={44}
                                  height={44}
                                  className="rounded-full object-cover"
                                  unoptimized={card.artistAvatarUrl.includes('supabase')}
                                />
                              ) : (
                                <div className="h-11 w-11 rounded-full bg-white/20 flex items-center justify-center text-lg">
                                  🎤
                                </div>
                              )}
                              <div className="min-w-0">
                                <Link
                                  href={`/artist/${card.artistId}`}
                                  className="font-semibold truncate block hover:underline"
                                >
                                  {card.artistDisplayName ?? card.artistName}
                                </Link>
                                <p className="text-xs text-white/80 truncate">
                                  {card.artistHeadline ?? 'Artist'}
                                </p>
                              </div>
                            </div>

                            <div>
                              <p className="text-2xl font-semibold">{card.title}</p>
                              <Link
                                href={`/artist/${card.artistId}`}
                                className="text-sm text-white/80 hover:underline"
                              >
                                {card.artistName}
                              </Link>
                            </div>

                            {isTop ? (
                              <div className="rounded-lg bg-black/55 p-3 space-y-2">
                                <audio
                                  ref={audioRef}
                                  key={card.songId}
                                  src={card.clipUrl}
                                  preload="metadata"
                                  className="hidden"
                                />
                                <div className="flex items-center gap-3">
                                  <button
                                    type="button"
                                    onClick={toggleTopCardPlayback}
                                    className="rounded-full bg-cyan-400 px-3 py-1 text-xs font-medium text-black hover:bg-cyan-300"
                                  >
                                    {audioIsPlaying ? 'Pause' : 'Play'}
                                  </button>
                                  <input
                                    type="range"
                                    min={0}
                                    max={currentCardClipCapSeconds}
                                    step={0.1}
                                    value={Math.min(
                                      audioPositionSeconds,
                                      currentCardClipCapSeconds,
                                    )}
                                    onChange={(event) =>
                                      seekTopCardPlayback(Number(event.target.value))
                                    }
                                    className="w-full accent-cyan-400"
                                  />
                                </div>
                                <div className="flex justify-between text-xs text-white/80">
                                  <span>{formatPlaybackClock(audioPositionSeconds)}</span>
                                  <span>
                                    {formatPlaybackClock(currentCardClipCapSeconds)}
                                  </span>
                                </div>
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                </div>
              );
            })}
          </div>

          <div className="flex items-center justify-center gap-3">
            <Button
              variant="outline"
              disabled={busySwipe || !currentCard}
              onClick={() => void applySwipe('left_skip')}
            >
              Skip Left
            </Button>
            <Button disabled={busySwipe || !currentCard} onClick={() => void applySwipe('right_like')}>
              Like Right
            </Button>
            <Button
              variant="outline"
              disabled={!currentCard}
              onClick={() => void openPlaylistDialog()}
            >
              Add to playlist
            </Button>
          </div>
          <Dialog open={playlistOpen} onOpenChange={setPlaylistOpen}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Add to playlist</DialogTitle>
              </DialogHeader>
              {playlistsLoading ? (
                <p className="text-sm text-muted-foreground">Loading playlists…</p>
              ) : (
                <div className="space-y-3">
                  {playlists.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      No playlists yet. Create one below.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {playlists.map((playlist) => (
                        <Button
                          key={playlist.id}
                          variant="outline"
                          className="w-full justify-between"
                          disabled={playlistBusyId != null}
                          onClick={() => void addCurrentToPlaylist(playlist.id)}
                        >
                          <span className="truncate">{playlist.title}</span>
                          <span className="text-xs text-muted-foreground">
                            {playlistBusyId === playlist.id ? 'Adding…' : 'Add'}
                          </span>
                        </Button>
                      ))}
                    </div>
                  )}
                  <div className="flex gap-2">
                    <Input
                      value={newPlaylistTitle}
                      onChange={(e) => setNewPlaylistTitle(e.target.value)}
                      placeholder="New playlist name"
                    />
                    <Button
                      type="button"
                      disabled={!newPlaylistTitle.trim() || playlistBusyId != null}
                      onClick={() => void createPlaylistAndAdd()}
                    >
                      {playlistBusyId === 'new' ? 'Creating…' : 'Create'}
                    </Button>
                  </div>
                </div>
              )}
            </DialogContent>
          </Dialog>
        </div>
      )}
      <Card className="border-border/80">
        <CardContent className="pt-4 space-y-3">
          <h2 className="text-lg font-semibold text-foreground">Search</h2>
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search artists or catalysts..."
            aria-label="Search artists or catalysts"
          />
        </CardContent>
      </Card>

    </div>
  );
}

