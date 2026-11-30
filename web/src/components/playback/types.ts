/**
 * Unified playback types for global PlaybackProvider.
 * Single audio session: only one source (radio | discography | refinery | proRadio) plays at a time.
 * Radio soft-pauses when other page media (discover clips, samples, etc.) starts.
 */

export type PlaybackSource = 'radio' | 'discography' | 'refinery' | 'proRadio' | null;

export interface PlaybackTrack {
  id: string;
  title: string;
  artistName: string;
  artistOriginCity?: string | null;
  artistOriginState?: string | null;
  artistId?: string | null;
  /** Radio: station id this track belongs to */
  radioId?: string | null;
  artworkUrl: string | null;
  audioUrl: string;
  durationSeconds: number;
  /** Radio: play id for voting */
  playId?: string | null;
  /**
   * 30s preview. Seeking stays inside that window and the bar shows 0:30
   * instead of the full-song length.
   */
  isSample?: boolean;
  /**
   * Fetched when a queued full track has no URL yet (artist catalog). Stored
   * on the queue item so the next skip does not ask again.
   */
  resolveAudioUrl?: () => Promise<string | null>;
}

export interface PlaybackState {
  source: PlaybackSource;
  track: PlaybackTrack | null;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  isLoading: boolean;
  error: string | null;
  /** Radio: server position for True Radio sync */
  serverPosition: number;
  /** Radio: timestamp when paused (legacy DVR soft pause; unused for the live mute model) */
  pausedAt: number | null;
  /**
   * Radio: listener muted via the pause button. The stream keeps playing and
   * stays synced to the live position — only the audio output is silenced — so
   * unmuting rejoins instantly with no catch-up.
   */
  isMuted: boolean;
  /** Radio: synced to live */
  isLive: boolean;
  /** Pro-Radio: shuffle mode for on-demand queue */
  proRadioShuffle: boolean;
  /** Pro-Radio queue: another track exists after the current one. */
  canSkipNext: boolean;
  /** Pro-Radio queue: another track exists before the current one. */
  canSkipPrevious: boolean;
}

export const initialPlaybackState: PlaybackState = {
  source: null,
  track: null,
  isPlaying: false,
  currentTime: 0,
  duration: 0,
  volume: 1,
  isLoading: false,
  error: null,
  serverPosition: 0,
  pausedAt: null,
  isMuted: false,
  isLive: true,
  proRadioShuffle: false,
  canSkipNext: false,
  canSkipPrevious: false,
};
