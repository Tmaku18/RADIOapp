import 'dart:async';

import 'package:audio_service/audio_service.dart';
import 'package:flutter/foundation.dart';
import 'package:just_audio/just_audio.dart';

import '../brand/brand_assets.dart';
import '../radio/station_catalog.dart';
import 'audio_player_service.dart';
import 'webrtc_audio_session.dart';
import 'whep_player.dart';

/// App-wide audio handler that owns two [AudioPlayer]s so the live DJ voice
/// can be layered on top of the radio music:
///
///  * [music] is the primary/content player (radio, discography previews,
///    Discover clips, Refinery, etc.). It drives the lock-screen notification.
///  * [voice] plays the DJ talk-over (HLS) concurrently while [music] is ducked.
///
/// We intentionally do NOT use `just_audio_background` because it replaces
/// just_audio's platform interface with a single-player implementation, which
/// makes a second simultaneous player impossible. A custom [BaseAudioHandler]
/// lets us run two plain just_audio players that mix through the OS audio mixer
/// on both Android and iOS, while we re-broadcast the music player's state and
/// metadata to `audio_service` for the lock screen / media notification.
class NetworxAudioHandler extends BaseAudioHandler with SeekHandler {
  NetworxAudioHandler() {
    // Guarantee a known full-volume baseline for the radio music. Without this
    // the music could be perceived as quiet (notably quieter than web).
    music.setVolume(1.0);
    _wireMusicToNotification();
    _wireMusicFailureDetection();
    _wireVoiceAutoRestore();
    _wireExternalAudioHold();
    // If the WHEP mic connection dies for good (DJ vanished without mic_off),
    // restore the music instead of leaving it ducked with no voice.
    whepVoice.onPermanentFailure = () {
      if (_overlayActive) {
        _overlayActive = false;
        _overlayUrl = null;
        if (!_userPaused) {
          music.setVolume(_baseMusicVolume);
        }
      }
    };
  }

  /// Primary content player (radio + previews). Exposed via
  /// `AudioPlayerService().player` so existing screens keep working unchanged.
  ///
  /// A generous buffer is configured so transient CPU/network stalls don't
  /// starve the audio sink (heard as glitches / cut-outs). ExoPlayer keeps up
  /// to a minute buffered and requires several seconds before resuming after a
  /// rebuffer, which smooths over momentary hiccups.
  final AudioPlayer music = AudioPlayer(
    audioLoadConfiguration: const AudioLoadConfiguration(
      androidLoadControl: AndroidLoadControl(
        minBufferDuration: Duration(seconds: 30),
        maxBufferDuration: Duration(seconds: 60),
        // Lower start threshold so station switches begin playback sooner; the
        // larger min/max buffers still protect against mid-song stalls.
        bufferForPlaybackDuration: Duration(seconds: 2),
        bufferForPlaybackAfterRebufferDuration: Duration(seconds: 5),
        prioritizeTimeOverSizeThresholds: true,
      ),
      darwinLoadControl: DarwinLoadControl(
        preferredForwardBufferDuration: Duration(seconds: 30),
      ),
    ),
  );

  /// Secondary player used only for the DJ voice-over overlay (legacy HLS /
  /// soundboard clip URLs).
  final AudioPlayer voice = AudioPlayer();

  /// WebRTC receiver for WHEP talk-over streams. Cloudflare only supports
  /// WebRTC playback for WHIP-published DJ mics (no HLS is generated), so the
  /// live booth overlay plays through this instead of [voice].
  final WhepPlayer whepVoice = WhepPlayer();

  /// User-facing music volume (0..1) to restore to after a DJ talk-over ends.
  double _baseMusicVolume = 1.0;

  bool _overlayActive = false;
  String? _overlayUrl;
  double _overlayDuckVolume = 0.25;
  bool _userPaused = false;

  /// Set only when the listener mutes. Song changes and leaving the app must
  /// not clear this. Cleared when they unmute from the player or lock screen.
  bool _radioMutedByUser = false;
  DateTime? _ignoreControlUntil;

  bool get radioMutedByUser => _radioMutedByUser;

  bool get _inSourceSwap =>
      _ignoreControlUntil != null &&
      DateTime.now().isBefore(_ignoreControlUntil!);

