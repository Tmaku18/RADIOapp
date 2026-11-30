import 'dart:async';

import 'package:flutter/material.dart';
import 'package:just_audio/just_audio.dart';

import '../../../core/models/pro_networx_models.dart';
import '../../../core/services/audio_player_service.dart';
import '../../../core/services/pro_networx_service.dart';
import '../../pro_radio/widgets/pro_radio_paywall_sheet.dart';

/// The slice of a liked song the new post will credit and play.
class SoundtrackChoice {
  const SoundtrackChoice({
    required this.song,
    required this.source,
    required this.startSeconds,
    required this.endSeconds,
  });

  final SoundtrackSongOption song;

  /// `discover`, `sample`, or `full`.
  final String source;
  final double startSeconds;
  final double endSeconds;

  String get label => '${song.artistName} — ${song.title}';
}

/// Pick a liked platform song after the photo or video is chosen.
class PostSoundtrackSheet extends StatefulWidget {
  const PostSoundtrackSheet({super.key});

  static Future<SoundtrackChoice?> show(BuildContext context) {
    return showModalBottomSheet<SoundtrackChoice>(
      context: context,
      isScrollControlled: true,
      builder: (_) => const PostSoundtrackSheet(),
    );
  }

  @override
  State<PostSoundtrackSheet> createState() => _PostSoundtrackSheetState();
}

class _PostSoundtrackSheetState extends State<PostSoundtrackSheet> {
  final ProNetworxService _service = ProNetworxService();
  final AudioPlayer _preview = AudioPlayer();

