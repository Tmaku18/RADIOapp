import 'dart:async';

import 'package:flutter/material.dart';

import '../../../core/models/pro_networx_models.dart';
import '../../../core/services/pro_networx_service.dart';
import '../../../widgets/clip_window_sheet.dart';
import '../../pro_radio/widgets/pro_radio_paywall_sheet.dart';
import '../post_song_trim.dart';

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

  bool _loading = true;
  String? _error;
  bool _canUseFullSong = false;
  bool _betaFree = false;
  List<SoundtrackSongOption> _songs = const [];
  SoundtrackSongOption? _song;

  static const int _discoverMin = 5;
  static const int _discoverMax = 15;
  static const int _sampleMin = 5;
  static const int _sampleMax = 30;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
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

  bool _near(double a, double b) => (a - b).abs() < 0.8;

  String _sourceForFullWindow(SoundtrackSongOption song, double start, double end) {
    if (song.hasDiscoverClip &&
        _near(start, song.discoverStartSeconds) &&
        _near(end, song.discoverEndSeconds)) {
      return 'discover';
    }
    if (song.hasSample &&
        _near(start, song.sampleStartSeconds) &&
        _near(end, song.sampleEndSeconds)) {
      return 'sample';
    }
    return 'full';
  }

  void _openSong(SoundtrackSongOption song) {
    setState(() => _song = song);
    if (_canUseFullSong && (song.audioUrl ?? '').isNotEmpty) {
      unawaited(_openFullClipWindow(song));
    }
  }

  Future<void> _openFullClipWindow(
    SoundtrackSongOption song, {
    double? initialStart,
    double? initialEnd,
  }) async {
    final url = song.audioUrl?.trim() ?? '';
    if (url.isEmpty) return;
    final duration = song.durationSeconds > 1 ? song.durationSeconds : 60.0;
    var start = initialStart ??
        (song.hasDiscoverClip ? song.discoverStartSeconds : 0.0);
    var end = initialEnd ??
        (song.hasDiscoverClip
            ? song.discoverEndSeconds
                .clamp(start + PostSongTrim.minRecordSeconds, start + 60)
                .toDouble()
            : (start + 15).clamp(1, duration).toDouble());
    if (end - start < PostSongTrim.minRecordSeconds) {
      end = (start + PostSongTrim.minRecordSeconds).clamp(0, duration);
    }
    if (end - start > PostSongTrim.maxRecordSeconds) {
      end = start + PostSongTrim.maxRecordSeconds;
    }

    SoundtrackChoice? choice;
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => ClipWindowSheet(
        audioUrl: url,
        displayTitle: '${song.artistName} — ${song.title}',
        durationSeconds: duration.round(),
        heading: 'Choose the part for your video',
        saveLabel: 'Use this part',
        savedMessage: 'Song section set',
        minLength: PostSongTrim.minRecordSeconds,
        maxLength: PostSongTrim.maxRecordSeconds,
        initialStart: start,
        initialEnd: end,
        onSave: (s, e) async {
          choice = SoundtrackChoice(
            song: song,
            source: _sourceForFullWindow(song, s, e),
            startSeconds: s,
            endSeconds: e,
          );
        },
      ),
    );
    if (!mounted) return;
    if (saved == true && choice != null) {
      Navigator.pop(context, choice);
    }
  }

  Future<void> _openPresetClipWindow({
    required SoundtrackSongOption song,
    required String source,
  }) async {
    final isSample = source == 'sample';
    final url = (isSample ? song.sampleUrl : song.discoverClipUrl)?.trim() ?? '';
    if (url.isEmpty) return;
    final absStart =
        isSample ? song.sampleStartSeconds : song.discoverStartSeconds;
    final absEnd = isSample ? song.sampleEndSeconds : song.discoverEndSeconds;
    final clipLen = (absEnd - absStart).clamp(1, isSample ? 60 : 15).toDouble();
    final minLen = isSample ? _sampleMin : _discoverMin;
    final maxLen = isSample ? _sampleMax : _discoverMax;

    SoundtrackChoice? choice;
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => ClipWindowSheet(
        audioUrl: url,
        displayTitle: '${song.artistName} — ${song.title}',
        durationSeconds: clipLen.round(),
        heading: isSample
            ? 'Fine-tune the sample for your video'
            : 'Fine-tune the Discover clip for your video',
        saveLabel: 'Use this part',
        savedMessage: 'Song section set',
        minLength: minLen,
        maxLength: maxLen,
        initialStart: 0,
        initialEnd: clipLen,
        onSave: (relativeStart, relativeEnd) async {
          choice = SoundtrackChoice(
            song: song,
            source: source,
            startSeconds: absStart + relativeStart,
            endSeconds: absStart + relativeEnd,
          );
        },
      ),
    );
    if (!mounted) return;
    if (saved == true && choice != null) {
      Navigator.pop(context, choice);
    }
  }

  @override
  Widget build(BuildContext context) {
    final bottom = MediaQuery.paddingOf(context).bottom;
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(16, 12, 16, 16 + bottom),
        child: _song == null ? _songList() : _songStep(),
      ),
    );
  }

  Widget _songList() {
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const Text(
          'Add audio',
          style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
        ),
        const SizedBox(height: 4),
        Text(
          _betaFree
              ? 'Songs you liked. Everyone can use them during beta.'
              : 'Songs you liked on Networx Radio.',
          style: TextStyle(
            color: Theme.of(context).colorScheme.onSurfaceVariant,
          ),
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
          const Text(
            'Like a song in Discover or on the radio, then it will show up here.',
          )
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
                  title: Text(
                    song.title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  subtitle: Text(
                    song.artistName,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  onTap: () => _openSong(song),
                );
              },
            ),
          ),
      ],
    );
  }

  Widget _songStep() {
    final song = _song!;
    final canFull = _canUseFullSong && (song.audioUrl ?? '').isNotEmpty;
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            IconButton(
              onPressed: () => setState(() => _song = null),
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
          canFull
              ? 'Set the start and end like a sample or Discover clip, then record.'
              : 'Use the Discover clip or sample. Any part of the full song is Pro Radio.',
          style: TextStyle(
            fontSize: 12,
            color: Theme.of(context).colorScheme.onSurfaceVariant,
          ),
        ),
        const SizedBox(height: 16),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            if (canFull)
              FilledButton(
                onPressed: () => unawaited(_openFullClipWindow(song)),
                child: const Text('Choose any part'),
              ),
            if (song.hasDiscoverClip)
              ActionChip(
                label: const Text('Discover clip'),
                onPressed: () {
                  if (canFull) {
                    unawaited(
                      _openFullClipWindow(
                        song,
                        initialStart: song.discoverStartSeconds,
                        initialEnd: song.discoverEndSeconds,
                      ),
                    );
                  } else {
                    unawaited(
                      _openPresetClipWindow(song: song, source: 'discover'),
                    );
                  }
                },
              ),
            if (song.hasSample)
              ActionChip(
                label: const Text('Sample'),
                onPressed: () {
                  if (canFull) {
                    unawaited(
                      _openFullClipWindow(
                        song,
                        initialStart: song.sampleStartSeconds,
                        initialEnd: song.sampleEndSeconds,
                      ),
                    );
                  } else {
                    unawaited(
                      _openPresetClipWindow(song: song, source: 'sample'),
                    );
                  }
                },
              ),
            if (!canFull)
              ActionChip(
                avatar: const Icon(Icons.lock_outline, size: 16),
                label: const Text('Any part · Pro Radio'),
                onPressed: () => ProRadioPaywallSheet.show(context),
              ),
          ],
        ),
      ],
    );
  }
}