  /// just_audio and the system both send play/pause while a new song is loading.
  void armMuteHoldThroughSourceSwap() {
    _ignoreControlUntil = DateTime.now().add(const Duration(seconds: 4));
    if (!_radioMutedByUser && !_userPaused) return;
    for (final ms in [200, 700, 1500, 3000]) {
      Future<void>.delayed(Duration(milliseconds: ms), () {
        if (_radioMutedByUser || _userPaused) {
          unawaited(music.setVolume(0));
        }
      });
    }
  }

  bool _suppressVoiceOverlay = false;

  /// Outside players (Discover video, a recorded take, a guest clip) that must
  /// be the only audible sound. While this is above zero the radio is hard
  /// paused, not merely muted, so a session change cannot bring it back.
  int _externalAudioHolds = 0;
  bool _resumeRadioAfterExternal = false;
  bool _externalSilenceActive = false;

  /// True when the listener tapped pause — audio is paused and muted until resume.
  bool get userPaused => _userPaused;

  /// Another app (Spotify, a phone call, a video) took the audio session.
  /// The station stays paused, and the lock-screen card shows that pause,
  /// until the interruption ends or the listener presses play.
  bool _silencedByOtherApp = false;

  bool get silencedByOtherApp => _silencedByOtherApp;

  void setSilencedByOtherApp(bool silenced) {
    if (_silencedByOtherApp == silenced) return;
    _silencedByOtherApp = silenced;
    _broadcastMusicState(
      PlaybackEvent(
        processingState: music.processingState,
        updatePosition: music.position,
        bufferedPosition: music.bufferedPosition,
        currentIndex: music.currentIndex,
      ),
    );
  }

  /// Last non-muted music level the listener chose (0..1).
  double get baseMusicVolume => _baseMusicVolume;

  final ValueNotifier<bool> userPausedNotifier = ValueNotifier(false);

  /// Bumps when the listener starts the radio. Feed clips and other players
  /// listen and go silent so the two never play at the same time.
  final ValueNotifier<int> radioTakeover = ValueNotifier(0);

  /// Android Auto / a shared station link asks the app to retune.
  Future<void> Function(String stationId)? onTuneStation;

  /// Invoked when the music player dies mid-playback — a dropped transfer, or
  /// an expired signed URL returning 403. The handler deliberately does not
  /// know how to recover (that needs a fresh URL from the radio API), so
  /// [RadioBackgroundSyncService] installs the recovery routine here.
  Future<void> Function()? onMusicPlaybackFailure;

  /// Guards against a burst of events firing several recoveries at once.
  bool _recoveringMusic = false;

  /// Set while the listener deliberately stops playback (e.g. swiping away the
  /// media notification). That also lands the player in `idle`, and restarting
  /// radio there would override an explicit stop.
  bool _stoppedByUser = false;

  /// The listener swiped the lock-screen card away. The station stays stopped
  /// until they press play in the app. A system play command must not undo it.
  bool _closedFromLiveCard = false;

  bool get closedFromLiveCard => _closedFromLiveCard;

  MediaItem _withBrandArtwork(MediaItem item) {
    final uri = item.artUri?.toString();
    if (uri != null && !BrandAssets.isDeprecatedArtwork(uri)) {
      return item;
    }
    return item.copyWith(artUri: BrandAssets.mediaArtUri(uri));
  }

  /// Mirror the music player's state + current [MediaItem] into `audio_service`
  /// so the system media notification shows track info and play/pause works.
  void _wireMusicToNotification() {
    music.playbackEventStream.listen(
      _broadcastMusicState,
      onError: (Object _, StackTrace _) {
        // Keep the notification responsive even if the stream errors.
      },
    );
    music.durationStream.listen((duration) {
      final current = mediaItem.valueOrNull;
      if (current != null && duration != null) {
        mediaItem.add(current.copyWith(duration: duration));
      }
    });
    music.sequenceStateStream.listen((state) {
      final source = state.currentSource;
      final tag = source?.tag;
      if (tag is MediaItem) {
        final branded = _withBrandArtwork(tag);
        final duration = music.duration;
        mediaItem.add(
          duration != null ? branded.copyWith(duration: duration) : branded,
        );
      }
    });
  }

