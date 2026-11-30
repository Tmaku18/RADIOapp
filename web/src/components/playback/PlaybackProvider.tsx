'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from 'react';
import type Hls from 'hls.js';
import { loadHls } from '@/lib/load-hls';
import type { PlaybackSource, PlaybackState, PlaybackTrack } from './types';
import { initialPlaybackState } from './types';
import { canPlayNativeHls, isIosSafari, isSafari } from '@/lib/browser-audio';
import { resolveRadioResumePosition } from '@/lib/radio-sync';
import { radioApi } from '@/lib/api';
import {
  applyDuckToMain,
  syncOverlayStream,
  teardownOverlayWhep,
  applyOverlayVolume,
  playSoundboardClipOnOverlay,
  type DjBoothEvent,
  type DjOverlayState,
} from '@/lib/dj-booth-listener';
import { resolveTrackArtworkUrl } from '@/lib/media-artwork';
import {
  readRadioUserMuted,
  setLastRadioStationId,
  writeRadioUserMuted,
} from '@/lib/playback-preferences';
import { createSafariFftTap, type SafariFftTap } from '@/lib/safari-fft-tap';
import {
  SAMPLE_WINDOW_SECONDS,
  clampSeekTime,
  finiteMediaDuration,
} from '@/lib/playback-seek';
import {
  ANALYSER_BARS,
  configureMobileAudioElement,
  createAnalyserBarsBuffer,
  disconnectAnalyserSlot,
  dramatizeBars,
  fillIdleBars,
  fillSimulatedBars,
  isMobileWeb,
  isPlaybackNotAllowedError,
  playMediaElement,
  reduceFrequencyBins,
  refreshMediaElementAnalyser,
  shouldAvoidMediaElementSource,
  unlockWebAudioContext,
  updateBassRef,
  type AnalyserSlot,
} from '@/lib/audio-analyser';

type PlaybackActions = {
  /**
   * Load and optionally play a track. Stops any current playback (single session rule).
   * `seekSeconds` joins the listener at the radio's live position (true-radio sync)
   * so every device plays the same song at the same offset.
   */
  loadTrack: (
    track: PlaybackTrack,
    source: PlaybackSource,
    autoPlay?: boolean,
    seekSeconds?: number | null,
  ) => void;
  play: () => Promise<void>;
  pause: () => void;
  togglePlay: () => Promise<void>;
  setVolume: (vol: number) => void;
  seek: (time: number) => void;
  clearError: () => void;
  /** Radio: sync to server position */
  syncToPosition: (positionSeconds: number) => void;
  /** Radio: soft pause (DVR buffer) */
  softPause: (opts?: { remember?: boolean }) => void;
  /** Radio: resume from soft pause */
  softResume: (opts?: { userGesture?: boolean }) => Promise<void>;
  /**
   * Mute live radio while some other sound is audible. Refcounted.
   * Resumes only if this hold is what muted the radio and every hold is released.
   */
  holdForExternalMedia: () => void;
  releaseExternalMedia: () => void;
  /** Radio: jump to live position */
  jumpToLive: (positionSeconds: number) => Promise<void>;
  /** Radio: true if paused > 30s */
  needsJumpToLive: () => boolean;
  /** Stop and clear current track */
  stop: () => void;
  /** Pro-Radio: start or replace the on-demand queue. Resolves once that track is loading. */
  playProRadioQueue: (tracks: PlaybackTrack[], startIndex?: number) => Promise<void>;
  skipNext: () => void;
  skipPrevious: () => void;
  toggleShuffle: () => void;
  addToQueue: (track: PlaybackTrack) => void;
  playNext: (track: PlaybackTrack) => void;
  /** Apply global DJ booth transport + mic overlay from server */
  applyServerBoothState: (opts: {
    transportPaused?: boolean;
    djOverlay?: DjOverlayState | null;
  }) => void;
  handleDjBoothEvent: (event: DjBoothEvent) => void;
};

type PlaybackContextValue = {
  state: PlaybackState;
  actions: PlaybackActions;
  /** Register callback when track ends (e.g. radio fetches next). Called only when source === 'radio'. */
  setOnRadioTrackEnded: (cb: (() => void) | null) => void;
  /** True while a full RadioPlayer surface is mounted (listen page or expanded bar). */
  radioPlayerUiActive: boolean;
  /** Call on mount; returned function unregisters on unmount. */
  registerRadioPlayerUi: () => () => void;
  /**
   * True when the server's reported "current" track is one we already advanced
   * past locally (server hasn't rotated yet). Pollers use this to avoid jumping backward.
   */
  isStaleRadioServerTrack: (trackId: string | null | undefined) => boolean;
  /** Live FFT bar heights (0–255), updated each animation frame. */
  barsRef: MutableRefObject<Uint8Array>;
  /** Smoothed bass energy 0..1 from lowest FFT bins. */
  bassRef: MutableRefObject<number>;
};

const PlaybackContext = createContext<PlaybackContextValue | null>(null);

export function usePlayback() {
  const ctx = useContext(PlaybackContext);
  if (!ctx) {
    throw new Error('usePlayback must be used within PlaybackProvider');
  }
  return ctx;
}

export function usePlaybackOptional() {
  return useContext(PlaybackContext);
}

interface PlaybackProviderProps {
  children: ReactNode;
}

type AudioSlot = 'a' | 'b';

function playbackErrorMessage(error: unknown): string {
  if (isPlaybackNotAllowedError(error)) {
    return 'Tap play to start audio — your browser requires a tap first.';
  }
  return 'Failed to play audio. Tap play to try again.';
}

function applyVolumeToAudio(audio: HTMLAudioElement, vol: number) {
  const v = Math.max(0, Math.min(1, vol));
  if (isIosSafari()) {
    audio.volume = 1;
    audio.muted = v <= 0.001;
  } else {
    audio.volume = v;
    audio.muted = v <= 0.001;
  }
}

