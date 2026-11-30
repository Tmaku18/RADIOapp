import 'dart:async';

import 'package:audio_service/audio_service.dart';
import 'package:flutter/foundation.dart';
import 'package:just_audio/just_audio.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../core/services/audio_player_service.dart';
import '../../core/services/radio_connection_monitor.dart';
import '../../core/services/radio_service.dart';
import 'sample_seek.dart';

/// Flutter port of web [useDimensionPlayer.ts] — read-only mapping to bar UI.
class DimensionPlayerController extends ChangeNotifier {
  DimensionPlayerController() {
    _init();
  }

  final RadioService _radio = RadioService();
  final AudioPlayer _player = AudioPlayerService().player;
  static const _reactionKey = 'radio:reactionByVoteKey';

  StreamSubscription<PlayerState>? _playerSub;
  StreamSubscription<SequenceState?>? _seqSub;
  StreamSubscription<Duration>? _positionSub;
  Timer? _tempTimer;
  VoidCallback? _pausedListener;

  String? _selectedReaction;
  bool _isVoting = false;
  bool _isFavorite = false;
  bool _favoriteBusy = false;
  String? _favoriteSongId;
  int? _temperature;
  String _radioId = RadioService.defaultRadioId;

  bool get isVoting => _isVoting;
  bool get isFavorite => _isFavorite;
  bool get favoriteBusy => _favoriteBusy;
  String? get selectedReaction => _selectedReaction;
  int? get temperature => _temperature;

  MediaItem? get _media {
    final tag = _player.sequenceState.currentSource?.tag;
    return tag is MediaItem ? tag : null;
  }

  bool get hasTrack => _media != null;

  bool get isPlaying {
    final handler = AudioPlayerService.handler;
    return !handler.userPausedNotifier.value && _player.playerState.playing;
  }

  bool get showLiveBadge => hasTrack && isPlaying;

  RadioConnectionState get connectionState =>
      RadioConnectionMonitor.instance.current;

  /// True when the badge should read "reconnecting" rather than "live" — we are
  /// still playing buffered audio but can no longer vouch for being in sync.
  bool get isReconnecting => connectionState.isImpaired;

  SampleWindow? get _sampleWindow =>
      sampleWindowFromExtras(_media?.extras);

  double get progress => sampleProgress(
        position: _player.position,
        window: _sampleWindow,
        fileDuration: _player.duration,
      );

  String get elapsedLabel => _formatTime(_player.position);
  String get totalLabel {
    final d = _player.duration;
    return d != null ? _formatTime(d) : '—';
  }

  bool get canVote {
    final id = _media?.id;
    return id != null && id.isNotEmpty;
  }

  /// Song id suitable for Pro-Radio playlists (strips discover: prefixes).
  String? get playlistSongId {
    final media = _media;
    if (media == null) return null;
    final fromExtras = media.extras?['songId']?.toString().trim();
    if (fromExtras != null && fromExtras.isNotEmpty) return fromExtras;
    final id = media.id;
    if (id.startsWith('discover:')) {
      final rest = id.substring('discover:'.length).trim();
      return rest.isEmpty ? null : rest;
    }
    return id.isEmpty ? null : id;
  }

  String? get playlistSongTitle {
    final media = _media;
    if (media == null) return null;
    final title = media.title.trim();
    return title.isEmpty ? null : title;
  }

  String get shareRadioId {
    final fromExtras = _media?.extras?['radioId']?.toString().trim();
    if (fromExtras != null && fromExtras.isNotEmpty) return fromExtras;
    return _radioId;
  }

  String? get shareArtistId {
    final id = _media?.extras?['artistId']?.toString().trim();
    if (id == null || id.isEmpty) return null;
    return id;
  }

  String? get shareArtworkUrl {
    final uri = _media?.artUri?.toString().trim();
    if (uri == null || uri.isEmpty) return null;
    return uri;
  }