  /// Detect a music stream that has died rather than ended.
  ///
  /// Radio songs are progressive HTTPS transfers, so a network drop or an
  /// expired signed URL kills playback with no recovery of its own. Two signals
  /// matter: an error on the playback event stream, and an unexpected fall to
  /// `idle` while we believed we were playing. `completed` is excluded — that is
  /// a normal end of song and the sync services rotate the queue for it.
  void _wireMusicFailureDetection() {
    music.playbackEventStream.listen(
      (_) {},
      onError: (Object _, StackTrace _) => _handleMusicFailure(),
    );
    music.processingStateStream.listen((state) {
      // Any progress past idle means a new source took hold, so an earlier
      // deliberate stop is no longer in effect.
      if (state != ProcessingState.idle) {
        _stoppedByUser = false;
        return;
      }
      // A source swap passes through idle on its way to loading.
      if (AudioPlayerService.isLoadingSource) return;
      // Nothing loaded yet (cold start) is not a failure.
      if (music.audioSource == null) return;
      _handleMusicFailure();
    });
  }

  void _handleMusicFailure() {
    final recover = onMusicPlaybackFailure;
    if (recover == null || _recoveringMusic || _stoppedByUser) return;
    _recoveringMusic = true;
    unawaited(
      recover().whenComplete(() {
        _recoveringMusic = false;
      }),
    );
  }

  /// Safety net: if the DJ voice player stops, completes, or errors out (e.g. a
  /// missed `mic_off`, the live HLS ending, or a network drop), make sure the
  /// music is restored to the user's base volume. Otherwise a ducked overlay
  /// that is no longer audible would leave the radio stuck playing quietly.
  /// True when the active overlay streams over WebRTC (WHEP) rather than the
  /// just_audio [voice] player.
  bool get _overlayIsWhep => _overlayUrl?.contains('/webRTC/play') ?? false;

  void _wireVoiceAutoRestore() {
    voice.playerStateStream.listen(
      (state) {
        final hasStopped =
            !state.playing &&
            (state.processingState == ProcessingState.idle ||
                state.processingState == ProcessingState.completed);
        // WHEP overlays don't use the just_audio voice player, so its idle
        // state says nothing about the live talk-over.
        if (hasStopped && _overlayActive && !_overlayIsWhep) {
          _overlayActive = false;
          _overlayUrl = null;
          if (!_userPaused) {
            music.setVolume(_baseMusicVolume);
          }
        }
      },
      onError: (Object _, StackTrace _) {
        if (_overlayActive && !_overlayIsWhep) {
          _overlayActive = false;
          _overlayUrl = null;
          if (!_userPaused) {
            music.setVolume(_baseMusicVolume);
          }
        }
      },
    );
  }

  void _broadcastMusicState(PlaybackEvent event) {
    final playing = music.playing && !_userPaused && !_silencedByOtherApp;
    playbackState.add(
      playbackState.value.copyWith(
        controls: [
          if (playing) MediaControl.pause else MediaControl.play,
          MediaControl.stop,
        ],
        systemActions: const {
          MediaAction.seek,
          MediaAction.seekForward,
          MediaAction.seekBackward,
        },
        androidCompactActionIndices: const [0],
        processingState: _mapProcessingState(music.processingState),
        playing: playing,
        updatePosition: music.position,
        bufferedPosition: music.bufferedPosition,
        speed: music.speed,
        queueIndex: event.currentIndex,
      ),
    );
  }

  AudioProcessingState _mapProcessingState(ProcessingState state) {
    switch (state) {
      case ProcessingState.idle:
        return AudioProcessingState.idle;
      case ProcessingState.loading:
        return AudioProcessingState.loading;
      case ProcessingState.buffering:
        return AudioProcessingState.buffering;
      case ProcessingState.ready:
        return AudioProcessingState.ready;
      case ProcessingState.completed:
        return AudioProcessingState.completed;
    }
  }

  // --- Media notification controls delegate to the music player ---

  /// Apply the correct audible music level for the current pause/overlay state.
  Future<void> applyOutputVolume() async {
    if (_userPaused) {
      await music.setVolume(0);
      return;
    }
    if (_overlayActive) {
      await music.setVolume(_overlayDuckVolume);
      return;
    }
    await music.setVolume(_baseMusicVolume.clamp(0.0, 1.0));
  }

  void _wireExternalAudioHold() {
    music.playerStateStream.listen((state) {
      if (_externalAudioHolds > 0 && state.playing && !_externalSilenceActive) {
        unawaited(_forceExternalSilence());
      }
    });
    music.volumeStream.listen((volume) {
      if (_radioMutedByUser && volume > 0.001) {
        unawaited(music.setVolume(0));
        return;
      }
      if (_externalAudioHolds > 0 &&
          volume > 0.001 &&
          !_externalSilenceActive) {
        unawaited(music.setVolume(0));
      }
    });
  }