  bool _loading = true;
  String? _error;
  bool _canUseFullSong = false;
  bool _betaFree = false;
  bool _heldRadio = false;
  int _previewGen = 0;
  List<SoundtrackSongOption> _songs = const [];
  SoundtrackSongOption? _song;
  RangeValues? _range;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void dispose() {
    _stopPreview();
    _preview.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final result = await _service.listSoundtrackOptions();
      if (!mounted) return;
      setState(() {
        _canUseFullSong = result.canUseFullSong;
        _betaFree = result.betaFree;
        _songs = result.songs;
        _loading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _error = 'Could not load your liked songs.';
        _loading = false;
      });
    }
  }

  void _stopPreview() {
    _previewGen++;
    unawaited(_preview.stop());
    if (_heldRadio && AudioPlayerService.isReady) {
      _heldRadio = false;
      AudioPlayerService.handler.releaseExternalAudio();
    }
  }

  /// The radio player keeps the iOS audio unit even while muted. Stop that
  /// unit so this preview is what comes out of the speaker.
  Future<void> _claimSpeaker() async {
    if (!AudioPlayerService.isReady) return;
    final handler = AudioPlayerService.handler;
    if (!_heldRadio) {
      handler.holdForExternalAudio();
      _heldRadio = true;
    }
    if (!handler.userPaused) {
      await handler.setUserPaused(true);
    }
    await handler.releasePlaybackForCapture();
  }

  Future<void> _previewWindow(String url, double start, double end) async {
    if (url.isEmpty) {
      _showPreviewError();
      return;
    }
    final gen = ++_previewGen;
    try {
      await _claimSpeaker();
      if (!mounted || gen != _previewGen) return;
      await _preview.stop();
      await _preview.setUrl(url);
      await _preview.setVolume(1);
      final at = Duration(milliseconds: (start * 1000).round());
      if (at > Duration.zero) {
        await _preview.seek(at);
      }
      if (!mounted || gen != _previewGen) return;
      await _preview.play();
      final length = (end - start).clamp(1, 60);
      await Future<void>.delayed(Duration(milliseconds: (length * 1000).round()));
      if (!mounted || gen != _previewGen) return;
      await _preview.pause();
    } catch (_) {
      if (mounted && gen == _previewGen) _showPreviewError();
    }
  }

  void _showPreviewError() {
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('Could not play that part.')),
    );
  }

  void _openSong(SoundtrackSongOption song) {
    final duration = song.durationSeconds > 1 ? song.durationSeconds : 30.0;
    final start = song.hasDiscoverClip ? song.discoverStartSeconds : 0.0;
    final end = song.hasDiscoverClip
        ? song.discoverEndSeconds.clamp(start + 1, start + 60).toDouble()
        : (start + 15).clamp(1, duration).toDouble();
    setState(() {
      _song = song;
      _range = RangeValues(start.toDouble(), end.toDouble());
    });
  }

  bool _near(double a, double b) => (a - b).abs() < 0.8;

  void _confirm() {
    final song = _song;
    final range = _range;
    if (song == null || range == null) return;
    String source = 'full';
    if (song.hasDiscoverClip &&
        _near(range.start, song.discoverStartSeconds) &&
        _near(range.end, song.discoverEndSeconds)) {
      source = 'discover';
    } else if (song.hasSample &&
        _near(range.start, song.sampleStartSeconds) &&
        _near(range.end, song.sampleEndSeconds)) {
      source = 'sample';
    }
    if (source == 'full' && !_canUseFullSong) {
      unawaited(ProRadioPaywallSheet.show(context));
      return;
    }
    Navigator.pop(
      context,
      SoundtrackChoice(
        song: song,
        source: source,
        startSeconds: range.start,
        endSeconds: range.end,
      ),
    );
  }

  void _usePreset(String source) {
    final song = _song;
    if (song == null) return;
    final start = source == 'sample'
        ? song.sampleStartSeconds
        : song.discoverStartSeconds;
    final end = source == 'sample'
        ? song.sampleEndSeconds
        : song.discoverEndSeconds;
    Navigator.pop(
      context,
      SoundtrackChoice(
        song: song,
        source: source,
        startSeconds: start,
        endSeconds: end,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final bottom = MediaQuery.paddingOf(context).bottom;
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(16, 12, 16, 16 + bottom),
        child: _song == null ? _songList() : _trimmer(),
      ),
    );
  }

  Widget _songList() {
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const Text('Add audio', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
        const SizedBox(height: 4),
        Text(
          _betaFree
              ? 'Songs you liked. Everyone can use them during beta.'
              : 'Songs you liked on Networx Radio.',
          style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant),
        ),
        const SizedBox(height: 12),
        if (_loading)
          const Padding(
            padding: EdgeInsets.all(24),
            child: Center(child: CircularProgressIndicator()),
          )
        else if (_error != null)
          Text(_error!)
        else if (_songs.isEmpty)
          const Text('Like a song in Discover or on the radio, then it will show up here.')
        else
          SizedBox(
            height: 360,
            child: ListView.builder(
              itemCount: _songs.length,
              itemBuilder: (context, index) {
                final song = _songs[index];
                return ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: const Icon(Icons.music_note),
                  title: Text(song.title, maxLines: 1, overflow: TextOverflow.ellipsis),
                  subtitle: Text(song.artistName, maxLines: 1, overflow: TextOverflow.ellipsis),
                  onTap: () => _openSong(song),
                );
              },
            ),
          ),
      ],
    );
  }

  Widget _trimmer() {
    final song = _song!;
    final range = _range!;
    final duration = song.durationSeconds > 1 ? song.durationSeconds : range.end + 5;
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            IconButton(
              onPressed: () {
                _stopPreview();
                setState(() => _song = null);
              },
              icon: const Icon(Icons.arrow_back),
            ),
            Expanded(
              child: Text(
                song.title,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(fontWeight: FontWeight.w700),
              ),
            ),
          ],
        ),
        Text(song.artistName),
        const SizedBox(height: 8),
        Text(
          'Green is the Discover clip. Blue is the sample. A custom part of the full song is Pro Radio.',
          style: TextStyle(
            fontSize: 12,
            color: Theme.of(context).colorScheme.onSurfaceVariant,
          ),
        ),
        const SizedBox(height: 12),
        _WindowBar(
          duration: duration,
          discoverStart: song.hasDiscoverClip ? song.discoverStartSeconds : null,
          discoverEnd: song.hasDiscoverClip ? song.discoverEndSeconds : null,
          sampleStart: song.hasSample ? song.sampleStartSeconds : null,
          sampleEnd: song.hasSample ? song.sampleEndSeconds : null,
        ),
        if (_canUseFullSong && (song.audioUrl ?? '').isNotEmpty)
          RangeSlider(
            values: range,
            min: 0,
            max: duration,
            onChanged: (next) {
              var start = next.start;
              var end = next.end;
              if (end - start > 60) {
                if ((start - range.start).abs() > (end - range.end).abs()) {
                  end = start + 60;
                } else {
                  start = end - 60;
                }
              }
              if (end > duration) {
                end = duration;
                start = (end - (next.end - next.start)).clamp(0, end);
              }
              setState(() => _range = RangeValues(start, end));
            },
          )
        else
          const SizedBox(height: 8),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            if (song.hasDiscoverClip)
              ActionChip(
                label: const Text('Discover clip'),
                onPressed: () {
                  setState(() => _range = RangeValues(
                        song.discoverStartSeconds,
                        song.discoverEndSeconds,
                      ));
                  unawaited(_previewWindow(
                    song.discoverClipUrl!,
                    0,
                    (song.discoverEndSeconds - song.discoverStartSeconds).clamp(1, 15),
                  ));
                },
              ),
            if (song.hasSample)
              ActionChip(
                label: const Text('Sample'),
                onPressed: () {
                  setState(() => _range = RangeValues(
                        song.sampleStartSeconds,
                        song.sampleEndSeconds,
                      ));
                  unawaited(_previewWindow(
                    song.sampleUrl!,
                    0,
                    (song.sampleEndSeconds - song.sampleStartSeconds).clamp(1, 60),
                  ));
                },
              ),
            if (!_canUseFullSong)
              ActionChip(
                avatar: const Icon(Icons.lock_outline, size: 16),
                label: const Text('Any part · Pro Radio'),
                onPressed: () => ProRadioPaywallSheet.show(context),
              ),
          ],
        ),
        const SizedBox(height: 12),
        Row(
          children: [
            if (!_canUseFullSong && song.hasDiscoverClip)
              Expanded(
                child: FilledButton(
                  onPressed: () => _usePreset('discover'),
                  child: const Text('Use Discover clip'),
                ),
              ),
            if (!_canUseFullSong && song.hasSample) ...[
              const SizedBox(width: 8),
              Expanded(
                child: FilledButton.tonal(
                  onPressed: () => _usePreset('sample'),
                  child: const Text('Use sample'),
                ),
              ),
            ],
            if (_canUseFullSong)
              Expanded(
                child: FilledButton(
                  onPressed: _confirm,
                  child: Text(
                    'Use ${range.start.toStringAsFixed(0)}s–${range.end.toStringAsFixed(0)}s',
                  ),
                ),
              ),
          ],
        ),
        if (_canUseFullSong && (song.audioUrl ?? '').isNotEmpty)
          TextButton(
            onPressed: () => _previewWindow(
              song.audioUrl ?? '',
              range.start,
              range.end,
            ),
            child: const Text('Preview this part'),
          ),
      ],
    );
  }
}

