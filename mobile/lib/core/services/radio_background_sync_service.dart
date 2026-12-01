import 'dart:async';

import 'package:audio_service/audio_service.dart';
import 'package:audio_session/audio_session.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:just_audio/just_audio.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../brand/brand_assets.dart';
import '../env.dart';
import '../models/track.dart';
import '../models/track_fetch_result.dart';
import '../radio/radio_sync.dart';
import '../radio/station_catalog.dart';
import '../widgets/now_playing_widget.dart';
import 'audio_player_service.dart';
import 'playback_preferences.dart';
import 'radio_connection_monitor.dart';
import 'radio_presence_service.dart';
import 'radio_service.dart';
import 'station_events_service.dart';

/// App-wide radio sync — port of web [RadioBackgroundSync] + ended handler.
class RadioBackgroundSyncService with WidgetsBindingObserver {
  RadioBackgroundSyncService._();
  static final RadioBackgroundSyncService instance =
      RadioBackgroundSyncService._();

  static const _selectedStationPrefKey = 'selected_radio_station_id';
  static const _defaultBootstrapStationId = 'us-ready-now-rap';

  final RadioService _radio = RadioService();
  final AudioPlayer _player = AudioPlayerService().player;

  Timer? _pollTimer;
  bool _started = false;
  bool _syncInFlight = false;
  bool _advanceInFlight = false;
  bool _bootstrapAttempted = false;
  bool _bootstrapInFlight = false;
  DateTime _lastSyncSeekAt = DateTime.fromMillisecondsSinceEpoch(0);
  RecentlyAdvancedFrom? _recentlyAdvancedFrom;
  Track? _loadedTrack;
  bool _appInBackground = false;

  /// When true, [PlayerScreen] owns sync to avoid duplicate handlers.
  bool playerScreenActive = false;

  /// Set by the mounted player so Android Auto retunes the same instance that
  /// already owns the shared audio player.
  Future<void> Function(String stationId)? onCarTune;

  /// True while the listener is tuning to a different station. Everything here
  /// derives the station from the *currently loaded* media item, which still
  /// names the old station until the new source lands — so any work started in
  /// that window would fetch and play the station being left behind.
  ///
  /// The tune that set this flag must still be allowed to load. [_tuneGeneration]
  /// tells that load apart from the polls that have to stand down.
  bool stationSwitchInFlight = false;

  int _tuneGeneration = 0;

  /// The open radio screen reloads the station into its own UI. Background
  /// tune alone would change the audio and leave the sheet on the old song.
  Future<void> Function()? onReclaimStation;

  String? get _radioId {
    final tag = _player.sequenceState.currentSource?.tag;
    if (tag is! MediaItem) return null;
    final extras = tag.extras;
    if (extras == null || extras['source'] != 'radio') return null;
    final id = extras['radioId']?.toString().trim();
    return (id != null && id.isNotEmpty) ? id : RadioService.defaultRadioId;
  }

  String? get _currentTrackId {
    final tag = _player.sequenceState.currentSource?.tag;
    return tag is MediaItem ? tag.id : null;
  }

  bool get _isRadioActive {
    if (_radioId == null) return false;
    final handler = AudioPlayerService.handler;
    if (handler.userPaused) return false;
    return _player.processingState != ProcessingState.idle;
  }

  bool get _hasRadioSource {
    final tag = _player.sequenceState.currentSource?.tag;
    if (tag is! MediaItem) return false;
    return tag.extras?['source'] == 'radio';
  }

  /// Reopen the station the listener was last tuned to. Ready Now is only the
  /// first-launch fallback.
  Future<String> _resolveBootstrapStationId() async {
    final fallback = env('RADIO_STATION_ID') ?? _defaultBootstrapStationId;
    try {
      final prefs = await SharedPreferences.getInstance();
      final stored = prefs.getString(_selectedStationPrefKey)?.trim();
      if (stored != null && stored.isNotEmpty) return stored;
      await prefs.setString(_selectedStationPrefKey, fallback);
    } catch (_) {
      // Prefs failure must not block audio bootstrap.
    }
    return fallback;
  }