  /// True while a clip, video, or other player owns the output.
  ///
  /// Live sync must not call [AudioPlayer.play] or seek during this window.
  /// A silent "keep the stream live" play still grabs the iOS audio unit and
  /// the camera recording then fails.
  bool get holdsExternalAudio => _externalAudioHolds > 0;

  /// Silence live radio for another player. Pair every call with
  /// [releaseExternalAudio]. If something starts the station again while held,
  /// it is paused again.
  void holdForExternalAudio() {
    if (_externalAudioHolds == 0) {
      _resumeRadioAfterExternal =
          music.playing && !_userPaused && music.volume > 0.001;
    }
    _externalAudioHolds++;
    unawaited(_forceExternalSilence());
  }

  /// Re-apply the hard pause after a camera session hands audio back to music.
  Future<void> reassertExternalSilence() => _forceExternalSilence();

  Future<void> _forceExternalSilence() async {
    if (_externalAudioHolds <= 0 || _externalSilenceActive) return;
    _externalSilenceActive = true;
    try {
      if (!_userPaused) {
        await setUserPaused(true);
      }
      await music.setVolume(0);
      try {
        await music.pause();
      } catch (_) {}
      try {
        await voice.pause();
        await voice.setVolume(0);
      } catch (_) {}
      whepVoice.setMuted(true);
    } finally {
      _externalSilenceActive = false;
    }
  }

  /// The listener started the radio. Drop every external hold and tell those
  /// players to go silent before the station comes back.
  void _yieldExternalAudio() {
    _externalAudioHolds = 0;
    _resumeRadioAfterExternal = false;
    radioTakeover.value++;
  }

  /// Drop one hold. Radio resumes only when the last hold is gone and it was
  /// actually playing before the first hold.
  void releaseExternalAudio() {
    if (_externalAudioHolds <= 0) return;
    _externalAudioHolds--;
    if (_externalAudioHolds > 0) return;
    final resume = _resumeRadioAfterExternal;
    _resumeRadioAfterExternal = false;
    if (!resume) return;
    unawaited(setUserPaused(false));
  }

  /// "Pause" the radio = stay live but mute. The music stream keeps playing and
  /// advancing on the live server timeline (so every device stays in sync); we
  /// only silence the output. Unmuting rejoins instantly with no catch-up. The
  /// DJ voice overlay is paused+muted since it shouldn't accumulate while muted.
  Future<void> setUserPaused(bool paused, {bool fromUser = false}) async {
    if (!paused && _closedFromLiveCard && !fromUser) return;
    if (!paused && fromUser) _closedFromLiveCard = false;
    if (fromUser) _radioMutedByUser = paused;
    if (!paused) _silencedByOtherApp = false;
    // A listener pressing play takes the output back. Automatic resumes do
    // not, so a feed clip can keep the station quiet until they ask for it.
    if (!paused && fromUser) {
      _yieldExternalAudio();
    }
    if (!paused && _externalAudioHolds > 0) {
      await _forceExternalSilence();
      return;
    }
    if (paused && !_userPaused && !_overlayActive) {
      // Remember the level the listener was actually hearing so resume doesn't
      // jump to a stale/default 1.0 after temporary mutes (Discover record, etc.).
      final current = music.volume;
      if (current > 0) {
        _baseMusicVolume = current.clamp(0.0, 1.0);
      }
    }
    _userPaused = paused;
    userPausedNotifier.value = paused;
    if (paused) {
      // Do NOT pause the music — keep it playing silently so it never drifts
      // off the live position.
      await music.setVolume(0);
      whepVoice.setMuted(true);
      try {
        await voice.pause();
        await voice.setVolume(0);
      } catch (_) {}
    } else {
      await applyOutputVolume();
      whepVoice.setMuted(false);
      try {
        if (_overlayActive && !_overlayIsWhep) {
          await voice.setVolume(1.0);
        }
      } catch (_) {}
      await music.play();
    }
    _broadcastMusicState(
      PlaybackEvent(
        processingState: music.processingState,
        updatePosition: music.position,
      ),
    );
  }

