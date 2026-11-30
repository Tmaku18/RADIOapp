import type { PlaybackTrack } from '@/components/playback';
import { songsApi } from '@/lib/api';
import { SAMPLE_WINDOW_SECONDS } from '@/lib/playback-seek';

export type PlayableSong = {
  id: string;
  title: string;
  artistName: string;
  artistId: string;
  audioUrl?: string | null;
  artworkUrl?: string | null;
  durationSeconds?: number | null;
  sampleUrl?: string | null;
  owned?: boolean;
  streamEntitled?: boolean;
};

export function canPlayFullSong(song: {
  owned?: boolean;
  streamEntitled?: boolean;
}): boolean {
  return song.owned === true || song.streamEntitled === true;
}

function knownFullUrl(song: PlayableSong): string {
  const full = (song.audioUrl ?? '').trim();
  const sample = (song.sampleUrl ?? '').trim();
  if (!full || full === sample) return '';
  return full;
}

/** Full-song queue. URLs the profile did not sign are fetched on skip. */
export function toFullPlaybackQueue(songs: PlayableSong[]): PlaybackTrack[] {
  return songs.filter(canPlayFullSong).map((song) => {
    const audioUrl = knownFullUrl(song);
    return {
      id: song.id,
      title: song.title,
      artistName: song.artistName,
      artistId: song.artistId,
      artworkUrl: song.artworkUrl ?? null,
      audioUrl,
      durationSeconds: song.durationSeconds ?? 0,
      isSample: false,
      resolveAudioUrl: audioUrl
        ? undefined
        : async () => {
            try {
              const res = await songsApi.getStreamUrl(song.id);
              return res.data?.url?.trim() || null;
            } catch {
              return null;
            }
          },
    };
  });
}

/** 30s preview. Title stays the song title; the player badge says SAMPLE. */
export function toSamplePlaybackTrack(song: PlayableSong): PlaybackTrack | null {
  const audioUrl = (song.sampleUrl ?? '').trim() || (song.audioUrl ?? '').trim();
  if (!audioUrl) return null;
  return {
    id: song.id,
    title: song.title,
    artistName: song.artistName,
    artistId: song.artistId,
    artworkUrl: song.artworkUrl ?? null,
    audioUrl,
    durationSeconds: SAMPLE_WINDOW_SECONDS,
    isSample: true,
  };
}