  /// The file the current player is actually reading, so a clip can bake that
  /// song in. Live HLS playlists cannot be saved this way.
  String? get captureAudioUrl {
    final source = _player.sequenceState.currentSource ?? _player.audioSource;
    if (source is! UriAudioSource) return null;
    final url = source.uri.toString();
    if (!url.startsWith('http')) return null;
    if (url.toLowerCase().contains('.m3u8')) return null;
    return url;
  }

  int? get captureDurationMs => _player.duration?.inMilliseconds;

  String? get shareArtistName {
    final name = _media?.artist?.trim();
    if (name == null || name.isEmpty) return null;
    return name;
  }

  bool get canSkip {
    final media = _media;
    if (media == null) return false;
    final extras = media.extras;
    if (extras != null) {
      if (extras['source'] == 'radio') return false;
      if (extras['radioId'] != null && extras['source'] != 'sample') {
        return false;
      }
      // Discover clips stay locked. Windowed samples can be scrubbed inside
      // the 30s slice even when the underlying file is longer.
      if (extras['noSeek'] == true && extras['sampleWindowMs'] == null) {
        return false;
      }
      if (extras['sampleWindowMs'] != null) return true;
    }
    final d = _player.duration;
    return d != null && d.inSeconds > 0;
  }

  Duration _boundedSeek(Duration target) {
    return clampSampleSeek(
      target: target,
      window: _sampleWindow,
      fileDuration: _player.duration,
    );
  }

  void _onPausedChanged() => notifyListeners();

  Future<void> _init() async {
    _playerSub = _player.playerStateStream.listen((_) => notifyListeners());
    // Live position updates so the bar's progress/seek slider tracks playback.
    _positionSub = _player.positionStream.listen((_) => notifyListeners());
    _seqSub = _player.sequenceStateStream.listen((_) {
      final tag = _player.sequenceState.currentSource?.tag;
      if (tag is MediaItem) {
        final extras = tag.extras;
        final nextRadioId = extras?['radioId']?.toString().trim();
        if (nextRadioId != null &&
            nextRadioId.isNotEmpty &&
            nextRadioId != _radioId) {
          _radioId = nextRadioId;
        }
      }
      notifyListeners();
      _loadStoredReaction();
      unawaited(_refreshFavorite());
      unawaited(_refreshTemperature());
    });
    _pausedListener = _onPausedChanged;
    AudioPlayerService.handler.userPausedNotifier.addListener(_onPausedChanged);
    RadioConnectionMonitor.instance.state.addListener(_onPausedChanged);
    _tempTimer = Timer.periodic(const Duration(seconds: 15), (_) {
      unawaited(_refreshTemperature());
    });
    await _loadStoredReaction();
    await _refreshFavorite();
    await _refreshTemperature();
  }

  Future<void> _refreshFavorite() async {
    final id = _media?.id;
    if (id == null || id.isEmpty) {
      _isFavorite = false;
      _favoriteSongId = null;
      notifyListeners();
      return;
    }
    if (_favoriteSongId == id && _favoriteBusy) return;
    _favoriteSongId = id;
    try {
      _isFavorite = await _radio.isFavorited(id);
    } catch (_) {
      // Keep last known state on transient failures.
    }
    if (_favoriteSongId == id) notifyListeners();
  }

  Future<void> toggleFavorite() async {
    final media = _media;
    if (media == null || _favoriteBusy) return;
    final songId = media.id;
    if (songId.isEmpty) return;
    final next = !_isFavorite;
    _favoriteBusy = true;
    _isFavorite = next;
    notifyListeners();
    try {
      if (next) {
        await _radio.favorite(songId);
      } else {
        await _radio.unfavorite(songId);
      }
      _isFavorite = next;
    } catch (_) {
      // Revert — do not leave a filled star when the API did not save.
      _isFavorite = !next;
    } finally {
      _favoriteBusy = false;
      notifyListeners();
    }
  }

