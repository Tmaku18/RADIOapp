'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import {
  FastForward,
  Pause,
  Play,
  Rewind,
  SkipBack,
  SkipForward,
  Volume2,
  X,
} from 'lucide-react';
import { ArtworkImage } from '@/components/common/ArtworkImage';
import { usePlaybackOptional } from '@/components/playback/PlaybackProvider';
import type { DimensionPlayerModel } from '@/hooks/useDimensionPlayer';

/**
 * Full now-playing panel for anything that is not live radio. Same controls
 * as the bottom bar — scrub, ±10s, previous/next — with room for the artwork.
 * Samples stay inside their 30s window and offer Pro-Radio instead of a block.
 */
export function ExpandedPlayer({
  player,
  onClose,
}: {
  player: DimensionPlayerModel;
  onClose: () => void;
}) {
  const playback = usePlaybackOptional();
  const isSample = playback?.state.track?.isSample === true;
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const hasTrackQueue = player.canSkipTrackPrevious || player.canSkipTrackNext;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const seekFromClientX = (clientX: number) => {
    const el = trackRef.current;
    if (!el || !player.canSkip) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const percent = Math.min(100, Math.max(0, ((clientX - rect.left) / rect.width) * 100));
    player.seekToProgress(percent);
  };

  return (
    <div
      className="pointer-events-auto fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/75 p-4 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-label="Now playing"
    >
      <button
        type="button"
        className="absolute inset-0 cursor-default"
        aria-label="Close player"
        onClick={onClose}
      />
      <div className="relative z-10 w-full max-w-md rounded-2xl border border-white/10 bg-zinc-950/95 p-5 shadow-2xl">
        <button
          type="button"
          onClick={onClose}
          className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-full bg-white/5 dim-text hover:bg-white/10"
          aria-label="Close"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="mx-auto mb-4 aspect-square w-full max-w-[280px] overflow-hidden rounded-xl border border-cyan-400/30 bg-muted/40">
          <ArtworkImage
            src={player.artworkUrl}
            alt=""
            className="h-full w-full object-cover"
          />
        </div>

        <p className="font-dim-mono text-[10px] tracking-[0.25em] text-cyan-300">
          {isSample ? 'PREVIEW · 30S SAMPLE' : 'FULL SONG'}
        </p>
        <h2 className="mt-1 font-unbounded text-lg font-bold dim-text truncate">
          {player.title}
        </h2>
        <p className="font-dim-mono text-xs dim-text-muted truncate">{player.artist}</p>

        <div className="mt-4 flex items-center gap-3">
          <span className="w-10 text-right font-dim-mono text-[10px] dim-text-subtle">
            {player.elapsedLabel}
          </span>
          <div
            ref={trackRef}
            role="slider"
            aria-label="Seek"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(player.progress)}
            tabIndex={0}
            className="relative flex h-4 flex-1 cursor-pointer touch-none select-none items-center"
            onPointerDown={(event) => {
              if (!player.canSkip) return;
              draggingRef.current = true;
              event.currentTarget.setPointerCapture(event.pointerId);
              seekFromClientX(event.clientX);
            }}
            onPointerMove={(event) => {
              if (draggingRef.current) seekFromClientX(event.clientX);
            }}
            onPointerUp={(event) => {
              draggingRef.current = false;
              event.currentTarget.releasePointerCapture(event.pointerId);
            }}
            onPointerCancel={() => {
              draggingRef.current = false;
            }}
          >
            <div className="relative h-1 w-full overflow-hidden rounded-full dim-progress-track">
              <div
                className="absolute inset-y-0 left-0 bg-gradient-to-r from-cyan-400 to-pink-500"
                style={{ width: `${player.progress}%` }}
              />
            </div>
          </div>
          <span className="w-10 font-dim-mono text-[10px] dim-text-subtle">
            {player.totalLabel}
          </span>
        </div>

        <div className="mt-4 flex items-center justify-center gap-3">
          {hasTrackQueue ? (
            <button
              type="button"
              onClick={player.skipTrackPrevious}
              disabled={!player.canSkipTrackPrevious}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-white/5 dim-text hover:bg-white/10 disabled:opacity-30"
              aria-label="Previous song"
            >
              <SkipBack className="h-5 w-5" />
            </button>
          ) : null}
          {player.canSkip ? (
            <button
              type="button"
              onClick={player.seekPrev}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-white/5 dim-text hover:bg-white/10"
              aria-label="Back 10 seconds"
            >
              <Rewind className="h-5 w-5" />
            </button>
          ) : null}
          <button
            type="button"
            onClick={player.togglePlay}
            disabled={!player.canTransport}
            className="flex h-14 w-14 items-center justify-center rounded-full bg-cyan-400 text-black hover:bg-cyan-300 disabled:opacity-40"
            aria-label={player.isPlaying ? 'Pause' : 'Play'}
          >
            {player.isPlaying ? (
              <Pause className="h-6 w-6" />
            ) : (
              <Play className="ml-0.5 h-6 w-6" />
            )}
          </button>
          {player.canSkip ? (
            <button
              type="button"
              onClick={player.seekNext}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-white/5 dim-text hover:bg-white/10"
              aria-label="Forward 10 seconds"
            >
              <FastForward className="h-5 w-5" />
            </button>
          ) : null}
          {hasTrackQueue ? (
            <button
              type="button"
              onClick={player.skipTrackNext}
              disabled={!player.canSkipTrackNext}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-white/5 dim-text hover:bg-white/10 disabled:opacity-30"
              aria-label="Next song"
            >
              <SkipForward className="h-5 w-5" />
            </button>
          ) : null}
        </div>

        <div className="mt-4 flex items-center gap-2">
          <Volume2 className="h-4 w-4 shrink-0 dim-text-muted" />
          <input
            type="range"
            min={0}
            max={100}
            value={player.volume}
            onChange={(event) => player.setVolume(Number(event.target.value))}
            className="w-full accent-cyan-400"
            aria-label="Volume"
          />
        </div>

        {isSample ? (
          <p className="mt-4 text-center text-sm dim-text-muted">
            This is a 30-second sample.{' '}
            <Link href="/pro-radio" className="text-cyan-300 hover:underline">
              Get Pro-Radio
            </Link>{' '}
            to play the full song.
          </p>
        ) : null}
      </div>
    </div>
  );
}