  @override
  Future<void> play() async {
    // Swiping the live card away closed the station. The iPhone player must
    // not start it again.
    if (_closedFromLiveCard) return;
    // The system sends play() when a song changes and when the app is closed.
    // That must not undo a mute, or start the station over Spotify. The
    // listener unmutes from the player or the lock-screen mute button.
    if (_silencedByOtherApp ||
        _radioMutedByUser ||
        (_userPaused && _inSourceSwap)) {
      await applyOutputVolume();
      return;
    }
    await setUserPaused(false);
  }

  MediaItem _stationMediaItem(StationOption station) {
    return MediaItem(
      id: station.id,
      title: station.genre,
      album: 'NetworX Radio',
      playable: true,
      extras: const <String, dynamic>{'source': 'station'},
    );
  }

  @override
  Future<List<MediaItem>> getChildren(
    String parentMediaId, [
    Map<String, dynamic>? options,
  ]) async {
    if (parentMediaId == AudioService.browsableRootId) {
      return [
        for (final station in kStationCatalog) _stationMediaItem(station),
      ];
    }
    if (parentMediaId == AudioService.recentRootId) {
      final current = mediaItem.valueOrNull;
      return current == null ? const [] : [current];
    }
    return const [];
  }

  @override
  Future<MediaItem?> getMediaItem(String mediaId) async {
    final station = stationById(mediaId);
    if (station != null) return _stationMediaItem(station);
    final current = mediaItem.valueOrNull;
    if (current?.id == mediaId) return current;
    return null;
  }

  @override
  Future<void> playFromMediaId(
    String mediaId, [
    Map<String, dynamic>? extras,
  ]) async {
    if (stationById(mediaId) != null) {
      final tune = onTuneStation;
      if (tune != null) await tune(mediaId);
      return;
    }
    if (mediaItem.valueOrNull?.id == mediaId) {
      await play();
    }
  }

  @override
  Future<void> pause() async {
    // Loading the next song sends a pause that is not the listener's mute.
    if (_inSourceSwap) return;
    await setUserPaused(true, fromUser: true);
  }

  @override
  Future<void> seek(Duration position) => music.seek(position);

  @override
  Future<void> stop() async {
    _stoppedByUser = true;
    await stopVoiceOverlay();
    await music.stop();
    await super.stop();
  }

  /// Swipe-away of the lock-screen card. Stop the session so iOS drops the
  /// system player instead of starting the station.
  Future<void> closeFromLiveCard() async {
    if (_closedFromLiveCard && !music.playing) return;
    _closedFromLiveCard = true;
    _radioMutedByUser = true;
    _userPaused = true;
    userPausedNotifier.value = true;
    await stop();
  }

  // --- DJ voice-over overlay API ---

  /// Remember the user's chosen music volume so we can restore it when a DJ
  /// talk-over finishes. If an overlay is active we keep the ducked level and
  /// only update the stored base.
  Future<void> setBaseMusicVolume(double volume) async {
    _baseMusicVolume = volume.clamp(0.0, 1.0);
    if (_userPaused) {
      await music.setVolume(0);
      return;
    }
    if (!_overlayActive) {
      await music.setVolume(_baseMusicVolume);
    }
  }

  /// Fully stop the just_audio output unit while THIS device captures the mic
  /// for WebRTC (DJ booth / go-live). Soft-pause alone keeps the player
  /// rendering at volume 0, which on iOS keeps the shared audio session busy
  /// and can make the WebRTC voice-processing unit capture pure silence —
  /// listeners then get ducked music with no voice. Resume happens via
  /// `setUserPaused(false)` (music.play()); the radio background sync re-seeks
  /// any drift on its next tick.
  Future<void> hardPauseMusicForCapture() async {
    try {
      await music.pause();
    } catch (_) {}
    try {
      await voice.pause();
    } catch (_) {}
  }

  /// Drop the music player's audio unit so the camera can record.
  ///
  /// Pause leaves the decoder attached. On iOS that keeps the shared session
  /// busy, the camera's writer never gets samples, and the take fails.
  /// [stop] keeps the current source so a later [play] can resume it.
  Future<void> releasePlaybackForCapture() async {
    try {
      await music.stop();
    } catch (_) {}
    try {
      await voice.stop();
    } catch (_) {}
  }

  /// True while THIS device is publishing the DJ booth mic (admin DJ Booth
  /// screen). The booth admin must never play their own talk-over back:
  /// starting the WHEP overlay reconfigures the shared iOS audio session
  /// mid-WHIP-publish, which kills the outgoing mic capture — listeners then
  /// get ducked music but silence. It would also echo the admin's own voice.
  bool get suppressVoiceOverlay => _suppressVoiceOverlay;