export function PlaybackProvider({ children }: PlaybackProviderProps) {
  const LIVE_SYNC_FORWARD_SEEK_THRESHOLD_SEC = 8;
  const LIVE_SYNC_BACKWARD_SEEK_THRESHOLD_SEC = 12;
  const LIVE_SYNC_SEEK_COOLDOWN_MS = 30000;
  const [state, setState] = useState<PlaybackState>(initialPlaybackState);
  // Mirror of the latest state for use inside event handlers (e.g. visibility
  // recovery) without re-subscribing the listener on every state change.
  const stateRef = useRef(state);
  stateRef.current = state;
  const audioPairRef = useRef<{ a: HTMLAudioElement; b: HTMLAudioElement } | null>(null);
  const activeSlotRef = useRef<AudioSlot>('a');
  const hlsBySlotRef = useRef<{ a: Hls | null; b: Hls | null }>({ a: null, b: null });
  const onRadioTrackEndedRef = useRef<(() => void) | null>(null);
  const sourceRef = useRef<PlaybackSource>(null);
  const loadTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const hasRetriedAfterErrorRef = useRef(false);
  const lastSyncSeekAtRef = useRef(0);
  const autoPlayPendingRef = useRef(false);
  const isLoadingTrackRef = useRef(false);
  const pendingSeekRef = useRef<number | null>(null);
  const trackIdRef = useRef<string | null>(null);
  const trackRadioIdRef = useRef<string | null>(null);
  const volumeRef = useRef(1);
  const handoffIncomingSlotRef = useRef<AudioSlot | null>(null);
  // When we advance to the next song before the server rotates, pollers must not
  // revert to the previous track (which would jump the listener backward).
  const recentlyAdvancedFromRef = useRef<{ id: string; at: number } | null>(null);
  const overlayAudioRef = useRef<HTMLAudioElement | null>(null);
  const overlayHlsRef = useRef<Hls | null>(null);
  const djOverlayRef = useRef<DjOverlayState | null>(null);
  const globalTransportPausedRef = useRef(false);
  // True when the listener muted the radio via the pause button. The stream
  // keeps playing/advancing and stays synced to live; only output is silenced.
  const mutedByUserRef = useRef(false);
  // Page media (clips, recorded takes, story video) that is currently audible.
  // `new Audio()` is not in the document, so those callers use the hold API.
  const externalPlayingRef = useRef<Set<HTMLMediaElement>>(new Set());
  const externalHoldCountRef = useRef(0);
  const mutedForExternalRef = useRef(false);
  const holdForExternalMediaRef = useRef<() => void>(() => {});
  const releaseExternalMediaRef = useRef<() => void>(() => {});
  const radioPlayerUiCountRef = useRef(0);
  const [radioPlayerUiActive, setRadioPlayerUiActive] = useState(false);
  const endedAdvanceTrackIdRef = useRef<string | null>(null);
  const proRadioQueueRef = useRef<PlaybackTrack[]>([]);
  const proRadioIndexRef = useRef(-1);
  const proRadioShuffleRef = useRef(false);
  // Bumped on every queue load so a slow stream-url fetch cannot start after
  // the listener has already skipped or left Pro-Radio.
  const proRadioPlayGenRef = useRef(0);
  const advanceProRadioRef = useRef<(delta: number) => void>(() => undefined);
  const barsRef = useRef(createAnalyserBarsBuffer(ANALYSER_BARS));
  const bassRef = useRef(0);
  const rawAnalyserDataRef = useRef(new Uint8Array(ANALYSER_BARS * 4));
  const analyserZeroFramesRef = useRef(0);
  const analyserCtxRef = useRef<AudioContext | null>(null);
  const analyserSlotsRef = useRef<{ a: AnalyserSlot; b: AnalyserSlot }>({
    a: {},
    b: {},
  });
  // Desktop-Safari-only real-FFT tap (muted second element). See safari-fft-tap.
  const safariFftTapRef = useRef<SafariFftTap | null>(null);
  const useSafariFftTapRef = useRef(false);
  const playAudioRef = useRef<(audio: HTMLAudioElement) => Promise<void>>(() =>
    Promise.resolve(),
  );
  playAudioRef.current = (audio) => playMediaElement(audio, analyserCtxRef);

  const playAudio = useCallback((audio: HTMLAudioElement) => playAudioRef.current(audio), []);

  const notifyUserPlaybackGesture = useCallback(() => {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent('radio:user-playback-gesture'));
  }, []);

  const registerRadioPlayerUi = useCallback(() => {
    radioPlayerUiCountRef.current += 1;
    setRadioPlayerUiActive(true);
    return () => {
      radioPlayerUiCountRef.current = Math.max(0, radioPlayerUiCountRef.current - 1);
      setRadioPlayerUiActive(radioPlayerUiCountRef.current > 0);
    };
  }, []);

  const getActiveAudio = useCallback(() => {
    const pair = audioPairRef.current;
    if (!pair) return null;
    return pair[activeSlotRef.current];
  }, []);

  const getInactiveAudio = useCallback(() => {
    const pair = audioPairRef.current;
    if (!pair) return null;
    return activeSlotRef.current === 'a' ? pair.b : pair.a;
  }, []);

  const getOverlayController = useCallback(() => {
    const overlay = overlayAudioRef.current;
    if (!overlay) return null;
    return {
      overlayAudio: overlay,
      hlsRef: overlayHlsRef,
      userVolume: volumeRef.current,
      duckVolume: djOverlayRef.current?.duckVolume ?? 0.25,
      micActive: !!djOverlayRef.current?.active,
    };
  }, []);

  const refreshMainVolume = useCallback(() => {
    const main = getActiveAudio();
    const ctrl = getOverlayController();
    if (mutedByUserRef.current || stateRef.current.pausedAt != null) {
      if (main) {
        main.volume = 0;
        main.muted = true;
      }
      const inactive = getInactiveAudio();
      if (inactive) {
        inactive.volume = 0;
        inactive.muted = true;
      }
      return;
    }
    if (main && ctrl) applyDuckToMain(main, volumeRef.current, ctrl);
    else if (main) applyVolumeToAudio(main, volumeRef.current);
    if (ctrl) applyOverlayVolume(ctrl, ctrl.micActive);
  }, [getActiveAudio, getInactiveAudio, getOverlayController]);

  const applyServerBoothState = useCallback(
    (opts: { transportPaused?: boolean; djOverlay?: DjOverlayState | null }) => {
      // A user mute keeps the stream live (we just silence output), so admin
      // transport changes should still drive playback while muted. Only a
      // legacy hard pause (pausedAt) blocks an admin-initiated resume.
      const hardPaused = stateRef.current.pausedAt != null;
      const userSoftPaused = hardPaused || mutedByUserRef.current;

      if (typeof opts.transportPaused === 'boolean') {
        globalTransportPausedRef.current = opts.transportPaused;
        const pair = audioPairRef.current;
        if (opts.transportPaused) {
          pair?.a.pause();
          pair?.b.pause();
          setState((s) => ({ ...s, isPlaying: false }));
        } else if (
          sourceRef.current === 'radio' &&
          !hardPaused &&
          stateRef.current.isPlaying
        ) {
          // Admin lifted a global transport pause — do not resume when the
          // listener hard-paused or is not playing. If the listener has muted,
          // keep the stream live but silent.
          const main = getActiveAudio();
          if (main && main.paused) {
            void playAudio(main).catch(() => undefined);
            if (mutedByUserRef.current) refreshMainVolume();
            setState((s) => ({ ...s, isPlaying: true }));
          }
        }
      }
      if (opts.djOverlay !== undefined) {
        djOverlayRef.current = opts.djOverlay;
        const ctrl = getOverlayController();
        if (userSoftPaused) {
          const overlay = overlayAudioRef.current;
          overlay?.pause();
          if (overlay) {
            overlay.volume = 0;
            overlay.muted = true;
          }
          refreshMainVolume();
          return;
        }
        if (ctrl) {
          syncOverlayStream(ctrl, opts.djOverlay, true);
        }
        refreshMainVolume();
      }
    },
    [getActiveAudio, getOverlayController, playAudio, refreshMainVolume],
  );

  const handleDjBoothEvent = useCallback(
    (event: DjBoothEvent) => {
      if (event.type === 'transport_pause') {
        applyServerBoothState({ transportPaused: true });
      } else if (event.type === 'transport_play') {
        applyServerBoothState({ transportPaused: false });
      } else if (event.type === 'mic_on') {
        applyServerBoothState({
          djOverlay: {
            active: true,
            hlsUrl: event.hlsUrl ?? djOverlayRef.current?.hlsUrl ?? null,
            whepUrl: event.whepUrl ?? djOverlayRef.current?.whepUrl ?? null,
            duckVolume: event.duckVolume,
          },
        });
      } else if (event.type === 'mic_off') {
        applyServerBoothState({
          djOverlay: {
            active: false,
            hlsUrl: djOverlayRef.current?.hlsUrl ?? null,
            whepUrl: djOverlayRef.current?.whepUrl ?? null,
            duckVolume: djOverlayRef.current?.duckVolume ?? 0.25,
          },
        });
      } else if (event.type === 'duck_volume') {
        if (djOverlayRef.current) {
          djOverlayRef.current.duckVolume = event.duckVolume;
          refreshMainVolume();
        }
      } else if (event.type === 'soundboard_play') {
        const ctrl = getOverlayController();
        const main = getActiveAudio();
        if (ctrl) {
          void playSoundboardClipOnOverlay(
            ctrl,
            event.clipUrl,
            event.durationSeconds,
            main,
            volumeRef.current,
          );
        }
      }
    },
    [applyServerBoothState, getActiveAudio, getOverlayController, refreshMainVolume],
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const overlay = new Audio();
    configureMobileAudioElement(overlay);
    overlayAudioRef.current = overlay;
    return () => {
      overlay.pause();
      teardownOverlayWhep(overlay);
      if (overlayHlsRef.current) {
        overlayHlsRef.current.destroy();
        overlayHlsRef.current = null;
      }
      overlayAudioRef.current = null;
    };
  }, []);

  const getInactiveSlot = useCallback((): AudioSlot => {
    return activeSlotRef.current === 'a' ? 'b' : 'a';
  }, []);

  const destroyHlsForSlot = useCallback((slot: AudioSlot) => {
    const hls = hlsBySlotRef.current[slot];
    if (hls) {
      hls.destroy();
      hlsBySlotRef.current[slot] = null;
    }
  }, []);

  const clearAudioSlot = useCallback(
    (slot: AudioSlot) => {
      const pair = audioPairRef.current;
      if (!pair) return;
      const audio = pair[slot];
      audio.pause();
      destroyHlsForSlot(slot);
      audio.removeAttribute('src');
      audio.load();
    },
    [destroyHlsForSlot],
  );

  const resetHandoffState = useCallback(() => {
    handoffIncomingSlotRef.current = null;
  }, []);

  useEffect(() => {
    sourceRef.current = state.source;
  }, [state.source]);

  useEffect(() => {
    volumeRef.current = state.volume;
  }, [state.volume]);

  useEffect(() => {
    trackIdRef.current = state.track?.id ?? null;
  }, [state.track?.id]);

  useEffect(() => {
    trackRadioIdRef.current = state.track?.radioId ?? null;
    if (state.source === 'radio' && state.track?.radioId?.trim()) {
      setLastRadioStationId(state.track.radioId);
    }
  }, [state.source, state.track?.radioId]);

  // Mute live radio while any other in-page media is audible, then resume only
  // if this hold was what muted it. Detached `new Audio()` players call the
  // hold API themselves — their play events never reach the document.
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const shouldIgnore = (target: EventTarget | null) => {
      if (!(target instanceof HTMLMediaElement)) return true;
      if (target.dataset.networxSilent === '1') return true;
      const pair = audioPairRef.current;
      if (pair && (target === pair.a || target === pair.b)) return true;
      if (overlayAudioRef.current && target === overlayAudioRef.current) return true;
      return false;
    };

    const isAudible = (el: HTMLMediaElement) =>
      !el.muted && el.volume > 0.001 && !el.paused && !el.ended;

    const track = (el: HTMLMediaElement) => {
      if (externalPlayingRef.current.has(el)) return;
      externalPlayingRef.current.add(el);
      holdForExternalMediaRef.current();
    };

    const untrack = (el: HTMLMediaElement) => {
      if (!externalPlayingRef.current.has(el)) return;
      externalPlayingRef.current.delete(el);
      releaseExternalMediaRef.current();
    };

    const onPlay = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLMediaElement) || shouldIgnore(target)) return;
      if (!isAudible(target)) return;
      track(target);
    };

    const onStop = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLMediaElement) || shouldIgnore(target)) return;
      untrack(target);
    };

    const onVolume = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLMediaElement) || shouldIgnore(target)) return;
      if (isAudible(target)) track(target);
      else untrack(target);
    };

    document.addEventListener('play', onPlay, true);
    document.addEventListener('pause', onStop, true);
    document.addEventListener('ended', onStop, true);
    document.addEventListener('volumechange', onVolume, true);
    return () => {
      document.removeEventListener('play', onPlay, true);
      document.removeEventListener('pause', onStop, true);
      document.removeEventListener('ended', onStop, true);
      document.removeEventListener('volumechange', onVolume, true);
    };
  }, []);

  const setOnRadioTrackEnded = useCallback((cb: (() => void) | null) => {
    onRadioTrackEndedRef.current = cb;
  }, []);

  // True if `serverTrackId` is a song we just advanced away from within the
  // last few seconds. Pollers use this to avoid reverting to the server's
  // not-yet-rotated "current" track and jumping the listener backward.
  const isStaleRadioServerTrack = useCallback(
    (serverTrackId: string | null | undefined) => {
      if (!serverTrackId) return false;
      const adv = recentlyAdvancedFromRef.current;
      if (!adv || adv.id !== serverTrackId) return false;
      return Date.now() - adv.at < 12000;
    },
    [],
  );

  const attachSourceToSlot = useCallback(
    (
      slot: AudioSlot,
      url: string,
      seekSeconds: number | null,
      autoPlay: boolean,
      source: PlaybackSource,
    ) => {
      const pair = audioPairRef.current;
      if (!pair) return;
      const audio = pair[slot];

      // Safari/mobile can fail to play when crossOrigin=anonymous is set without
      // a matching CDN CORS header, so only set it on Chromium/Firefox desktop.
      if (!isMobileWeb() && !isSafari()) {
        audio.crossOrigin = 'anonymous';
      } else {
        audio.removeAttribute('crossorigin');
      }
      disconnectAnalyserSlot(analyserSlotsRef.current[slot]);

      // Desktop Safari: point the muted analysis element at the same track so
      // its real FFT stays in sync. Never touches the audible primary element.
      if (useSafariFftTapRef.current) {
        if (!safariFftTapRef.current) {
          safariFftTapRef.current = createSafariFftTap(analyserCtxRef);
        }
        safariFftTapRef.current.ensureUrl(url);
      }

      destroyHlsForSlot(slot);
      audio.removeAttribute('src');
      audio.load();
      applyVolumeToAudio(audio, slot === activeSlotRef.current ? volumeRef.current : 0);

      const onReady = () => {
        if (seekSeconds !== null && seekSeconds > 0) {
          audio.currentTime = seekSeconds;
        }
        // Muted = stay live but silent: keep the stream playing so it never
        // drifts off the live position; just silence the output.
        if (mutedByUserRef.current) {
          audio.volume = 0;
          audio.muted = true;
          void playAudio(audio).catch(() => {});
          return;
        }
        if (stateRef.current.pausedAt != null) {
          audio.volume = 0;
          audio.muted = true;
          return;
        }
        if (autoPlay) {
          void playAudio(audio).catch((err) => {
            if (mutedByUserRef.current) return;
            setState((s) => ({
              ...s,
              isPlaying: false,
              error: playbackErrorMessage(err),
            }));
          });
        }
      };

      if (url.includes('.m3u8')) {
        // Prefer Apple native HLS on Safari; hls.js MSE is flaky there.
        if (canPlayNativeHls(audio)) {
          audio.src = url;
          audio.addEventListener('canplay', onReady, { once: true });
        } else {
          void loadHls()
            .then((Hls) => {
              if (!Hls.isSupported()) {
                setState((s) => ({
                  ...s,
                  error: 'HLS not supported',
                  isLoading: false,
                }));
                return;
              }
              const hls = new Hls({
                enableWorker: true,
                lowLatencyMode: true,
                xhrSetup: (xhr) => {
                  xhr.withCredentials = false;
                },
              });
              hls.loadSource(url);
              hls.attachMedia(audio);
              hls.on(Hls.Events.MANIFEST_PARSED, onReady);
              hls.on(Hls.Events.ERROR, (_, data) => {
                if (data.fatal) {
                  setState((s) => ({
                    ...s,
                    error: 'Stream error',
                    isLoading: false,
                  }));
                  if (source === 'radio' && onRadioTrackEndedRef.current) {
                    onRadioTrackEndedRef.current();
                  }
                }
              });
              hlsBySlotRef.current[slot] = hls;
            })
            .catch(() => {
              setState((s) => ({
                ...s,
                error: 'HLS not supported',
                isLoading: false,
              }));
            });
        }
      } else {
        audio.src = url;
        if (autoPlay || mutedByUserRef.current) {
          audio.addEventListener(
            'canplay',
            () => {
              if (seekSeconds !== null && seekSeconds > 0) {
                audio.currentTime = seekSeconds;
              }
              // Stay live but silent while muted.
              if (mutedByUserRef.current) {
                audio.volume = 0;
                audio.muted = true;
              }
              void playAudio(audio).catch((err) => {
                if (mutedByUserRef.current) return;
                setState((s) => ({
                  ...s,
                  isPlaying: false,
                  error: playbackErrorMessage(err),
                }));
              });
            },
            { once: true },
          );
        } else if (seekSeconds !== null && seekSeconds > 0) {
          audio.addEventListener(
            'canplay',
            () => {
              audio.currentTime = seekSeconds;
            },
            { once: true },
          );
        }
      }
    },
    [destroyHlsForSlot, playAudio],
  );

  // Dual audio elements and event wiring
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const wireAudio = (audio: HTMLAudioElement, slot: AudioSlot) => {
      applyVolumeToAudio(audio, slot === activeSlotRef.current ? volumeRef.current : 0);

      const onTimeUpdate = () => {
        if (activeSlotRef.current !== slot) return;
        const track = stateRef.current.track;
        if (track?.isSample && audio.currentTime >= SAMPLE_WINDOW_SECONDS) {
          audio.pause();
          try {
            audio.currentTime = SAMPLE_WINDOW_SECONDS;
          } catch {
            /* ignore seek before the sample is seekable */
          }
          setState((s) => ({
            ...s,
            currentTime: SAMPLE_WINDOW_SECONDS,
            isPlaying: false,
          }));
          return;
        }
        setState((s) => ({ ...s, currentTime: audio.currentTime || 0 }));
      };
      const onDurationChange = () => {
        if (activeSlotRef.current !== slot) return;
        const track = stateRef.current.track;
        const duration = finiteMediaDuration(
          audio.duration,
          track?.durationSeconds ?? 0,
          track?.isSample,
        );
        setState((s) => ({ ...s, duration }));
      };
      const onPlay = () => {
        if (activeSlotRef.current !== slot && handoffIncomingSlotRef.current !== slot) return;
        endedAdvanceTrackIdRef.current = null;
        // Legacy hard pause: keep it stopped.
        if (stateRef.current.pausedAt != null) {
          audio.pause();
          audio.volume = 0;
          audio.muted = true;
          setState((s) => ({ ...s, isPlaying: false }));
          return;
        }
        // Muted: stream stays live, just silence output (don't pause).
        if (mutedByUserRef.current) {
          audio.volume = 0;
          audio.muted = true;
        }
        // Playback recovered — clear any stale "Failed to load audio" banner.
        setState((s) => ({ ...s, isPlaying: true, error: null }));
        refreshMediaElementAnalyser(
          audio,
          analyserSlotsRef.current[slot],
          analyserCtxRef,
          ANALYSER_BARS * 4,
        );
      };
      const onPlaying = () => {
        if (activeSlotRef.current !== slot && handoffIncomingSlotRef.current !== slot) return;
        analyserZeroFramesRef.current = 0;
        refreshMediaElementAnalyser(
          audio,
          analyserSlotsRef.current[slot],
          analyserCtxRef,
          ANALYSER_BARS * 4,
        );
      };
      const onPause = () => {
        if (
          (activeSlotRef.current !== slot &&
            handoffIncomingSlotRef.current !== slot) ||
          (isLoadingTrackRef.current && handoffIncomingSlotRef.current === null)
        ) {
          return;
        }
        // A finished track fires 'pause' (ended => paused). Calling play() on an
        // ended element seeks it back to 0 and replays it — this is the "song
        // repeats for a couple seconds before switching" bug in backgrounded
        // mobile tabs. Never resume an ended element; advance to the next track.
        if (audio.ended) {
          if (sourceRef.current === 'radio') {
            onRadioTrackEndedRef.current?.();
          }
          return;
        }
        // Browsers often pause <audio> in background tabs even though the listener
        // did not tap pause. For live radio, keep playback intent so refocus recovery
        // can resume (and muted listeners still need the stream advancing silently).
        if (
          sourceRef.current === 'radio' &&
          stateRef.current.pausedAt == null &&
          !globalTransportPausedRef.current
        ) {
          if (
            typeof document !== 'undefined' &&
            document.hidden &&
            !mutedByUserRef.current
          ) {
            void playAudioRef.current(audio).catch(() => undefined);
          }
          return;
        }
        setState((s) => ({ ...s, isPlaying: false }));
      };
      const clearLoadTimeout = () => {
        if (loadTimeoutRef.current) {
          clearTimeout(loadTimeoutRef.current);
          loadTimeoutRef.current = null;
        }
      };
      const onLoadStart = () => {
        if (activeSlotRef.current !== slot && handoffIncomingSlotRef.current !== slot) return;
        clearLoadTimeout();
        setState((s) => ({ ...s, isLoading: true }));
        loadTimeoutRef.current = setTimeout(() => {
          // Background tabs throttle/suspend audio loading, so canplay can be
          // delayed well past the timeout even on a healthy connection. Skipping
          // here doesn't help (the next track is throttled too) and just churns
          // out "taking too long" skips. Only enforce the skip when visible;
          // background recovery is handled on visibilitychange / the maintainer.
          if (typeof document !== 'undefined' && document.hidden) {
            return;
          }
          setState((s) => ({
            ...s,
            isLoading: false,
            error:
              s.error ?? 'Audio is taking too long to load. Skipping to next track…',
          }));
          if (sourceRef.current === 'radio' && onRadioTrackEndedRef.current) {
            onRadioTrackEndedRef.current();
          }
          // Mobile networks need more headroom, especially when joining a song
          // mid-way (the browser must buffer from the live offset before it can
          // play). 12s skipped good songs too eagerly; 20s is far more tolerant.
        }, 20000);
      };
      const onCanPlay = () => {
        if (activeSlotRef.current !== slot && handoffIncomingSlotRef.current !== slot) return;
        clearLoadTimeout();
        isLoadingTrackRef.current = false;
        const seekTo = pendingSeekRef.current;
        if (seekTo !== null && seekTo > 0 && activeSlotRef.current === slot) {
          pendingSeekRef.current = null;
          audio.currentTime = seekTo;
        }
        // Source loaded successfully — clear any stale error from a prior blip.
        setState((s) => ({ ...s, isLoading: false, error: null }));
        if (activeSlotRef.current === slot || handoffIncomingSlotRef.current === slot) {
          refreshMediaElementAnalyser(
            audio,
            analyserSlotsRef.current[slot],
            analyserCtxRef,
            ANALYSER_BARS * 4,
          );
        }
        if (mutedByUserRef.current && activeSlotRef.current === slot) {
          // Stay live but silent — keep the stream advancing while muted.
          autoPlayPendingRef.current = false;
          audio.volume = 0;
          audio.muted = true;
          void playAudio(audio).catch(() => {});
          return;
        }
        if (autoPlayPendingRef.current && activeSlotRef.current === slot) {
          autoPlayPendingRef.current = false;
          if (stateRef.current.pausedAt != null) {
            audio.volume = 0;
            audio.muted = true;
            return;
          }
          void playAudio(audio).catch((err) => {
            if (mutedByUserRef.current) return;
            setState((s) => ({
              ...s,
              isPlaying: false,
              error: playbackErrorMessage(err),
            }));
          });
        }
      };
      const onError = () => {
        if (activeSlotRef.current !== slot && handoffIncomingSlotRef.current !== slot) return;
        clearLoadTimeout();
        isLoadingTrackRef.current = false;
        autoPlayPendingRef.current = false;
        const mediaError = audio.error;
        const isUnsupported =
          mediaError?.code === 4 || mediaError?.message?.includes('supported source');

        // Radio: transient mobile-network blips (MEDIA_ERR_NETWORK / decode)
        // are common and recover on a reload. Retry the SAME source once before
        // surfacing an error or skipping — otherwise flaky mobile connections
        // produce a stream of "Failed to load audio" banners and skip good songs.
        if (sourceRef.current === 'radio') {
          if (!hasRetriedAfterErrorRef.current) {
            hasRetriedAfterErrorRef.current = true;
            try {
              audio.load();
              const resumePos = stateRef.current.serverPosition || 0;
              const onRetryReady = () => {
                if (resumePos > 0) {
                  try { audio.currentTime = resumePos; } catch {}
                }
                if (mutedByUserRef.current) {
                  audio.volume = 0;
                  audio.muted = true;
                }
                void playAudio(audio).catch(() => onRadioTrackEndedRef.current?.());
              };
              audio.addEventListener('canplay', onRetryReady, { once: true });
            } catch {
              onRadioTrackEndedRef.current?.();
            }
            // Don't flash an error while the retry is in flight.
            return;
          }
          // Retry already failed — surface a transient message and advance.
          setState((s) => ({
            ...s,
            error: isUnsupported ? 'Audio source not available.' : 'Failed to load audio',
            isLoading: false,
          }));
          onRadioTrackEndedRef.current?.();
          return;
        }

        setState((s) => ({
          ...s,
          error: isUnsupported ? 'Audio source not available.' : 'Failed to load audio',
          isLoading: false,
        }));
      };
      const onEnded = () => {
        if (handoffIncomingSlotRef.current !== null) return;
        if (
          sourceRef.current === 'proRadio' &&
          activeSlotRef.current === slot
        ) {
          advanceProRadioRef.current(1);
          return;
        }
        if (sourceRef.current === 'radio' && activeSlotRef.current === slot && onRadioTrackEndedRef.current) {
          onRadioTrackEndedRef.current();
        }
      };

      audio.addEventListener('timeupdate', onTimeUpdate);
      audio.addEventListener('durationchange', onDurationChange);
      audio.addEventListener('play', onPlay);
      audio.addEventListener('playing', onPlaying);
      audio.addEventListener('pause', onPause);
      audio.addEventListener('loadstart', onLoadStart);
      audio.addEventListener('canplay', onCanPlay);
      audio.addEventListener('error', onError);
      audio.addEventListener('ended', onEnded);

      return () => {
        clearLoadTimeout();
        audio.removeEventListener('timeupdate', onTimeUpdate);
        audio.removeEventListener('durationchange', onDurationChange);
        audio.removeEventListener('play', onPlay);
        audio.removeEventListener('playing', onPlaying);
        audio.removeEventListener('pause', onPause);
        audio.removeEventListener('loadstart', onLoadStart);
        audio.removeEventListener('canplay', onCanPlay);
        audio.removeEventListener('error', onError);
        audio.removeEventListener('ended', onEnded);
      };
    };

    const audioA = new Audio();
    const audioB = new Audio();
    configureMobileAudioElement(audioA);
    configureMobileAudioElement(audioB);
    audioPairRef.current = { a: audioA, b: audioB };
    const cleanupA = wireAudio(audioA, 'a');
    const cleanupB = wireAudio(audioB, 'b');

    return () => {
      resetHandoffState();
      cleanupA?.();
      cleanupB?.();
      audioA.pause();
      audioB.pause();
      audioPairRef.current = null;
      destroyHlsForSlot('a');
      destroyHlsForSlot('b');
      disconnectAnalyserSlot(analyserSlotsRef.current.a);
      disconnectAnalyserSlot(analyserSlotsRef.current.b);
      try {
        analyserCtxRef.current?.close?.();
      } catch {
        /* ignore */
      }
      analyserCtxRef.current = null;
    };
  }, [resetHandoffState, destroyHlsForSlot]);

  // Unlock Web Audio on first touch — iOS routes playback through AudioContext
  // (MediaElementSource) and stays silent until the context is resumed.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const unlock = () => {
      void unlockWebAudioContext(analyserCtxRef);
      // Desktop Safari: this gesture is our only chance to create+resume the
      // context and start the muted analysis element for real FFT.
      if (useSafariFftTapRef.current) {
        if (!safariFftTapRef.current) {
          safariFftTapRef.current = createSafariFftTap(analyserCtxRef);
        }
        safariFftTapRef.current.prime();
      }
    };
    const opts: AddEventListenerOptions = { passive: true, capture: true };
    document.addEventListener('touchstart', unlock, opts);
    document.addEventListener('touchend', unlock, opts);
    document.addEventListener('pointerdown', unlock, opts);
    document.addEventListener('click', unlock, opts);
    return () => {
      document.removeEventListener('touchstart', unlock, opts);
      document.removeEventListener('touchend', unlock, opts);
      document.removeEventListener('pointerdown', unlock, opts);
      document.removeEventListener('click', unlock, opts);
    };
  }, []);

  // FFT visualizer loop — samples active audio slot or idle motion when paused
  useEffect(() => {
    // Desktop Safari can't tap the primary element without breaking playback, so
    // use a muted second element for a real FFT. iOS/mobile stay on simulated bars.
    useSafariFftTapRef.current = isSafari() && !isMobileWeb();
    if (useSafariFftTapRef.current && !safariFftTapRef.current) {
      safariFftTapRef.current = createSafariFftTap(analyserCtxRef);
    }

    let raf = 0;
    const tick = () => {
      const slot = activeSlotRef.current;
      const slotState = analyserSlotsRef.current[slot];
      let an = slotState?.analyser;
      const activeAudio = audioPairRef.current?.[slot];
      // When audio is routed through the AudioContext (element-source FFT), a
      // suspended context means silence. Keep it resumed while a tap is active.
      if (slotState?.usesElementSource && analyserCtxRef.current?.state === 'suspended') {
        void unlockWebAudioContext(analyserCtxRef);
      }
      const streamActive =
        stateRef.current.isPlaying &&
        !stateRef.current.pausedAt &&
        !globalTransportPausedRef.current;
      const elementPlaying =
        !!activeAudio &&
        !activeAudio.paused &&
        !activeAudio.ended &&
        activeAudio.readyState >= 2;
      const playing = streamActive && elementPlaying;

      // Desktop Safari: drive the muted second element and read its real FFT.
      if (useSafariFftTapRef.current) {
        const tap = safariFftTapRef.current;
        if (tap) {
          tap.sync(activeAudio ?? null, playing);
          const tapAnalyser = tap.analyser();
          if (tapAnalyser) an = tapAnalyser;
        }
      }

      if (an && playing) {
        if (rawAnalyserDataRef.current.length !== an.frequencyBinCount) {
          rawAnalyserDataRef.current = new Uint8Array(an.frequencyBinCount);
        }
        an.getByteFrequencyData(rawAnalyserDataRef.current as Uint8Array<ArrayBuffer>);
        reduceFrequencyBins(rawAnalyserDataRef.current, barsRef.current);
        dramatizeBars(barsRef.current);

        let peak = 0;
        for (let i = 0; i < barsRef.current.length; i++) {
          if (barsRef.current[i] > peak) peak = barsRef.current[i];
        }
        if (peak === 0) {
          analyserZeroFramesRef.current += 1;
          // Dead FFT tap: keep the equalizer alive with simulated bars while we
          // attempt a one-shot element-source recovery on desktop (incl. Safari).
          if (analyserZeroFramesRef.current >= 30) {
            fillSimulatedBars(barsRef.current, performance.now() / 1000);
          }
          if (
            analyserZeroFramesRef.current === 90 &&
            activeAudio &&
            slotState &&
            !shouldAvoidMediaElementSource()
          ) {
            refreshMediaElementAnalyser(
              activeAudio,
              slotState,
              analyserCtxRef,
              ANALYSER_BARS * 4,
              {
                preferElementSource: slotState.usesElementSource !== true,
              },
            );
          }
          // Safari/mobile: drop a silent tap so we stay on the simulated path.
          if (
            analyserZeroFramesRef.current === 120 &&
            shouldAvoidMediaElementSource()
          ) {
            disconnectAnalyserSlot(analyserSlotsRef.current[slot]);
          }
        } else {
          analyserZeroFramesRef.current = 0;
        }
      } else if (playing) {
        // No real FFT tap (Safari / mobile / suspended ctx): show a music-like
        // simulated spectrum so the visualizer reacts while audio plays.
        analyserZeroFramesRef.current = 0;
        fillSimulatedBars(barsRef.current, performance.now() / 1000);
      } else {
        analyserZeroFramesRef.current = 0;
        fillIdleBars(barsRef.current, performance.now() / 1000);
      }
      updateBassRef(barsRef.current, bassRef);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      safariFftTapRef.current?.destroy();
      safariFftTapRef.current = null;
    };
  }, []);

  const proRadioNav = () => {
    const queue = proRadioQueueRef.current;
    const index = proRadioIndexRef.current;
    return {
      canSkipNext: queue.length > 0 && index >= 0 && index < queue.length - 1,
      canSkipPrevious: index > 0,
    };
  };

  const loadTrackImmediate = useCallback(
    (
      track: PlaybackTrack,
      source: PlaybackSource,
      autoPlay: boolean,
      seekSeconds: number | null,
    ) => {
      const url = typeof track.audioUrl === 'string' ? track.audioUrl.trim() : '';
      if (!url) return;

      resetHandoffState();
      const activeSlot = activeSlotRef.current;
      clearAudioSlot(getInactiveSlot());

      hasRetriedAfterErrorRef.current = false;
      autoPlayPendingRef.current = autoPlay;
      isLoadingTrackRef.current = true;
      pendingSeekRef.current = seekSeconds;

      setState((s) => ({
        ...s,
        source,
        track,
        currentTime: seekSeconds ?? 0,
        duration: finiteMediaDuration(
          0,
          track.durationSeconds || 0,
          track.isSample,
        ),
        isLoading: true,
        error: null,
        serverPosition: seekSeconds ?? 0,
        pausedAt: autoPlay ? null : s.pausedAt,
        isLive: autoPlay || s.pausedAt == null,
        isPlaying: autoPlay && s.pausedAt == null,
        isMuted: mutedByUserRef.current,
        ...(source === 'proRadio'
          ? proRadioNav()
          : { canSkipNext: false, canSkipPrevious: false }),
      }));

      attachSourceToSlot(activeSlot, url, seekSeconds, autoPlay, source);
    },
    [attachSourceToSlot, resetHandoffState, clearAudioSlot, getInactiveSlot],
  );

  /**
   * Hidden tabs: reloading the active element breaks mobile background audio.
   * Load the next song on the inactive slot, start it, then swap instantly.
   */
  const startBackgroundRadioHandoff = useCallback(
    (
      track: PlaybackTrack,
      source: PlaybackSource,
      autoPlay: boolean,
      seekSeconds: number | null,
    ) => {
      const url = typeof track.audioUrl === 'string' ? track.audioUrl.trim() : '';
      const pair = audioPairRef.current;
      if (!url || !pair) return;

      if (url.includes('.m3u8')) {
        loadTrackImmediate(track, source, autoPlay, seekSeconds);
        return;
      }

      const incomingSlot = getInactiveSlot();
      const outgoingSlot = activeSlotRef.current;
      const incoming = pair[incomingSlot];
      const outgoing = pair[outgoingSlot];

      resetHandoffState();
      hasRetriedAfterErrorRef.current = false;
      autoPlayPendingRef.current = autoPlay;
      isLoadingTrackRef.current = true;
      pendingSeekRef.current = seekSeconds;
      handoffIncomingSlotRef.current = incomingSlot;

      setState((s) => ({
        ...s,
        source,
        track,
        currentTime: seekSeconds ?? 0,
        duration: track.durationSeconds || 0,
        isLoading: true,
        error: null,
        serverPosition: seekSeconds ?? 0,
        pausedAt: autoPlay ? null : s.pausedAt,
        isLive: autoPlay || s.pausedAt == null,
        isPlaying: autoPlay && s.pausedAt == null,
        isMuted: mutedByUserRef.current,
      }));

      const completeHandoff = () => {
        handoffIncomingSlotRef.current = null;
        if (incoming !== outgoing) {
          outgoing.pause();
          clearAudioSlot(outgoingSlot);
        }
        activeSlotRef.current = incomingSlot;
        isLoadingTrackRef.current = false;
        pendingSeekRef.current = null;
        if (mutedByUserRef.current || stateRef.current.pausedAt != null) {
          incoming.volume = 0;
          incoming.muted = true;
        } else {
          applyVolumeToAudio(incoming, volumeRef.current);
        }
        setState((s) => ({
          ...s,
          isLoading: false,
          currentTime: incoming.currentTime || 0,
          duration: incoming.duration || track.durationSeconds || 0,
          isPlaying:
            autoPlay && s.pausedAt == null && !incoming.paused,
        }));
      };

      const onIncomingReady = () => {
        if (seekSeconds !== null && seekSeconds > 0) {
          try {
            incoming.currentTime = seekSeconds;
          } catch {
            /* ignore seek failures on partial buffers */
          }
        }
        if (mutedByUserRef.current || stateRef.current.pausedAt != null) {
          incoming.volume = 0;
          incoming.muted = true;
          void playAudio(incoming)
            .then(() => completeHandoff())
            .catch(() => completeHandoff());
          return;
        }
        if (autoPlay) {
          void playAudio(incoming)
            .then(() => completeHandoff())
            .catch(() => completeHandoff());
          return;
        }
        completeHandoff();
      };

      destroyHlsForSlot(incomingSlot);
      incoming.removeAttribute('src');
      incoming.load();
      applyVolumeToAudio(incoming, 0);
      incoming.src = url;
      incoming.addEventListener('canplay', onIncomingReady, { once: true });
    },
    [
      resetHandoffState,
      clearAudioSlot,
      destroyHlsForSlot,
      getInactiveSlot,
      loadTrackImmediate,
      playAudio,
    ],
  );

  const loadTrack = useCallback(
    (
      track: PlaybackTrack,
      source: PlaybackSource,
      autoPlay?: boolean,
      seekSeconds?: number | null,
    ) => {
      const pair = audioPairRef.current;
      const outgoing = getActiveAudio();
      if (!pair || !outgoing) return;

      if (source !== 'proRadio') {
        proRadioPlayGenRef.current += 1;
      }

      // Leaving the station (a clip, a Pro post, a preview) should be audible,
      // but the listener's mute comes back with the station.
      if (source !== 'radio' && mutedByUserRef.current) {
        writeRadioUserMuted(true);
        mutedByUserRef.current = false;
        setState((s) => ({ ...s, isMuted: false }));
      }
      if (source === 'radio' && readRadioUserMuted()) {
        mutedByUserRef.current = true;
      }

      // Join the radio at its live offset so all listeners stay aligned. Ignore
      // tiny/zero offsets (natural start-of-song or non-radio loads).
      const joinSeek =
        source === 'radio' &&
        typeof seekSeconds === 'number' &&
        Number.isFinite(seekSeconds) &&
        seekSeconds > 1
          ? seekSeconds
          : null;

      if (loadTimeoutRef.current) {
        clearTimeout(loadTimeoutRef.current);
        loadTimeoutRef.current = null;
      }

      const url = typeof track.audioUrl === 'string' ? track.audioUrl.trim() : '';
      if (!url) {
        isLoadingTrackRef.current = false;
        autoPlayPendingRef.current = false;
        setState((s) => ({
          ...s,
          source,
          track,
          isLoading: false,
          error: 'No audio source available.',
        }));
        return;
      }

      const previousTrackId = trackIdRef.current;
      if (
        source === 'radio' &&
        previousTrackId === track.id &&
        outgoing.ended
      ) {
        // Safety net: never restart a song that already finished locally.
        onRadioTrackEndedRef.current?.();
        return;
      }
      // A station switch is a user-initiated cut — change songs immediately.
      const previousRadioId = trackRadioIdRef.current;
      const stationChanged =
        source === 'radio' &&
        sourceRef.current === 'radio' &&
        !!previousRadioId &&
        !!track.radioId &&
        previousRadioId !== track.radioId;
      if (stationChanged && readRadioUserMuted()) {
        mutedByUserRef.current = true;
      }
      if (source === 'radio' && previousTrackId && previousTrackId !== track.id) {
        recentlyAdvancedFromRef.current = { id: previousTrackId, at: Date.now() };
      }

      const useBackgroundHandoff =
        typeof document !== 'undefined' &&
        document.hidden &&
        source === 'radio' &&
        sourceRef.current === 'radio' &&
        !!previousTrackId &&
        previousTrackId !== track.id &&
        !stationChanged &&
        !url.includes('.m3u8') &&
        (autoPlay ?? true);

      if (useBackgroundHandoff) {
        startBackgroundRadioHandoff(track, source, !!autoPlay, joinSeek);
        return;
      }

      loadTrackImmediate(track, source, !!autoPlay, joinSeek);
    },
    [getActiveAudio, loadTrackImmediate, startBackgroundRadioHandoff],
  );

  const radioStreamShouldRun = useCallback(() => {
    const s = stateRef.current;
    if (sourceRef.current !== 'radio' || !s.track) return false;
    if (s.pausedAt != null) return false;
    if (globalTransportPausedRef.current) return false;
    return true;
  }, []);

  const radioShouldBeAudible = useCallback(
    () => radioStreamShouldRun() && !mutedByUserRef.current,
    [radioStreamShouldRun],
  );

  // Recover playback when returning to a backgrounded tab. Browsers throttle
  // timers and frequently stall media in hidden tabs, which can leave the radio
  // paused/buffering even though the UI shows the correct song — previously this
  // only recovered on a manual refresh. On refocus, if the listener did not
  // intentionally pause/mute, reload or resume the stream when audio stalled.
  useEffect(() => {
    if (typeof document === 'undefined') return;

    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      void unlockWebAudioContext(analyserCtxRef);
      if (!radioStreamShouldRun()) return;

      const s = stateRef.current;
      const audible = radioShouldBeAudible();
      const audio = getActiveAudio();

      if (isLoadingTrackRef.current) return;

      if (!audio) return;

      // Never reload a finished track at an old offset — advance instead.
      if (audio.ended) {
        onRadioTrackEndedRef.current?.();
        return;
      }

      const stalled =
        audio.paused ||
        audio.ended ||
        audio.readyState < 2 /* HAVE_CURRENT_DATA */ ||
        audio.networkState === 3 /* NETWORK_NO_SOURCE */;

      if (!stalled) {
        if (audible && audio.paused) {
          void playAudio(audio).catch(() => undefined);
        }
        return;
      }

      // Prefer resume when buffered — full reload at a stale serverPosition
      // (timeupdate is throttled in background) restarts the song from the top.
      if (
        !audio.ended &&
        audio.readyState >= 2 &&
        audio.networkState !== 3 /* NETWORK_NO_SOURCE */
      ) {
        void playAudio(audio).catch(() => undefined);
        return;
      }

      const resumeAt = resolveRadioResumePosition({
        localCurrentTime: audio.currentTime,
        serverPosition: s.serverPosition,
      });
      loadTrackImmediate(s.track!, 'radio', audible, resumeAt);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [
    resetHandoffState,
    getActiveAudio,
    loadTrackImmediate,
    playAudio,
    radioShouldBeAudible,
    radioStreamShouldRun,
  ]);

  // Keep radio playing while the tab/app is backgrounded (other tabs, mobile
  // home screen, lock screen). Browsers may pause <audio> or suspend Web Audio;
  // nudge playback back on a timer and when visibility changes.
  useEffect(() => {
    if (typeof document === 'undefined') return;

    const maintainPlayback = () => {
      if (!radioStreamShouldRun()) return;
      void unlockWebAudioContext(analyserCtxRef);

      const ctx = analyserCtxRef.current;
      if (ctx?.state === 'suspended' && radioShouldBeAudible()) {
        void ctx.resume().catch(() => undefined);
      }

      const audio = getActiveAudio();
      if (!audio) return;

      if (handoffIncomingSlotRef.current) {
        const incoming =
          audioPairRef.current?.[handoffIncomingSlotRef.current];
        if (
          incoming &&
          incoming.paused &&
          incoming.readyState >= 2 /* HAVE_CURRENT_DATA */
        ) {
          void playAudio(incoming).catch(() => undefined);
        }
      }

      if (audio.ended) {
        const trackId = stateRef.current.track?.id ?? null;
        if (trackId && endedAdvanceTrackIdRef.current === trackId) {
          return;
        }
        if (trackId) endedAdvanceTrackIdRef.current = trackId;
        onRadioTrackEndedRef.current?.();
        return;
      }

      endedAdvanceTrackIdRef.current = null;

      const stalled =
        audio.paused ||
        audio.readyState < 2 /* HAVE_CURRENT_DATA */ ||
        audio.networkState === 3 /* NETWORK_NO_SOURCE */;

      if (!stalled) return;

      void playAudio(audio).catch(() => undefined);
    };

    maintainPlayback();
    const interval = setInterval(maintainPlayback, 2500);
    document.addEventListener('visibilitychange', maintainPlayback);
    window.addEventListener('pageshow', maintainPlayback);
    window.addEventListener('focus', maintainPlayback);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', maintainPlayback);
      window.removeEventListener('pageshow', maintainPlayback);
      window.removeEventListener('focus', maintainPlayback);
    };
  }, [getActiveAudio, playAudio, radioShouldBeAudible, radioStreamShouldRun]);

  const play = useCallback(async () => {
    if (externalHoldCountRef.current > 0 && sourceRef.current === 'radio') return;
    const audio = getActiveAudio();
    if (!audio) return;
    const track = stateRef.current.track;
    if (
      track?.isSample &&
      (audio.ended || audio.currentTime >= SAMPLE_WINDOW_SECONDS - 0.25)
    ) {
      try {
        audio.currentTime = 0;
      } catch {
        /* replay still starts if the element had ended */
      }
    }
    notifyUserPlaybackGesture();
    setState((s) => ({ ...s, isPlaying: true, error: null }));
    try {
      await playAudio(audio);
    } catch (err) {
      setState((s) => ({
        ...s,
        isPlaying: false,
        error: playbackErrorMessage(err),
      }));
    }
  }, [getActiveAudio, notifyUserPlaybackGesture, playAudio]);

  const pause = useCallback(() => {
    resetHandoffState();
    const pair = audioPairRef.current;
    pair?.a.pause();
    pair?.b.pause();
    setState((s) => ({ ...s, isPlaying: false }));
  }, [resetHandoffState]);

  const setVolume = useCallback(
    (vol: number) => {
      const v = Math.max(0, Math.min(1, vol));
      volumeRef.current = v;
      refreshMainVolume();
      setState((s) => ({ ...s, volume: v }));
    },
    [refreshMainVolume],
  );

  const seek = useCallback(
    (time: number) => {
      const audio = getActiveAudio();
      if (!audio) return;
      const apply = () => {
        const track = stateRef.current.track;
        const duration = finiteMediaDuration(
          audio.duration,
          track?.durationSeconds ?? stateRef.current.duration,
          track?.isSample,
        );
        let seekableStart: number | undefined;
        let seekableEnd: number | undefined;
        try {
          if (audio.seekable && audio.seekable.length > 0) {
            seekableStart = audio.seekable.start(0);
            seekableEnd = audio.seekable.end(audio.seekable.length - 1);
          }
        } catch {
          /* seekable can throw before metadata */
        }
        const t = clampSeekTime({
          time,
          duration,
          seekableStart,
          seekableEnd,
        });
        try {
          audio.currentTime = t;
        } catch {
          /* ignore seek before the element can accept it */
        }
        setState((s) => ({ ...s, currentTime: t }));
      };
      if (audio.readyState >= 1) {
        apply();
        return;
      }
      audio.addEventListener('loadedmetadata', apply, { once: true });
    },
    [getActiveAudio],
  );

  const clearError = useCallback(() => {
    setState((s) => ({ ...s, error: null }));
  }, []);

  const syncToPosition = useCallback(
    (positionSeconds: number) => {
      const audio = getActiveAudio();
      if (!audio || positionSeconds <= 0) return;

      if (handoffIncomingSlotRef.current) {
        const incoming =
          audioPairRef.current?.[handoffIncomingSlotRef.current];
        if (incoming) {
          pendingSeekRef.current = positionSeconds;
          if (!incoming.paused && incoming.readyState >= 2) {
            incoming.currentTime = positionSeconds;
            pendingSeekRef.current = null;
          }
        }
        setState((s) => ({ ...s, serverPosition: positionSeconds, isLive: true }));
        return;
      }

      if (audio.paused || isLoadingTrackRef.current) {
        pendingSeekRef.current = positionSeconds;
        setState((s) => ({ ...s, serverPosition: positionSeconds, isLive: true }));
        return;
      }

      const delta = positionSeconds - audio.currentTime;
      const needsForwardCatchup = delta > LIVE_SYNC_FORWARD_SEEK_THRESHOLD_SEC;
      const needsBackwardCorrection = delta < -LIVE_SYNC_BACKWARD_SEEK_THRESHOLD_SEC;

      // Server clock can run ahead of the decoded file. Don't leap forward while
      // substantial audio remains or songs feel like they're skipping.
      const decodedDuration =
        Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : 0;
      const localRemaining =
        decodedDuration > 0 ? decodedDuration - audio.currentTime : 0;
      const blockForwardCatchup =
        needsForwardCatchup && localRemaining > 12;

      if (!needsForwardCatchup && !needsBackwardCorrection) {
        setState((s) => ({ ...s, serverPosition: positionSeconds, isLive: true }));
        return;
      }

      if (blockForwardCatchup) {
        setState((s) => ({ ...s, serverPosition: positionSeconds, isLive: true }));
        return;
      }

      // Background tabs throttle timeupdate; pollers can report an older server
      // offset and seek backward — which replays the song from an earlier point.
      if (
        needsBackwardCorrection &&
        typeof document !== 'undefined' &&
        document.hidden
      ) {
        setState((s) => ({ ...s, serverPosition: positionSeconds, isLive: true }));
        return;
      }

      const now = Date.now();
      if (now - lastSyncSeekAtRef.current >= LIVE_SYNC_SEEK_COOLDOWN_MS) {
        audio.currentTime = positionSeconds;
        lastSyncSeekAtRef.current = now;
      }
      setState((s) => ({ ...s, serverPosition: positionSeconds, isLive: true }));
    },
    [getActiveAudio],
  );

  // Radio "pause" = mute while staying live. The stream keeps playing and
  // advancing on the server timeline (so every device stays in sync); we only
  // silence the output. Unmuting rejoins instantly with no catch-up/DVR drift.
  const softPause = useCallback((opts?: { remember?: boolean }) => {
    if (opts?.remember) writeRadioUserMuted(true);
    mutedByUserRef.current = true;
    // Stop any in-flight background handoff so it can't un-silence us.
    resetHandoffState();
    const pair = audioPairRef.current;
    if (pair?.a) {
      pair.a.volume = 0;
      pair.a.muted = true;
    }
    if (pair?.b) {
      pair.b.volume = 0;
      pair.b.muted = true;
    }
    const overlay = overlayAudioRef.current;
    if (overlay) {
      overlay.volume = 0;
      overlay.muted = true;
    }
    // Keep the audio progressing so we stay glued to the live position.
    const audio = getActiveAudio();
    if (audio && audio.paused && !globalTransportPausedRef.current) {
      void playAudio(audio).catch(() => {});
    }
    setState((s) => ({ ...s, isMuted: true, isLive: true }));
  }, [resetHandoffState, getActiveAudio, playAudio]);

  const softResume = useCallback(async (opts?: { userGesture?: boolean }) => {
    // Another clip, video, or recording is still audible. Stay muted.
    if (externalHoldCountRef.current > 0) return;
    const sticky = readRadioUserMuted();
    // Page opens, station changes, and the next song all try to resume.
    // Only the listener's unmute button may turn the station back up.
    if (sticky && !opts?.userGesture) return;
    if (opts?.userGesture) writeRadioUserMuted(false);
    mutedByUserRef.current = false;
    notifyUserPlaybackGesture();
    await unlockWebAudioContext(analyserCtxRef);
    setState((s) => ({ ...s, isMuted: false, error: null, isLive: true }));
    const audio = getActiveAudio();
    refreshMainVolume();
    if (!audio) return;
    audio.muted = volumeRef.current <= 0.001;
    try {
      if (audio.paused && !globalTransportPausedRef.current) {
        await playAudio(audio);
      }
      setState((s) => ({ ...s, isPlaying: true }));
    } catch (err) {
      setState((s) => ({
        ...s,
        isPlaying: false,
        error: playbackErrorMessage(err),
      }));
    }
  }, [getActiveAudio, notifyUserPlaybackGesture, playAudio, refreshMainVolume]);

  const holdForExternalMedia = useCallback(() => {
    externalHoldCountRef.current += 1;
    if (mutedForExternalRef.current) return;
    if (sourceRef.current !== 'radio') return;
    if (mutedByUserRef.current) return;
    const audio = getActiveAudio();
    if (!audio || audio.paused || audio.muted) return;
    mutedForExternalRef.current = true;
    softPause();
  }, [getActiveAudio, softPause]);

  const releaseExternalMedia = useCallback(() => {
    externalHoldCountRef.current = Math.max(0, externalHoldCountRef.current - 1);
    if (externalHoldCountRef.current > 0) return;
    if (!mutedForExternalRef.current) return;
    mutedForExternalRef.current = false;
    void softResume();
  }, [softResume]);

  holdForExternalMediaRef.current = holdForExternalMedia;
  releaseExternalMediaRef.current = releaseExternalMedia;

  const togglePlay = useCallback(async () => {
    const s = stateRef.current;
    if (s.source === 'radio') {
      await unlockWebAudioContext(analyserCtxRef);
      if (s.isMuted) {
        await softResume({ userGesture: true });
        return;
      }
      const audio = getActiveAudio();
      const actuallyPlaying = !!(audio && !audio.paused && !audio.ended);
      if (s.isPlaying && actuallyPlaying) {
        softPause({ remember: true });
      } else {
        await softResume({ userGesture: true });
      }
      return;
    }
    if (s.isPlaying) {
      pause();
    } else {
      await play();
    }
  }, [getActiveAudio, pause, play, softPause, softResume]);

  const jumpToLive = useCallback(
    async (positionSeconds: number) => {
      const audio = getActiveAudio();
      if (!audio) return;
      resetHandoffState();
      audio.currentTime = positionSeconds;
      setState((s) => ({ ...s, isPlaying: true, error: null }));
      try {
        await playAudio(audio);
        setState((s) => ({
          ...s,
          isPlaying: true,
          pausedAt: null,
          isLive: true,
          serverPosition: positionSeconds,
        }));
      } catch {
        setState((s) => ({ ...s, isPlaying: false }));
      }
    },
    [resetHandoffState, getActiveAudio, playAudio],
  );

  const needsJumpToLive = useCallback(() => {
    if (!state.pausedAt) return false;
    return (Date.now() - state.pausedAt) / 1000 > 30;
  }, [state.pausedAt]);

  const stop = useCallback(() => {
    resetHandoffState();
    clearAudioSlot('a');
    clearAudioSlot('b');
    activeSlotRef.current = 'a';
    proRadioQueueRef.current = [];
    proRadioIndexRef.current = -1;
    setState(initialPlaybackState);
  }, [resetHandoffState, clearAudioSlot]);

  const playProRadioTrackAt = useCallback(
    async (index: number, autoPlay = true) => {
      const queue = proRadioQueueRef.current;
      if (!queue.length || index < 0 || index >= queue.length) return;
      const generation = ++proRadioPlayGenRef.current;
      proRadioIndexRef.current = index;
      const track = queue[index];
      let audioUrl = typeof track.audioUrl === 'string' ? track.audioUrl.trim() : '';
      if (!audioUrl && track.resolveAudioUrl) {
        setState((s) => ({
          ...s,
          source: 'proRadio',
          track,
          isLoading: true,
          error: null,
          ...proRadioNav(),
        }));
        try {
          audioUrl = (await track.resolveAudioUrl())?.trim() ?? '';
        } catch {
          audioUrl = '';
        }
        if (generation !== proRadioPlayGenRef.current) return;
        if (audioUrl) track.audioUrl = audioUrl;
      }
      if (generation !== proRadioPlayGenRef.current) return;
      if (!audioUrl) {
        setState((s) => ({
          ...s,
          isLoading: false,
          isPlaying: false,
          error: 'Could not load this song.',
        }));
        return;
      }
      loadTrackImmediate({ ...track, audioUrl }, 'proRadio', autoPlay, null);
    },
    [loadTrackImmediate],
  );

  const advanceProRadio = useCallback(
    (delta: number) => {
      const queue = proRadioQueueRef.current;
      if (!queue.length) return;
      const next = proRadioIndexRef.current + delta;
      if (next >= queue.length) {
        return;
      }
      if (next < 0) {
        return;
      }
      playProRadioTrackAt(next, true);
    },
    [playProRadioTrackAt],
  );

  advanceProRadioRef.current = advanceProRadio;

  const playProRadioQueue = useCallback(
    async (tracks: PlaybackTrack[], startIndex = 0) => {
      const list = tracks.filter(
        (t) =>
          (typeof t.audioUrl === 'string' && t.audioUrl.trim().length > 0) ||
          typeof t.resolveAudioUrl === 'function',
      );
      if (!list.length) return;
      proRadioQueueRef.current = list;
      const idx = Math.min(Math.max(0, startIndex), list.length - 1);
      setState((s) => ({
        ...s,
        proRadioShuffle: proRadioShuffleRef.current,
      }));
      await playProRadioTrackAt(idx, true);
    },
    [playProRadioTrackAt],
  );

  const skipNext = useCallback(() => {
    if (sourceRef.current !== 'proRadio') return;
    advanceProRadio(1);
  }, [advanceProRadio]);

  const skipPrevious = useCallback(() => {
    if (sourceRef.current !== 'proRadio') return;
    advanceProRadio(-1);
  }, [advanceProRadio]);

  const toggleShuffle = useCallback(() => {
    proRadioShuffleRef.current = !proRadioShuffleRef.current;
    if (proRadioShuffleRef.current && proRadioQueueRef.current.length > 1) {
      const current = proRadioQueueRef.current[proRadioIndexRef.current];
      const rest = proRadioQueueRef.current.filter(
        (t) => t.id !== current?.id,
      );
      for (let i = rest.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [rest[i], rest[j]] = [rest[j], rest[i]];
      }
      proRadioQueueRef.current = current ? [current, ...rest] : rest;
      proRadioIndexRef.current = 0;
    }
    setState((s) => ({
      ...s,
      proRadioShuffle: proRadioShuffleRef.current,
      ...(sourceRef.current === 'proRadio' ? proRadioNav() : {}),
    }));
  }, []);

  const addToQueue = useCallback(
    (track: PlaybackTrack) => {
      proRadioQueueRef.current = [...proRadioQueueRef.current, track];
      if (sourceRef.current !== 'proRadio' || proRadioIndexRef.current < 0) {
        playProRadioQueue([track], 0);
      }
    },
    [playProRadioQueue],
  );

  const playNext = useCallback(
    (track: PlaybackTrack) => {
      const queue = proRadioQueueRef.current;
      if (!queue.length || proRadioIndexRef.current < 0) {
        playProRadioQueue([track], 0);
        return;
      }
      const insertAt = proRadioIndexRef.current + 1;
      proRadioQueueRef.current = [
        ...queue.slice(0, insertAt),
        track,
        ...queue.slice(insertAt),
      ];
    },
    [playProRadioQueue],
  );

  const actions = useMemo(
    (): PlaybackActions => ({
      loadTrack,
      play,
      pause,
      togglePlay,
      setVolume,
      seek,
      clearError,
      syncToPosition,
      softPause,
      softResume,
      holdForExternalMedia,
      releaseExternalMedia,
      jumpToLive,
      needsJumpToLive,
      stop,
      playProRadioQueue,
      skipNext,
      skipPrevious,
      toggleShuffle,
      addToQueue,
      playNext,
      applyServerBoothState,
      handleDjBoothEvent,
    }),
    [
      loadTrack,
      play,
      pause,
      togglePlay,
      setVolume,
      seek,
      clearError,
      syncToPosition,
      softPause,
      softResume,
      holdForExternalMedia,
      releaseExternalMedia,
      jumpToLive,
      needsJumpToLive,
      stop,
      playProRadioQueue,
      skipNext,
      skipPrevious,
      toggleShuffle,
      addToQueue,
      playNext,
      applyServerBoothState,
      handleDjBoothEvent,
    ],
  );

  const value: PlaybackContextValue = {
    state,
    actions,
    setOnRadioTrackEnded,
    radioPlayerUiActive,
    registerRadioPlayerUi,
    isStaleRadioServerTrack,
    barsRef,
    bassRef,
  };

  return (
    <PlaybackContext.Provider value={value}>
      {children}
    </PlaybackContext.Provider>
  );
}
