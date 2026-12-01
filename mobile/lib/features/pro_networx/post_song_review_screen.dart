import 'dart:async';
import 'dart:io';

import 'package:audio_session/audio_session.dart';
import 'package:flutter/material.dart';
import 'package:just_audio/just_audio.dart';
import 'package:video_player/video_player.dart';

import '../../core/services/audio_player_service.dart';
import '../../core/services/social_share.dart';
import '../../widgets/clip_window_sheet.dart';
import 'post_song_trim.dart';

/// What the composer should do after the Snapchat-style review.
class PostSongReviewResult {
  const PostSongReviewResult.use(this.videoPath) : rerecord = false;
  const PostSongReviewResult.rerecord() : videoPath = null, rerecord = true;

  final String? videoPath;
  final bool rerecord;
}

/// Full-screen playback of the take, with the chosen song section, and a
/// single row to re-record, trim, or keep it.
class PostSongReviewScreen extends StatefulWidget {
  const PostSongReviewScreen({
    super.key,
    required this.videoPath,
    required this.audioUrl,
    required this.audioStartMs,
    required this.songTitle,
  });

  final String videoPath;
  final String audioUrl;
  final int audioStartMs;
  final String songTitle;

  @override
  State<PostSongReviewScreen> createState() => _PostSongReviewScreenState();
}

class _PostSongReviewScreenState extends State<PostSongReviewScreen> {
  final AudioPlayer _audio = AudioPlayer(
    handleInterruptions: false,
    handleAudioSessionActivation: false,
  );

  VideoPlayerController? _video;
  String? _playablePath;
  bool _heldRadio = false;
  bool _ready = false;
  bool _playing = false;
  bool _scrubbing = false;
  bool _looping = false;
  bool _baking = false;
  String? _error;
  int _durationMs = 0;
  int _trimStartMs = 0;
  int _trimEndMs = 0;

  @override
  void initState() {
    super.initState();
    unawaited(_open());
  }

  @override
  void dispose() {
    _video?.removeListener(_onTick);
    unawaited(_video?.dispose() ?? Future<void>.value());
    unawaited(_audio.dispose());
    if (_heldRadio && AudioPlayerService.isReady) {
      _heldRadio = false;
      AudioPlayerService.handler.releaseExternalAudio();
    }
    super.dispose();
  }

  Future<void> _open() async {
    if (AudioPlayerService.isReady) {
      AudioPlayerService.handler.holdForExternalAudio();
      _heldRadio = true;
    }
    var path = widget.videoPath;
    try {
      path = await SocialShare.makePlayable(widget.videoPath);
    } catch (_) {}
    if (!mounted) return;
    _playablePath = path;
    final controller = VideoPlayerController.file(File(path));
    try {
      await controller.initialize();
      if (!mounted) {
        await controller.dispose();
        return;
      }
      final ms = controller.value.duration.inMilliseconds;
      final duration = ms <= 0 ? PostSongTrim.minTrimMs : ms;
      final window = PostSongTrim.clamp(
        startMs: 0,
        endMs: duration,
        durationMs: duration,
      );
      controller.addListener(_onTick);
      setState(() {
        _video = controller;
        _durationMs = duration;
        _trimStartMs = window.startMs;
        _trimEndMs = window.endMs;
        _ready = true;
      });
      final songReady = await _loadSong();
      if (!songReady && mounted) {
        setState(() {
          _error = 'The song preview did not start. You can still use the video.';
        });
      }
      await _playFrom(window.startMs);
    } catch (_) {
      await controller.dispose();
      if (!mounted) return;
      setState(() => _error = 'Could not play this recording.');
    }
  }

  void _onTick() {
    final video = _video;
    if (video == null || _scrubbing || _looping || _baking) return;
    final pos = video.value.position.inMilliseconds;
    if (_playing && pos >= _trimEndMs - 80) {
      _looping = true;
      unawaited(() async {
        try {
          await _playFrom(_trimStartMs);
        } finally {
          _looping = false;
        }
      }());
    }
  }

  /// The camera leaves the route in record mode. Switch back to playback,
  /// then load a local copy so a signed link does not have to stream.
  Future<bool> _loadSong() async {
    await _preparePlayback();
    try {
      final file = await SocialShare.downloadToTemp(widget.audioUrl);
      if (!mounted) return false;
      await _audio.setFilePath(file.path);
      await _audio.setVolume(0.8);
      return true;
    } catch (_) {}
    try {
      await _preparePlayback();
      await _audio.setUrl(widget.audioUrl);
      await _audio.setVolume(0.8);
      return true;
    } catch (_) {
      return false;
    }
  }