  Future<void> _refreshTemperature() async {
    try {
      final res = await _radio.getCurrentTrack(radioId: _radioId);
      RadioConnectionMonitor.instance.reportRequestResult(
        networkError: res.networkError,
      );
      // A dropped request tells us nothing about the crowd's reaction — keep
      // the last reading rather than blanking the gauge on a weak connection.
      if (res.networkError) return;
      final track = res.track;
      if (track == null) {
        _temperature = null;
      } else {
        _temperature = track.temperaturePercent.round().clamp(0, 100);
      }
      notifyListeners();
    } catch (_) {}
  }

  Future<void> _loadStoredReaction() async {
    final media = _media;
    if (media == null) {
      _selectedReaction = null;
      notifyListeners();
      return;
    }
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString(_reactionKey);
    if (raw == null) return;
    // Simple key per song id
    _selectedReaction = prefs.getString('$_reactionKey:${media.id}');
    notifyListeners();
  }

  Future<void> togglePlay() async {
    final handler = AudioPlayerService.handler;
    if (isPlaying) {
      await handler.setUserPaused(true, fromUser: true);
    } else {
      await handler.setUserPaused(false, fromUser: true);
      if (!_player.playerState.playing) {
        await _player.play();
      }
    }
    notifyListeners();
  }

  Future<void> seekPrev() async {
    if (!canSkip) return;
    await _player.seek(_boundedSeek(_player.position - const Duration(seconds: 10)));
  }

  Future<void> seekNext() async {
    if (!canSkip) return;
    await _player.seek(_boundedSeek(_player.position + const Duration(seconds: 10)));
  }

  Future<void> seekToProgress(double percent) async {
    if (!canSkip) return;
    final window = _sampleWindow;
    if (window != null && window.span.inMilliseconds > 0) {
      final target = window.start +
          Duration(
            milliseconds: (window.span.inMilliseconds * percent / 100).round(),
          );
      await _player.seek(_boundedSeek(target));
      return;
    }
    final dur = _player.duration;
    if (dur == null) return;
    await _player.seek(
      _boundedSeek(
        Duration(milliseconds: (dur.inMilliseconds * percent / 100).round()),
      ),
    );
  }

  Future<void> setVolume(double percent) async {
    final level = (percent / 100).clamp(0.0, 1.0);
    // Keep handler base in sync so soft-pause / DJ duck restore the same level
    // instead of jumping to a stale default (often 1.0 → blast).
    await AudioPlayerService.handler.setBaseMusicVolume(level);
    notifyListeners();
  }

  Future<void> submitReaction(String reaction) async {
    final media = _media;
    if (media == null || _isVoting) return;
    _isVoting = true;
    notifyListeners();
    try {
      final result = await _radio.submitReaction(
        songId: media.id,
        reaction: reaction,
      );
      final server = result?['reaction']?.toString();
      if (server == 'fire' || server == 'shit') {
        _selectedReaction = server;
        final prefs = await SharedPreferences.getInstance();
        await prefs.setString('$_reactionKey:${media.id}', server!);
      }
      await _refreshTemperature();
    } finally {
      _isVoting = false;
      notifyListeners();
    }
  }

  String _formatTime(Duration d) {
    final mins = d.inMinutes;
    final secs = d.inSeconds % 60;
    return '$mins:${secs.toString().padLeft(2, '0')}';
  }

  @override
  void dispose() {
    _playerSub?.cancel();
    _seqSub?.cancel();
    _positionSub?.cancel();
    if (_pausedListener != null) {
      AudioPlayerService.handler.userPausedNotifier
          .removeListener(_pausedListener!);
      RadioConnectionMonitor.instance.state.removeListener(_pausedListener!);
    }
    _tempTimer?.cancel();
    super.dispose();
  }
}

/// Singleton for app-wide dimension bar.
final dimensionPlayerController = DimensionPlayerController();