class _WindowBar extends StatelessWidget {
  const _WindowBar({
    required this.duration,
    required this.discoverStart,
    required this.discoverEnd,
    required this.sampleStart,
    required this.sampleEnd,
  });

  final double duration;
  final double? discoverStart;
  final double? discoverEnd;
  final double? sampleStart;
  final double? sampleEnd;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: 14,
      width: double.infinity,
      child: LayoutBuilder(
        builder: (context, constraints) {
          final width = constraints.maxWidth;
          Widget mark(double? start, double? end, Color color) {
            if (start == null || end == null || duration <= 0 || end <= start) {
              return const SizedBox.shrink();
            }
            return Positioned(
              left: width * (start / duration).clamp(0, 1),
              width: width * ((end - start) / duration).clamp(0, 1),
              top: 3,
              height: 8,
              child: DecoratedBox(
                decoration: BoxDecoration(
                  color: color,
                  borderRadius: BorderRadius.circular(4),
                ),
              ),
            );
          }

          return Stack(
            children: [
              Positioned.fill(
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 5),
                  child: DecoratedBox(
                    decoration: BoxDecoration(
                      color: Theme.of(context).colorScheme.surfaceContainerHighest,
                      borderRadius: BorderRadius.circular(4),
                    ),
                  ),
                ),
              ),
              mark(sampleStart, sampleEnd, const Color(0xFF3D8BFF)),
              mark(discoverStart, discoverEnd, const Color(0xFF3DDC97)),
            ],
          );
        },
      ),
    );
  }
}