  Future<void> _preparePlayback() async {
    try {
      final session = await AudioSession.instance;
      await session.configure(
        AudioSessionConfiguration(
          avAudioSessionCategory: AVAudioSessionCategory.playback,
          avAudioSessionCategoryOptions:
              AVAudioSessionCategoryOptions.mixWithOthers,
          avAudioSessionMode: AVAudioSessionMode.defaultMode,
          androidAudioAttributes: const AndroidAudioAttributes(
            contentType: AndroidAudioContentType.music,
            usage: AndroidAudioUsage.media,
          ),
          androidAudioFocusGainType: AndroidAudioFocusGainType.gain,
        ),
      );
      await session.setActive(true);
    } catch (_) {}
  }

  Future<void> _playFrom(int videoMs) async {
    final video = _video;
    if (video == null) return;
    final last = _trimEndMs > _trimStartMs ? _trimEndMs - 1 : _trimStartMs;
    var at = videoMs;
    if (at < _trimStartMs) at = _trimStartMs;
    if (at > last) at = last;
    try {
      await video.seekTo(Duration(milliseconds: at));
      await video.play();
    } catch (_) {}
    try {
      await _audio.seek(Duration(milliseconds: widget.audioStartMs + at));
      await _audio.play();
    } catch (_) {}
    if (mounted) setState(() => _playing = true);
  }

  Future<void> _toggle() async {
    final video = _video;
    if (video == null || _baking) return;
    if (video.value.isPlaying) {
      try {
        await video.pause();
      } catch (_) {}
      try {
        await _audio.pause();
      } catch (_) {}
      if (mounted) setState(() => _playing = false);
      return;
    }
    var at = video.value.position.inMilliseconds;
    if (at < _trimStartMs || at >= _trimEndMs) at = _trimStartMs;
    await _playFrom(at);
  }

  void _onTrim(RangeValues values) {
    final next = PostSongTrim.clamp(
      startMs: values.start.round(),
      endMs: values.end.round(),
      durationMs: _durationMs,
    );
    _scrubbing = true;
    setState(() {
      _trimStartMs = next.startMs;
      _trimEndMs = next.endMs;
    });
    unawaited(_video?.seekTo(Duration(milliseconds: next.startMs)) ?? Future<void>.value());
  }

  Future<void> _onTrimEnd(RangeValues values) async {
    final next = PostSongTrim.clamp(
      startMs: values.start.round(),
      endMs: values.end.round(),
      durationMs: _durationMs,
    );
    _scrubbing = false;
    setState(() {
      _trimStartMs = next.startMs;
      _trimEndMs = next.endMs;
    });
    await _playFrom(next.startMs);
  }