  /// Someone else already owns the shared player, so the cold-start bootstrap
  /// must stand down rather than load a second track over theirs.
  bool get _bootstrapPreempted => playerScreenActive || _hasRadioSource;

  /// Android Auto, CarPlay browse, and `networxradio://radio/...` links.
  Future<void> tuneFromExternal(String stationId) async {
    if (stationId.isEmpty) return;
    if (playerScreenActive) {
      final tune = onCarTune;
      if (tune != null) await tune(stationId);
      return;
    }
    await tuneStation(stationId);
  }

  /// Bumped when the listener leaves Discover. An in-flight clip load that
  /// started before this must not land on top of the station.
  int _discoverEpoch = 0;

  int get discoverEpoch => _discoverEpoch;

  /// Discover clips only belong on the Discover tab. Stop one and put the
  /// station back in the mini player.
  void releaseDiscoverClip() {
    _discoverEpoch++;
    unawaited(reclaimFromDiscoverClip());
  }

  Future<void> reclaimFromDiscoverClip() async {
    final handler = AudioPlayerService.handler;
    if (handler.closedFromLiveCard) return;
    final tag = _player.sequenceState.currentSource?.tag;
    if (tag is! MediaItem || !tag.id.startsWith('discover:')) return;
    try {
      await _player.pause();
    } catch (_) {}
    await playRadioIfDisplaced();
  }

  /// A Discover clip (or any other non-radio source) took the shared player.
  /// Put the live station back and play it out loud. No-op when radio is
  /// already the loaded source, so a deliberate mute on the station stays put.
  Future<void> playRadioIfDisplaced() async {
    final handler = AudioPlayerService.handler;
    if (handler.closedFromLiveCard) return;
    if (handler.holdsExternalAudio) return;
    if (_hasRadioSource) return;
    try {
      await _player.pause();
    } catch (_) {}
    String stationId = _defaultBootstrapStationId;
    try {
      final prefs = await SharedPreferences.getInstance();
      final stored = prefs.getString(_selectedStationPrefKey)?.trim();
      if (stored != null && stored.isNotEmpty) stationId = stored;
    } catch (_) {}
    if (_hasRadioSource || handler.holdsExternalAudio) return;
    if (playerScreenActive && onReclaimStation != null) {
      await onReclaimStation!();
      if (_hasRadioSource || handler.holdsExternalAudio) return;
    }
    await tuneStation(stationId);
    if (!_hasRadioSource) return;
    if (handler.radioMutedByUser) {
      await handler.setUserPaused(true);
      await handler.applyOutputVolume();
      return;
    }
    await handler.setUserPaused(false);
    await handler.applyOutputVolume();
    if (!_player.playing) {
      try {
        await _player.play();
      } catch (_) {}
    }
  }