  Future<void> setSuppressVoiceOverlay(bool suppress) async {
    _suppressVoiceOverlay = suppress;
    if (suppress && (_overlayActive || whepVoice.isActive)) {
      await stopVoiceOverlay();
    }
  }

  /// Duck the music and start playing the DJ voice [url] layered on top.
  /// WHEP URLs (`…/webRTC/play`) stream over WebRTC; anything else uses the
  /// legacy just_audio path. Safe to call repeatedly; restarts only when the
  /// source URL changes.
  Future<void> startVoiceOverlay(String url, {double duckVolume = 0.25}) async {
    if (_userPaused) return;
    if (_suppressVoiceOverlay) return;

    final duck = duckVolume.clamp(0.0, 1.0);
    _overlayDuckVolume = duck;

    if (url.contains('/webRTC/play')) {
      // Already connected to this talk-over: just (re)apply the duck level.
      if (_overlayUrl == url &&
          whepVoice.isActive &&
          whepVoice.hasRemoteAudio) {
        _overlayActive = true;
        await music.setVolume(duck);
        return;
      }
      // Make sure the legacy overlay player isn't also running.
      try {
        await voice.stop();
      } catch (_) {}
      _overlayUrl = url;
      try {
        // iOS: music/`playback` session silences remote WebRTC audio — switch
        // before negotiating WHEP so the talk-over is actually audible.
        await WebRtcAudioSession.prepareForReceive();
        whepVoice.setMuted(false);
        await whepVoice.start(url);
        if (!whepVoice.hasRemoteAudio) {
          // Cloudflare still warming — leave music full and clear so the next
          // mic_on / poll retries instead of staying ducked forever.
          _overlayUrl = null;
          _overlayActive = false;
          await whepVoice.stop();
          await WebRtcAudioSession.restoreMusic();
          return;
        }
        await music.setVolume(duck);
        _overlayActive = true;
      } catch (_) {
        _overlayUrl = null;
        _overlayActive = false;
        await whepVoice.stop();
        await music.setVolume(_baseMusicVolume);
        try {
          await WebRtcAudioSession.restoreMusic();
        } catch (_) {}
      }
      return;
    }

    // Already streaming this talk-over: just (re)apply the duck level.
    if (_overlayUrl == url && voice.playing) {
      _overlayActive = true;
      await music.setVolume(duck);
      return;
    }

    await whepVoice.stop();
    _overlayUrl = url;
    try {
      await voice.setAudioSource(AudioSource.uri(Uri.parse(url)));
      await voice.setVolume(1.0);
      // Duck the music only once the live stream actually loads. A live HLS
      // manifest can 404 during Cloudflare warm-up; ducking before it is ready
      // would leave listeners with quiet music and no voice. The periodic radio
      // sync (and realtime mic_on) retry until the stream is up.
      await music.setVolume(duck);
      _overlayActive = true;
      await voice.play();
    } catch (_) {
      // Stream not ready yet: clear state so the next attempt retries cleanly
      // and keep the music at full volume in the meantime.
      _overlayUrl = null;
      _overlayActive = false;
      await music.setVolume(_baseMusicVolume);
    }
  }

  /// Adjust the duck level while a talk-over is live (admin moved the slider).
  Future<void> setDuckVolume(double duckVolume) async {
    _overlayDuckVolume = duckVolume.clamp(0.0, 1.0);
    if (_overlayActive) {
      await music.setVolume(_overlayDuckVolume);
    }
  }

  /// Stop the DJ voice-over and restore the music to the user's base volume.
  Future<void> stopVoiceOverlay() async {
    final wasWhep = _overlayIsWhep || whepVoice.isActive;
    _overlayActive = false;
    _overlayUrl = null;
    await whepVoice.stop();
    try {
      await voice.stop();
    } catch (_) {
      // Ignore stop failures on an already-idle overlay player.
    }
    // Respect soft-pause / user mute — never blast music back on while muted.
    await applyOutputVolume();
    if (wasWhep) {
      try {
        await WebRtcAudioSession.restoreMusic();
      } catch (_) {}
    }
  }

  Future<void> dispose() async {
    await whepVoice.stop();
    await voice.dispose();
    await music.dispose();
  }
}