  Future<void> _use() async {
    final videoPath = _playablePath;
    if (videoPath == null || _baking) return;
    setState(() {
      _baking = true;
      _error = null;
    });
    try {
      await _video?.pause();
      await _audio.pause();
    } catch (_) {}
    try {
      final song = await SocialShare.downloadToTemp(widget.audioUrl);
      final window = PostSongTrim.bake(
        sectionAudioStartMs: widget.audioStartMs,
        trimStartMs: _trimStartMs,
        trimEndMs: _trimEndMs,
      );
      final out = await SocialShare.attachAudio(
        videoPath: videoPath,
        audioPath: song.path,
        startMs: window.audioStartMs,
        durationMs: window.durationMs,
        videoStartMs: window.videoStartMs,
      );
      if (!mounted) return;
      Navigator.pop(context, PostSongReviewResult.use(out));
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _baking = false;
        _error = 'Could not add the song. Try again.';
      });
      unawaited(_playFrom(_trimStartMs));
    }
  }

  @override
  Widget build(BuildContext context) {
    final video = _video;
    final ready = _ready && video != null && video.value.isInitialized;
    return Scaffold(
      backgroundColor: Colors.black,
      body: Stack(
        fit: StackFit.expand,
        children: [
          if (ready)
            GestureDetector(
              onTap: _toggle,
              child: FittedBox(
                fit: BoxFit.cover,
                child: SizedBox(
                  width: video.value.size.width <= 0 ? 9 : video.value.size.width,
                  height: video.value.size.height <= 0 ? 16 : video.value.size.height,
                  child: VideoPlayer(video),
                ),
              ),
            )
          else
            const Center(child: CircularProgressIndicator(color: Colors.white)),
          if (ready && !_playing)
            const IgnorePointer(
              child: Center(
                child: Icon(Icons.play_arrow_rounded, color: Colors.white, size: 72),
              ),
            ),
          SafeArea(
            child: Stack(
              children: [
                Positioned(
                  top: 4,
                  left: 4,
                  child: IconButton(
                    onPressed: _baking ? null : () => Navigator.pop(context),
                    tooltip: 'Close',
                    icon: const Icon(Icons.close, color: Colors.white),
                  ),
                ),
                Positioned(
                  top: 16,
                  left: 56,
                  right: 16,
                  child: Text(
                    widget.songTitle,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      color: Colors.white,
                      fontWeight: FontWeight.w600,
                      shadows: [Shadow(blurRadius: 8, color: Colors.black)],
                    ),
                  ),
                ),
                Positioned(
                  left: 8,
                  right: 8,
                  bottom: 8,
                  child: _controls(ready),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _controls(bool ready) {
    final max = _durationMs <= 0 ? 1.0 : _durationMs.toDouble();
    var start = _trimStartMs.toDouble();
    var end = _trimEndMs.toDouble();
    if (start < 0) start = 0;
    if (end > max) end = max;
    if (start > max) start = max;
    if (end < start) end = start;
    final baked = PostSongTrim.bake(
      sectionAudioStartMs: widget.audioStartMs,
      trimStartMs: _trimStartMs,
      trimEndMs: _trimEndMs,
    );
    final songStart = clipFmtTime(baked.audioStartMs / 1000);
    final songEnd = clipFmtTime((baked.audioStartMs + baked.durationMs) / 1000);
    final songLength = clipFmtLen(baked.durationMs / 1000);
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.only(bottom: 6, left: 8, right: 8),
          child: Text.rich(
            TextSpan(
              style: const TextStyle(
                color: Colors.white,
                fontSize: 12,
                fontFeatures: [FontFeature.tabularFigures()],
              ),
              children: [
                const TextSpan(text: 'Song '),
                TextSpan(
                  text: songStart,
                  style: const TextStyle(
                    color: kClipStartColor,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                const TextSpan(text: ' – '),
                TextSpan(
                  text: songEnd,
                  style: const TextStyle(
                    color: kClipEndColor,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                TextSpan(text: '  ($songLength)'),
              ],
            ),
          ),
        ),
        if (_error != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 4, left: 8, right: 8),
            child: Text(
              _error!,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(color: Colors.redAccent, fontSize: 12),
            ),
          ),
        DecoratedBox(
          decoration: BoxDecoration(
            color: Colors.black54,
            borderRadius: BorderRadius.circular(28),
          ),
          child: Row(
            children: [
              IconButton(
                tooltip: 'Re-record',
                onPressed: !ready || _baking
                    ? null
                    : () => Navigator.pop(
                          context,
                          const PostSongReviewResult.rerecord(),
                        ),
                icon: const Icon(Icons.refresh, color: Colors.white),
              ),
              Text(
                PostSongTrim.clock(_trimStartMs),
                style: const TextStyle(
                  color: Colors.white,
                  fontSize: 12,
                  fontFeatures: [FontFeature.tabularFigures()],
                ),
              ),
              Expanded(
                child: SizedBox(
                  height: 36,
                  child: SliderTheme(
                    data: SliderTheme.of(context).copyWith(
                      trackHeight: 2,
                      rangeThumbShape: const RoundRangeSliderThumbShape(
                        enabledThumbRadius: 7,
                      ),
                      overlayShape: const RoundSliderOverlayShape(
                        overlayRadius: 12,
                      ),
                      activeTrackColor: Colors.white,
                      inactiveTrackColor: Colors.white24,
                      thumbColor: Colors.white,
                    ),
                    child: RangeSlider(
                      values: RangeValues(start, end),
                      min: 0,
                      max: max,
                      onChanged: !ready || _baking ? null : _onTrim,
                      onChangeEnd: !ready || _baking ? null : _onTrimEnd,
                    ),
                  ),
                ),
              ),
              Text(
                PostSongTrim.clock(_trimEndMs),
                style: const TextStyle(
                  color: Colors.white,
                  fontSize: 12,
                  fontFeatures: [FontFeature.tabularFigures()],
                ),
              ),
              const SizedBox(width: 4),
              FilledButton(
                style: FilledButton.styleFrom(
                  visualDensity: VisualDensity.compact,
                  minimumSize: const Size(52, 36),
                  padding: const EdgeInsets.symmetric(horizontal: 12),
                ),
                onPressed: !ready || _baking ? null : _use,
                child: _baking
                    ? const SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Text('Use'),
              ),
              const SizedBox(width: 6),
            ],
          ),
        ),
      ],
    );
  }
}
