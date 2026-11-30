import 'dart:async';

import 'package:audio_service/audio_service.dart';
import 'package:audio_session/audio_session.dart';
import 'package:just_audio/just_audio.dart';

import 'audio_handler.dart';
import 'webrtc_audio_session.dart';

/// App-wide audio entry point. Used by [PlayerScreen] (radio), [MiniPlayerBar],
/// artist profile playback, Discover, and Refinery so that playback persists
/// across tabs and only one music source plays at a time.
///
/// Backed by a single [NetworxAudioHandler] which owns the primary `music`
/// player (exposed here as [player]) plus a separate `voice` player for DJ
/// talk-overs. Screens that only need the music player keep using
/// `AudioPlayerService().player`; the DJ overlay is driven via
/// [AudioPlayerService.handler].
class AudioPlayerService {
  static final AudioPlayerService _instance = AudioPlayerService._internal();
  factory AudioPlayerService() => _instance;
  AudioPlayerService._internal();

  static NetworxAudioHandler? _handler;
  static bool _initialized = false;

  /// False in widget tests and before [ensureInitialized] finishes.
  static bool get isReady => _initialized;
  static Completer<void>? _sourceLoadGate;

  /// The primary content player (radio + previews).
  AudioPlayer get player => handler.music;

  /// True while a source swap is in flight. The player legitimately passes
  /// through `idle` during a load, so failure detection must ignore that window.
  static bool get isLoadingSource => _sourceLoadGate != null;

  /// The shared audio handler (use for DJ voice-over overlays).
  static NetworxAudioHandler get handler {
    final h = _handler;
    if (h == null) {
      throw StateError(
        'AudioPlayerService.ensureInitialized() must be awaited before use.',
      );
    }
    return h;
  }

  /// Serialize `setAudioSource` calls on the shared player so concurrent loads
  /// (e.g. radio startup vs Discover autoplay) don't throw "Loading interrupted".
  ///
  /// [isStale] is evaluated *after* the gate is acquired, immediately before the
  /// source is applied. Waiters do not resume in call order, so a load queued
  /// behind others can otherwise land last and leave the player on a source the
  /// caller has already abandoned — heard as the previous station's song
  /// continuing after a retune. Returns whether the source was applied.
  Future<bool> loadSource(
    AudioSource source, {
    Duration? initialPosition,
    bool Function()? isStale,
  }) async {
    var applied = false;
    await _runExclusiveSourceLoad(() async {
      if (isStale?.call() ?? false) return;
      final handler = AudioPlayerService.handler;
      handler.armMuteHoldThroughSourceSwap();
      await player.setAudioSource(source);
      if (initialPosition != null && initialPosition > Duration.zero) {
        await player.seek(initialPosition);
      }
      final tag = source is IndexedAudioSource ? source.tag : null;
      final radioTrack =
          tag is MediaItem && tag.extras?['source']?.toString() == 'radio';
      if (radioTrack && handler.radioMutedByUser) {
        await handler.setUserPaused(true);
      }
      applied = true;
    });
    return applied;
  }

  static Future<void> _runExclusiveSourceLoad(
    Future<void> Function() load,
  ) async {
    while (_sourceLoadGate != null) {
      final gate = _sourceLoadGate!;
      try {
        await gate.future;
      } catch (_) {}
    }

    final gate = Completer<void>();
    _sourceLoadGate = gate;
    try {
      await load();
    } finally {
      if (!gate.isCompleted) gate.complete();
      if (identical(_sourceLoadGate, gate)) {
        _sourceLoadGate = null;
      }
    }
  }

  /// Configure the audio session and stand up the background audio handler.
  /// Must be awaited during app startup before any playback.
  static Future<void> ensureInitialized() async {
    if (_initialized) return;
    final session = await AudioSession.instance;
    await session.configure(const AudioSessionConfiguration.music());

    _handler = await AudioService.init(
      builder: () => NetworxAudioHandler(),
      config: const AudioServiceConfig(
        androidNotificationChannelId: 'networx_radio_playback',
        androidNotificationChannelName: 'NETWORX Radio Playback',
        androidNotificationOngoing: true,
      ),
    );
    _initialized = true;
  }

  /// Switch to playAndRecord before WebRTC getUserMedia so iOS grants mic/cam
  /// instead of hanging on a music-only session held by the radio player.
  static Future<void> prepareForBroadcast() =>
      WebRtcAudioSession.prepareForBroadcast();

  /// Play-and-record routed to headphones, not the loudspeaker.
  static Future<void> prepareForHeadphoneBroadcast() =>
      WebRtcAudioSession.prepareForHeadphoneBroadcast();

  /// Prepare the AVAudioSession so WHEP / WebRTC *receive* audio is audible
  /// while radio music keeps playing.
  static Future<void> prepareForWebRtcReceive() =>
      WebRtcAudioSession.prepareForReceive();

  /// Restore the standard music session after camera/mic (`playAndRecord`) use
  /// so radio output returns to a normal route/gain instead of staying ducked.
  static Future<void> restoreMusicSession() async {
    await WebRtcAudioSession.restoreMusic();
    try {
      await handler.applyOutputVolume();
    } catch (_) {}
  }
}
