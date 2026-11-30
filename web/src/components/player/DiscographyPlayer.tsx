'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { usePlayback } from '@/components/playback';
import {
  canPlayFullSong,
  toFullPlaybackQueue,
  toSamplePlaybackTrack,
} from '@/lib/discography-playback';
import { ArtworkImage } from '@/components/common/ArtworkImage';

export type DiscographyTrack = {
  id: string;
  title: string;
  artistName: string;
  artistId: string;
  audioUrl: string | null;
  artworkUrl: string | null;
  durationSeconds?: number | null;
  likeCount?: number | null;
  individualListenCount?: number | null;
  liked?: boolean;
  sampleUrl?: string | null;
  priceCents?: number | null;
  forSale?: boolean;
  owned?: boolean;
  streamEntitled?: boolean;
  proRadioEligible?: boolean;
};

function formatPrice(cents?: number | null): string {
  const c = Math.max(0, Math.round(cents ?? 0));
  return `$${(c / 100).toFixed(2)}`;
}

/** Something we can start: a full file, or a 30s sample. */
function playableUrl(t: DiscographyTrack): string | null {
  if (canPlayFullSong(t)) return t.audioUrl ?? t.sampleUrl ?? null;
  return t.sampleUrl ?? null;
}

function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, '0')}`;
}

function formatCount(n?: number | null): string {
  return new Intl.NumberFormat().format(Math.max(0, n ?? 0));
}

type Props = {
  tracks: DiscographyTrack[];
  onToggleLike?: (trackId: string, nextLiked: boolean) => Promise<void> | void;
  onRecordListen?: (trackId: string) => Promise<void> | void;
  onBuy?: (trackId: string) => Promise<void> | void;
  onDownload?: (trackId: string) => Promise<void> | void;
  /**
   * Entitled songs across the artist (albums + singles). Previous/next walks
   * this list. Defaults to [tracks].
   */
  catalog?: DiscographyTrack[];
  /** Fired when a 30s sample starts, so the page can offer Pro without blocking. */
  onSamplePlayed?: (trackId: string) => void;
};

export function DiscographyPlayer({
  tracks,
  onToggleLike,
  onRecordListen,
  onBuy,
  onDownload,
  catalog,
  onSamplePlayed,
}: Props) {
  const { state, actions } = usePlayback();
  const recordedForTrackRef = useRef<Set<string>>(new Set());

  const isDiscographyActive =
    (state.source === 'discography' || state.source === 'proRadio') && !!state.track;
  const activeId = isDiscographyActive ? state.track!.id : null;
  const isPlaying = state.isPlaying;

  const playIndex = useCallback(
    async (index: number, autoPlay = false) => {
      const t = tracks[index];
      if (!t) return;

      if (canPlayFullSong(t)) {
        const catalogQueue = toFullPlaybackQueue(catalog ?? tracks);
        const found = catalogQueue.findIndex((item) => item.id === t.id);
        const queue = found >= 0 ? catalogQueue : toFullPlaybackQueue([t]);
        const start = found >= 0 ? found : 0;
        if (!queue.length) return;
        await actions.playProRadioQueue(queue, start);
        if (autoPlay) await actions.play();
        return;
      }

      const sample = toSamplePlaybackTrack(t);
      if (!sample) {
        return;
      }
      actions.loadTrack(sample, 'discography');
      onSamplePlayed?.(t.id);
      if (autoPlay) await actions.play();
    },
    [actions, catalog, onSamplePlayed, tracks],
  );

  const handleRowPlay = useCallback(
    async (trackId: string) => {
      const idx = tracks.findIndex((t) => t.id === trackId);
      if (idx < 0) return;
      if (activeId === trackId && isPlaying) {
        actions.pause();
        return;
      }
      if (activeId === trackId && !isPlaying) {
        await actions.play();
        return;
      }
      await playIndex(idx, true);
    },
    [activeId, isPlaying, actions, playIndex, tracks],
  );

  // 30s listen recording when playing from discography
  useEffect(() => {
    if (state.source !== 'discography' || !state.track?.id || !onRecordListen) return;
    if (state.currentTime >= 30 && !recordedForTrackRef.current.has(state.track.id)) {
      recordedForTrackRef.current.add(state.track.id);
      onRecordListen(state.track.id);
    }
  }, [state.source, state.track?.id, state.currentTime, onRecordListen]);

  const likeBusyRef = useRef<Set<string>>(new Set());
  const [likeBusyTick, setLikeBusyTick] = useState(0);
  const isLikeBusy = (id: string) => likeBusyRef.current.has(id);

  const toggleLike = useCallback(
    async (t: DiscographyTrack) => {
      if (!onToggleLike) return;
      if (isLikeBusy(t.id)) return;
      likeBusyRef.current.add(t.id);
      setLikeBusyTick((x) => x + 1);
      try {
        await onToggleLike(t.id, !t.liked);
      } finally {
        likeBusyRef.current.delete(t.id);
        setLikeBusyTick((x) => x + 1);
      }
    },
    [onToggleLike],
  );

  return (
    <div className="space-y-4">
      {/* Track list */}
      <div className="rounded-xl border border-border overflow-hidden">
        <div className="px-4 py-3 bg-muted/20 border-b border-border flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="font-semibold">Discography</p>
            <p className="text-xs text-muted-foreground">Unlimited plays. Likes here affect the leaderboard.</p>
          </div>
          <div className="text-xs text-muted-foreground font-mono">{tracks.length} tracks</div>
        </div>

        <ul className="divide-y divide-border">
          {tracks.map((t) => {
            const isActive = t.id === activeId;
            return (
              <li
                key={t.id}
                className={cn(
                  'px-4 py-3 flex items-center gap-3 hover:bg-muted/30 transition-colors',
                  isActive ? 'bg-muted/30' : '',
                )}
              >
                <button
                  type="button"
                  onClick={() => void handleRowPlay(t.id)}
                  disabled={!playableUrl(t)}
                  className="group relative shrink-0 w-10 h-10 rounded-lg overflow-hidden bg-muted/40 border border-border/60 flex items-center justify-center disabled:opacity-50 disabled:cursor-not-allowed"
                  aria-label={
                    isActive && isPlaying
                      ? 'Pause'
                      : canPlayFullSong(t)
                        ? 'Play'
                        : 'Play sample'
                  }
                  title={
                    isActive && isPlaying
                      ? 'Pause'
                      : canPlayFullSong(t)
                        ? 'Play'
                        : 'Play sample'
                  }
                >
                  {t.artworkUrl && (
                    <ArtworkImage
                      src={t.artworkUrl}
                      alt={t.title}
                      className="h-10 w-10 object-cover"
                    />
                  )}
                  {/* Play/pause overlay so the thumbnail clearly reads as a control (visible on touch too) */}
                  <span
                    className={cn(
                      'absolute inset-0 flex items-center justify-center text-white text-base transition-colors',
                      t.artworkUrl
                        ? cn(
                            isActive ? 'bg-black/55' : 'bg-black/30 group-hover:bg-black/55 group-focus-visible:bg-black/55',
                          )
                        : '',
                    )}
                  >
                    {isActive && isPlaying ? '⏸' : '▶'}
                  </span>
                </button>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <p className="font-medium truncate">{t.title}</p>
                    {t.owned ? (
                      <Badge variant="secondary" className="shrink-0">Owned</Badge>
                    ) : canPlayFullSong(t) ? (
                      <Badge variant="secondary" className="shrink-0">Full</Badge>
                    ) : (
                      <Badge variant="outline" className="shrink-0">Sample · 0:30</Badge>
                    )}
                    {isActive && (
                      <Badge variant="secondary" className="shrink-0">
                        {isPlaying ? 'Playing' : 'Paused'}
                      </Badge>
                    )}
                  </div>
                  <Link
                    href={`/artist/${t.artistId}`}
                    className="text-sm text-muted-foreground truncate hover:underline"
                  >
                    {t.artistName}
                  </Link>
                  <p className="text-xs text-muted-foreground truncate">
                    {formatCount(t.individualListenCount)} individual listens · {formatCount(t.likeCount)} likes
                  </p>
                </div>

                <div className="hidden sm:flex items-center gap-2 shrink-0 text-xs text-muted-foreground font-mono">
                  {t.durationSeconds ? formatTime(t.durationSeconds) : '—'}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {t.owned ? (
                    onDownload && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void onDownload(t.id)}
                      >
                        Download
                      </Button>
                    )
                  ) : (
                    t.forSale !== false &&
                    onBuy && (
                      <Button
                        type="button"
                        variant="default"
                        size="sm"
                        onClick={() => void onBuy(t.id)}
                      >
                        Buy {formatPrice(t.priceCents)}
                      </Button>
                    )
                  )}
                  <Button
                    type="button"
                    variant={t.liked ? 'default' : 'outline'}
                    size="sm"
                    disabled={!onToggleLike || isLikeBusy(t.id)}
                    onClick={() => void toggleLike(t)}
                  >
                    {isLikeBusy(t.id) ? '…' : t.liked ? 'Liked' : 'Like'}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