  Future<void> tuneStation(String stationId) async {
    if (stationId.isEmpty || stationSwitchInFlight) return;
    if (AudioPlayerService.handler.closedFromLiveCard) {
      await AudioPlayerService.handler.setUserPaused(false, fromUser: true);
    }
    _bootstrapAttempted = true;
    final generation = ++_tuneGeneration;
    stationSwitchInFlight = true;
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_selectedStationPrefKey, stationId);
      await StationEventsService().switchStation(stationId);
      RadioPresenceService.instance.configure(radioId: stationId);
      await AudioPlayerService.handler.stopVoiceOverlay();
      final res = await _radio.getCurrentTrack(radioId: stationId);
      RadioConnectionMonitor.instance.reportRequestResult(
        networkError: res.networkError,
      );
      final track = res.track;
      if (res.noContent || track == null || track.audioUrl.trim().isEmpty) {
        return;
      }
      await _loadTrack(
        track,
        res,
        reportPlay: true,
        radioId: stationId,
        tuneGeneration: generation,
      );
      if (track.transportPaused && _player.playing) {
        await _player.pause();
      }
      _schedulePoll();
    } catch (_) {
      // A failed retune leaves the previous song playing.
    } finally {
      if (generation == _tuneGeneration) {
        stationSwitchInFlight = false;
      }
    }
  }

  /// Cold-start bootstrap: load and play live radio when the app opens, before
  /// any screen mounts (mirrors web RadioBackgroundSync bar bootstrap).
  Future<void> _bootstrapLiveRadioIfIdle() async {
    if (_bootstrapAttempted || _bootstrapInFlight) return;
    if (_bootstrapPreempted) return;
    if (AudioPlayerService.handler.userPaused) return;
    if (AudioPlayerService.handler.closedFromLiveCard) return;

    _bootstrapInFlight = true;
    _bootstrapAttempted = true;
    try {
      final radioId = await _resolveBootstrapStationId();
      // Ownership can flip during any of these awaits: this runs from main()
      // while the UI is still starting, so PlayerScreen may mount and begin its
      // own load. Two loads into the shared player is what made the first
      // seconds after launch jump between songs.
      if (_bootstrapPreempted) return;
      await StationEventsService().switchStation(radioId);
      RadioPresenceService.instance.configure(radioId: radioId);

      final res = await _radio.getCurrentTrack(radioId: radioId);
      RadioConnectionMonitor.instance.reportRequestResult(
        networkError: res.networkError,
      );
      if (res.noContent || res.track == null) {
        _bootstrapAttempted = false;
        return;
      }
      final track = res.track!;
      if (track.audioUrl.trim().isEmpty) {
        _bootstrapAttempted = false;
        return;
      }
      if (_bootstrapPreempted) return;

      if (await PlaybackPreferences.muteOnAppOpen()) {
        await AudioPlayerService.handler.setUserPaused(true, fromUser: true);
      }
      await _loadTrack(track, res, reportPlay: true, radioId: radioId);
      if (track.transportPaused && _player.playing) {
        await _player.pause();
      }
      _schedulePoll();
    } catch (_) {
      _bootstrapAttempted = false;
    } finally {
      _bootstrapInFlight = false;
    }
  }

  void start() {
    if (_started) return;
    _started = true;
    WidgetsBinding.instance.addObserver(this);
    // Singleton lives for the app lifetime; no cancel path.
    _player.playerStateStream.listen(_onPlayerState);
    StationEventsService().djBoothStream.listen(_onDjBoothEvent);
    RadioConnectionMonitor.instance.addRestoreListener(_onConnectionRestored);
    AudioPlayerService.handler.onMusicPlaybackFailure = _recoverPlayback;
    AudioPlayerService.handler.onTuneStation = tuneFromExternal;
    NowPlayingWidgetSync.listenForLockMute();
    AudioPlayerService.handler.mediaItem.listen((item) {
      unawaited(NowPlayingWidgetSync.push(item));
    });
    AudioPlayerService.handler.userPausedNotifier.addListener(() {
      unawaited(
        NowPlayingWidgetSync.onUserPausedChanged(
          AudioPlayerService.handler.userPaused,
        ),
      );
    });
    unawaited(_listenForOtherAppAudio());
    unawaited(_bootstrapLiveRadioIfIdle());
    _schedulePoll();
  }

  /// Spotify and other players interrupt our session. The lock-screen card
  /// only watches the mute button, so without this it keeps saying we are
  /// playing after the station has gone silent.
  Future<void> _listenForOtherAppAudio() async {
    if (kIsWeb) return;
    if (defaultTargetPlatform == TargetPlatform.iOS) {
      AVAudioSession().interruptionNotificationStream.listen((notification) {
        unawaited(_onIosAudioInterruption(notification));
      });
      return;
    }
    final session = await AudioSession.instance;
    session.interruptionEventStream.listen((event) {
      if (event.type == AudioInterruptionType.duck) return;
      unawaited(_onOtherAppAudio(event.begin));
    });
  }

  Future<void> _onIosAudioInterruption(
    AVAudioSessionInterruptionNotification notification,
  ) async {
    final ended = notification.type == AVAudioSessionInterruptionType.ended;
    final resume = notification.options.contains(
      AVAudioSessionInterruptionOptions.shouldResume,
    );
    await _onOtherAppAudio(!ended || !resume);
  }

  Future<void> _onOtherAppAudio(bool silenced) async {
    final handler = AudioPlayerService.handler;
    handler.setSilencedByOtherApp(silenced);
    if (silenced) {
      // Update the card before pausing. iOS can suspend us as soon as the
      // other app owns the session, and a late update never reaches the card.
      await NowPlayingWidgetSync.push(handler.mediaItem.valueOrNull);
      try {
        await handler.music.pause();
      } catch (_) {}
      return;
    }
    if (!handler.userPaused &&
        !handler.radioMutedByUser &&
        !handler.holdsExternalAudio) {
      try {
        await handler.music.play();
      } catch (_) {}
    }
    await NowPlayingWidgetSync.push(handler.mediaItem.valueOrNull);
  }

  /// Rebuild playback after the stream died mid-song.
  ///
  /// Always re-fetches from `/radio/current` rather than reusing the old URL:
  /// signed song URLs expire after an hour, so a stale one would just 403
  /// again. Retries with backoff because the failure is usually a network drop
  /// that needs a moment to clear.
  Future<void> _recoverPlayback() async {
    if (!_hasRadioSource) return;
    if (AudioPlayerService.handler.userPaused) return;
    if (AudioPlayerService.handler.silencedByOtherApp) return;

    for (var attempt = 0; attempt < 3; attempt++) {
      await Future<void>.delayed(Duration(seconds: 2 * (attempt + 1)));
      if (!_hasRadioSource || AudioPlayerService.handler.userPaused) return;
      if (AudioPlayerService.handler.silencedByOtherApp) return;
      // Swapping stations tears the old source down, which looks exactly like a
      // stream death. Recovering it would drag the listener back to the station
      // they just left.
      if (stationSwitchInFlight || AudioPlayerService.isLoadingSource) return;

      // Re-read per attempt rather than once up front: the station can change
      // during the backoff, and the old id refetches the wrong queue.
      final radioId = _radioId;
      if (radioId == null) return;

      final res = await _radio.getCurrentTrack(radioId: radioId);
      RadioConnectionMonitor.instance.reportRequestResult(
        networkError: res.networkError,
      );
      final track = res.track;
      if (res.noContent || track == null || track.audioUrl.trim().isEmpty) {
        continue;
      }

      await _loadTrack(track, res, reportPlay: false, radioId: radioId);
      if (_player.processingState != ProcessingState.idle) return;
    }
  }

  /// Service came back: re-read the live position immediately instead of
  /// waiting out the poll interval, so the catch-up starts right away.
  Future<void> _onConnectionRestored() async {
    if (playerScreenActive || stationSwitchInFlight || !_hasRadioSource) return;
    await _syncCurrentTrack();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    NowPlayingWidgetSync.onLifecycle(state);
    final wasBackground = _appInBackground;
    _appInBackground =
        state == AppLifecycleState.paused ||
        state == AppLifecycleState.inactive ||
        state == AppLifecycleState.hidden;
    _schedulePoll();
    // Returning from background: catch up immediately when this service owns
    // sync (PlayerScreen does the same while it's active).
    if (wasBackground &&
        state == AppLifecycleState.resumed &&
        !playerScreenActive) {
      unawaited(_syncCurrentTrack());
    }
    final handler = AudioPlayerService.handler;
    if (state == AppLifecycleState.resumed) {
      unawaited(NowPlayingWidgetSync.drainLockReaction());
    }
    if (handler.radioMutedByUser &&
        (state == AppLifecycleState.resumed ||
            state == AppLifecycleState.inactive ||
            state == AppLifecycleState.paused ||
            state == AppLifecycleState.hidden)) {
      unawaited(handler.applyOutputVolume());
    }
  }

  void _schedulePoll() {
    _pollTimer?.cancel();
    if (!_isRadioActive || playerScreenActive) return;
    // Backgrounded apps poll less often. The station still advances on the
    // server; catching up on resume is enough.
    final interval = _appInBackground
        ? const Duration(seconds: 45)
        : const Duration(seconds: 20);
    _pollTimer = Timer.periodic(
      interval,
      (_) => unawaited(_syncCurrentTrack()),
    );
  }

  void _onPlayerState(PlayerState state) {
    if (playerScreenActive) return;
    final handler = AudioPlayerService.handler;
    if (handler.userPaused) return;
    if (state.processingState == ProcessingState.completed) {
      unawaited(_handleTrackEnded());
    }
    _schedulePoll();
  }

  void _onDjBoothEvent(DjBoothRealtimeEvent event) {
    if (playerScreenActive || stationSwitchInFlight) return;
    switch (event.type) {
      case 'mic_on':
        // Background listeners must hear the DJ too — not only while the
        // player screen is open.
        if (!_hasRadioSource) return;
        final url = event.streamUrl;
        if (url != null && url.isNotEmpty) {
          unawaited(
            AudioPlayerService.handler.startVoiceOverlay(
              url,
              duckVolume: event.duckVolume ?? 0.25,
            ),
          );
        }
        break;
      case 'mic_off':
        unawaited(AudioPlayerService.handler.stopVoiceOverlay());
        break;
      case 'duck_volume':
        if (event.duckVolume != null) {
          unawaited(
            AudioPlayerService.handler.setDuckVolume(event.duckVolume!),
          );
        }
        break;
      case 'queue_updated':
        unawaited(_syncCurrentTrack());
        break;
      default:
        break;
    }
  }

  /// Mirror of PlayerScreen booth overlay handling for background playback:
  /// start/stop the DJ talk-over from the polled track's `dj_overlay`.
  Future<void> _applyDjOverlay(Track track) async {
    final handler = AudioPlayerService.handler;
    if (handler.userPaused) return;
    final overlay = track.djOverlay;
    final overlayUrl = overlay?.streamUrl;
    if (overlay != null &&
        overlay.active &&
        overlayUrl != null &&
        overlayUrl.isNotEmpty) {
      await handler.startVoiceOverlay(
        overlayUrl,
        duckVolume: overlay.duckVolume,
      );
    } else {
      await handler.stopVoiceOverlay();
    }
  }

  void _markAdvancedFrom(String? trackId, String radioId) {
    if (trackId == null || trackId.isEmpty) return;
    _recentlyAdvancedFrom = RecentlyAdvancedFrom(
      id: trackId,
      at: DateTime.now(),
    );
    // Only we know the full payload behind the loaded source. If the player
    // screen loaded something itself, it owns this bookkeeping instead.
    final track = _loadedTrack;
    if (track != null && track.id == trackId) {
      RadioFinishedPlays.instance.markFinished(radioId, track);
    }
  }

  /// Whether the server is describing a play this device has already moved on
  /// from, which must never be loaded again.
  bool _isStaleServerTrack(Track serverTrack, String radioId) {
    if (RadioFinishedPlays.instance.isFinishedPlay(radioId, serverTrack)) {
      return true;
    }
    return isStaleRadioServerTrack(serverTrack.id, _recentlyAdvancedFrom);
  }

  Future<void> _handleTrackEnded() async {
    if (AudioPlayerService.handler.closedFromLiveCard) return;
    if (playerScreenActive || _advanceInFlight || _syncInFlight) return;
    if (stationSwitchInFlight) return;
    final radioId = _radioId;
    if (radioId == null) return;
    _advanceInFlight = true;
    final endedId = _currentTrackId;
    try {
      var res = await _radio.getNextTrack(radioId: radioId);
      RadioConnectionMonitor.instance.reportRequestResult(
        networkError: res.networkError,
      );
      if (res.noContent || res.track == null) return;

      if (endedId != null && res.track!.id == endedId) {
        final forced = await _radio.getNextTrack(
          radioId: radioId,
          force: true,
          after: endedId,
        );
        if (!forced.noContent && forced.track != null) {
          res = forced;
        }
      }

      final track = res.track;
      if (track == null || track.audioUrl.trim().isEmpty) return;
      if (_isStaleServerTrack(track, radioId)) return;

      _markAdvancedFrom(endedId, radioId);
      await _loadTrack(track, res, reportPlay: true, radioId: radioId);
    } finally {
      _advanceInFlight = false;
    }
  }

  Future<void> _syncCurrentTrack() async {
    if (AudioPlayerService.handler.closedFromLiveCard) return;
    if (playerScreenActive || _syncInFlight || _advanceInFlight) return;
    if (stationSwitchInFlight) return;
    final radioId = _radioId;
    if (radioId == null) return;
    _syncInFlight = true;
    try {
      await StationEventsService().switchStation(radioId);
      RadioPresenceService.instance.configure(radioId: radioId);

      final res = await _radio.getCurrentTrack(radioId: radioId);
      RadioConnectionMonitor.instance.reportRequestResult(
        networkError: res.networkError,
      );
      if (res.noContent || res.track == null) return;
      final serverTrack = res.track!;
      if (serverTrack.audioUrl.trim().isEmpty) return;

      if (_isStaleServerTrack(serverTrack, radioId)) {
        return;
      }

      final localId = _currentTrackId;
      final trackChanged = localId == null || localId != serverTrack.id;

      if (trackChanged) {
        final position = _player.position.inSeconds;
        final duration =
            _player.duration?.inSeconds ?? serverTrack.durationSeconds;
        if (localId != null &&
            isServerAheadMidSong(
              trackIdentityChanged: true,
              isPlaying: _player.playing,
              userPaused: AudioPlayerService.handler.userPaused,
              currentTimeSeconds: position,
              durationSeconds: duration,
            )) {
          return;
        }
        // Seconds from the end: the boundary handler is about to make this same
        // switch, so don't discard the buffer for a track that's finishing.
        // Requires audio to be actually flowing (`ready`) — a buffering-stalled
        // decoder never reaches the boundary handler, so it must hard-switch.
        final localDuration = _player.duration?.inSeconds;
        if (localId != null &&
            localDuration != null &&
            shouldDeferTrackSwitchToBoundary(
              localSeconds: position,
              durationSeconds: localDuration,
              isPlaying:
                  _player.playing &&
                  _player.processingState == ProcessingState.ready,
            )) {
          return;
        }
        _markAdvancedFrom(localId, radioId);
        await _loadTrack(
          serverTrack,
          res,
          reportPlay: localId != serverTrack.id,
          radioId: radioId,
        );
        return;
      }

      if (AudioPlayerService.handler.userPaused) return;
      if (AudioPlayerService.handler.silencedByOtherApp) return;

      await _applyDjOverlay(serverTrack);

      await _applyLiveSync(serverTrack);
    } finally {
      _syncInFlight = false;
    }
  }

  /// Reconcile local playback with the live timeline without glitching.
  ///
  /// Seeks are the audible failure mode on weak links — they drop the buffer
  /// and restart buffering — so [decideRadioSync] prefers a rate nudge and
  /// never seeks backwards mid-song.
  Future<void> _applyLiveSync(Track serverTrack) async {
    final decision = decideRadioSync(
      localSeconds: _player.position.inSeconds,
      targetSeconds: liveTargetSeconds(serverTrack),
      durationSeconds: durationOr(serverTrack),
      isBuffering: _player.processingState == ProcessingState.buffering,
      connectionDegraded: RadioConnectionMonitor.instance.current.isImpaired,
      currentSpeed: _player.speed,
    );

    switch (decision.action) {
      case RadioSyncAction.none:
        return;
      case RadioSyncAction.nudge:
        await _player.setSpeed(decision.speed);
      case RadioSyncAction.seek:
        final now = DateTime.now();
        if (now.difference(_lastSyncSeekAt).inSeconds < 30) return;
        _lastSyncSeekAt = now;
        if (_player.speed != 1.0) await _player.setSpeed(1.0);
        await _player.seek(Duration(seconds: decision.targetSeconds!));
    }
  }

  int durationOr(Track track) {
    return _player.duration?.inSeconds ?? track.durationSeconds;
  }

  /// True once this load no longer matches the station that is actually loaded
  /// (the listener retuned while the fetch or an earlier queued load was in
  /// flight). Applying it anyway would drag them back to the old station.
  bool Function() _staleStationCheck(
    String expectedRadioId, {
    int? tuneGeneration,
  }) {
    return () {
      if (tuneGeneration != null) return tuneGeneration != _tuneGeneration;
      if (stationSwitchInFlight) return true;
      final live = _radioId;
      return live != null && live != expectedRadioId;
    };
  }

  Future<void> _loadTrack(
    Track track,
    TrackFetchResult result, {
    required bool reportPlay,
    String? radioId,
    int? tuneGeneration,
  }) async {
    if (AudioPlayerService.handler.closedFromLiveCard) return;
    if (AudioPlayerService.handler.holdsExternalAudio) return;
    final effectiveRadioId =
        radioId ??
        _radioId ??
        env('RADIO_STATION_ID') ??
        _defaultBootstrapStationId;
    // Start where the song is *now*, not where it was when the server replied —
    // on a slow link those differ by seconds.
    final startAt = liveTargetSeconds(track);
    final bool applied;
    try {
      applied = await AudioPlayerService().loadSource(
        AudioSource.uri(
          Uri.parse(track.audioUrl),
          tag: MediaItem(
            id: track.id,
            title: track.title,
            artist: track.artistName,
            album: stationLabel(effectiveRadioId),
            artUri: BrandAssets.mediaArtUri(track.artworkUrl),
            extras: {
              'source': 'radio',
              'radioId': effectiveRadioId,
              'songId': track.id,
              if (track.playId != null && track.playId!.isNotEmpty)
                'playId': track.playId,
              if (track.artistId != null && track.artistId!.isNotEmpty)
                'artistId': track.artistId,
            },
          ),
        ),
        initialPosition: startAt > 0 ? Duration(seconds: startAt) : null,
        isStale: _staleStationCheck(
          effectiveRadioId,
          tuneGeneration: tuneGeneration,
        ),
      );
    } catch (_) {
      return;
    }
    if (!applied) return;
    if (AudioPlayerService.handler.holdsExternalAudio) return;
    _loadedTrack = track;
    // A stale rate from an interrupted catch-up must not carry into the new
    // song.
    if (_player.speed != 1.0) await _player.setSpeed(1.0);
    final handler = AudioPlayerService.handler;
    // Never hardcode volume to 1 — that blasts after temporary mutes/ducks.
    if (handler.silencedByOtherApp) {
      try {
        await _player.pause();
      } catch (_) {}
    } else if (handler.radioMutedByUser || handler.userPaused) {
      await handler.setUserPaused(true);
      await handler.applyOutputVolume();
      if (!_player.playing) {
        try {
          await _player.play();
        } catch (_) {}
      }
    } else {
      await handler.applyOutputVolume();
      await _player.play();
    }
    if (reportPlay) {
      unawaited(_radio.reportPlay(track.id, radioId: effectiveRadioId));
    }
    if (!playerScreenActive) {
      await _applyDjOverlay(track);
    }
  }
}
