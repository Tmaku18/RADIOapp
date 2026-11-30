import 'dart:async';

import 'package:flutter/material.dart';
import 'package:just_audio/just_audio.dart';

import '../../../core/models/pro_networx_models.dart';
import '../../../core/navigation/app_routes.dart';
import '../../../core/services/audio_player_service.dart';
import 'reel_media.dart';

/// Instagram-style credit. Tapping it opens the song's artist page.
class SoundtrackCredit extends StatelessWidget {
  const SoundtrackCredit({
    super.key,
    required this.post,
    this.light = false,
  });

  final ProFeedPost post;
  final bool light;

  @override
  Widget build(BuildContext context) {
    if (!post.hasSoundtrack) return const SizedBox.shrink();
    final artist = (post.soundtrackArtistName ?? '').trim();
    final title = (post.soundtrackTitle ?? '').trim();
    final label = artist.isEmpty ? title : '$artist — $title';
    final color = light ? Colors.white : Theme.of(context).colorScheme.onSurface;
    return Align(
      alignment: Alignment.centerLeft,
      child: Material(
        color: light ? Colors.black45 : Theme.of(context).colorScheme.surfaceContainerHighest,
        borderRadius: BorderRadius.circular(999),
        child: InkWell(
          borderRadius: BorderRadius.circular(999),
          onTap: () {
            final artistId = post.soundtrackArtistId;
            if (artistId == null || artistId.isEmpty) return;
            AppRoutes.openArtistProfile(context, artistId: artistId);
          },
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(Icons.music_note, size: 14, color: color),
                const SizedBox(width: 4),
                Flexible(
                  child: Text(
                    label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      color: color,
                      fontSize: 12,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Plays the attached platform clip while [active] is true, then stops.
class FeedSoundtrackPlayer extends StatefulWidget {
  const FeedSoundtrackPlayer({
    super.key,
    required this.url,
    required this.active,
    this.startSeconds = 0,
    this.endSeconds = 0,
    this.obeyReelMute = true,
  });

  final String url;
  final bool active;
  final double startSeconds;
  final double endSeconds;

  /// Reels follow the feed mute switch. A photo's play button does not.
  final bool obeyReelMute;

  @override
  State<FeedSoundtrackPlayer> createState() => _FeedSoundtrackPlayerState();
}

class _FeedSoundtrackPlayerState extends State<FeedSoundtrackPlayer> {
  final AudioPlayer _player = AudioPlayer();
  bool _holdingRadio = false;
  bool _ready = false;
  StreamSubscription<Duration>? _positionSub;

  @override
  void initState() {
    super.initState();
    ReelSound.muted.addListener(_onMute);
    if (AudioPlayerService.isReady) {
      AudioPlayerService.handler.radioTakeover.addListener(_yieldToRadio);
    }
    unawaited(_prepare());
  }

  void _onMute() {
    final silent =
        !widget.active || (widget.obeyReelMute && ReelSound.muted.value);
    if (silent) {
      unawaited(_player.pause());
      _releaseRadio();
    } else if (_ready) {
      _holdRadio();
    }
    unawaited(_sync());
  }

  @override
  void didUpdateWidget(covariant FeedSoundtrackPlayer oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.url != widget.url) {
      _ready = false;
      unawaited(_prepare());
      return;
    }
    unawaited(_sync());
  }

  @override
  void dispose() {
    ReelSound.muted.removeListener(_onMute);
    if (AudioPlayerService.isReady) {
      AudioPlayerService.handler.radioTakeover.removeListener(_yieldToRadio);
    }
    _releaseRadio();
    _positionSub?.cancel();
    _player.dispose();
    super.dispose();
  }

  void _yieldToRadio() {
    _holdingRadio = false;
    unawaited(_player.pause());
  }

  Future<void> _prepare() async {
    try {
      await _player.setUrl(widget.url);
      _ready = true;
      _positionSub ??= _player.positionStream.listen((position) {
        final end = widget.endSeconds;
        if (end > widget.startSeconds &&
            position.inMilliseconds >= (end * 1000).round()) {
          unawaited(_player.seek(Duration(milliseconds: (widget.startSeconds * 1000).round())));
        }
      });
      await _sync();
    } catch (_) {
      _ready = false;
    }
  }

  Future<void> _sync() async {
    if (!_ready) return;
    if (!widget.active || (widget.obeyReelMute && ReelSound.muted.value)) {
      if (_player.playing) await _player.pause();
      _releaseRadio();
      return;
    }
    final start = Duration(milliseconds: (widget.startSeconds * 1000).round());
    if ((_player.position - start).inMilliseconds.abs() > 1500 &&
        _player.position < start) {
      await _player.seek(start);
    }
    if (!_player.playing) {
      if (_player.position < start) await _player.seek(start);
      await _player.play();
    }
    _holdRadio();
  }

  void _holdRadio() {
    if (_holdingRadio || !AudioPlayerService.isReady) return;
    _holdingRadio = true;
    AudioPlayerService.handler.holdForExternalAudio();
  }

  void _releaseRadio() {
    if (!_holdingRadio || !AudioPlayerService.isReady) {
      _holdingRadio = false;
      return;
    }
    _holdingRadio = false;
    AudioPlayerService.handler.releaseExternalAudio();
  }

  @override
  Widget build(BuildContext context) => const SizedBox.shrink();
}
