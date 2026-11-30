import 'dart:async';
import 'dart:math' as math;

import 'package:audio_service/audio_service.dart';
import 'package:flutter/material.dart';
import 'package:just_audio/just_audio.dart';

import '../../core/brand/brand_assets.dart';
import '../../core/models/pro_radio_models.dart';
import '../../core/services/audio_player_service.dart';
import '../../core/services/pro_radio_queue_service.dart';
import '../../core/theme/dimension_tokens.dart';
import '../../core/theme/networx_extensions.dart';
import '../../widgets/dimension/dimension_widgets.dart';
import '../dimension/floating_album_scene.dart';
import '../player/sample_seek.dart';
import '../player/widgets/butterfly_swarm_backdrop.dart';
import '../player/widgets/synced_lyrics_panel.dart';
import 'widgets/pro_radio_paywall_sheet.dart';

/// Full-screen on-demand player for Pro-Radio playlists.
///
/// Mirrors the live radio player's presentation (full-bleed cover, glass detail
/// panel, synced captions) but drives [ProRadioQueueService] instead of the live
/// timeline, so it gets the controls radio can't offer: scrubbing, previous
/// track, shuffle and repeat.
class ProRadioPlayerScreen extends StatefulWidget {
  const ProRadioPlayerScreen({super.key, this.playlistTitle});

  /// Shown above the track title so the listener knows what they are playing.
  final String? playlistTitle;

  @override
  State<ProRadioPlayerScreen> createState() => _ProRadioPlayerScreenState();
}

class _ProRadioPlayerScreenState extends State<ProRadioPlayerScreen> {
  final ProRadioQueueService _queue = ProRadioQueueService.instance;
  final AudioPlayer _audio = AudioPlayerService().player;
  final ValueNotifier<Offset> _coverTilt = ValueNotifier(Offset.zero);

  StreamSubscription<void>? _queueSub;
  StreamSubscription<bool>? _playingSub;

  bool _playing = false;
  /// Position being dragged, or null when the slider follows playback.
  Duration? _scrubTo;

  @override
  void initState() {
    super.initState();
    _playing = _audio.playing;
    _queueSub = _queue.changes.listen((_) {
      if (mounted) setState(() {});
    });
    _playingSub = _audio.playingStream.listen((playing) {
      if (mounted) setState(() => _playing = playing);
    });
  }

  @override
  void dispose() {
    _queueSub?.cancel();
    _playingSub?.cancel();
    _coverTilt.dispose();
    super.dispose();
  }

  Future<void> _togglePlayPause() async {
    await _queue.togglePlayPause();
  }

  Future<void> _togglePreview(MediaItem item) async {
    final window = sampleWindowFromExtras(item.extras);
    if (_audio.playing) {
      await _audio.pause();
      return;
    }
    final atEnd = window != null &&
        _audio.position >= window.end - const Duration(milliseconds: 250);
    if (atEnd || _audio.processingState == ProcessingState.completed) {
      await _audio.seek(window?.start ?? Duration.zero);
    }
    final handler = AudioPlayerService.handler;
    await handler.setUserPaused(false);
    await handler.applyOutputVolume();
    await _audio.play();
  }

  Future<void> _skipNext() async {
    if (!_queue.canSkipNext) return;
    await _queue.skipNext();
  }

  Future<void> _skipPrevious() async {
    // Standard player behaviour: restart the track unless we're near the start.
    if (_audio.position > const Duration(seconds: 3)) {
      await _queue.seek(Duration.zero);
      return;
    }
    if (!_queue.canSkipPrevious) return;
    await _queue.skipPrevious();
  }

  @override
  Widget build(BuildContext context) {
    final tag = _audio.sequenceState.currentSource?.tag;
    final previewItem = tag is MediaItem ? tag : null;
    final previewSource = previewItem?.extras?['source']?.toString();
    final isPreview = previewItem != null &&
        (previewSource == 'sample' ||
            previewSource == 'discography' ||
            previewSource == 'beat_preview');
    final current = isPreview ? null : _queue.current;
    final coverUrl = BrandAssets.displayArtworkUrl(
      isPreview ? previewItem.artUri?.toString() : current?.artworkUrl,
    );
    final heading = isPreview
        ? (previewSource == 'sample'
            ? 'Sample'
            : (previewSource == 'beat_preview' ? 'Beat preview' : 'Full song'))
        : (widget.playlistTitle ?? 'Pro-Radio');

    return Scaffold(
      extendBodyBehindAppBar: true,
      backgroundColor: Colors.transparent,
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        title: Text(
          heading,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: const TextStyle(fontSize: 14),
        ),
      ),
      body: Stack(
        fit: StackFit.expand,
        children: [
          // Same single-background treatment as the live radio player: the
          // artwork, out of focus, under one contrast scrim.
          if (coverUrl != null) ...[
            Positioned.fill(
              child: FloatingAlbumScene(
                key: ValueKey('pro-radio-bg-$coverUrl'),
                imageUrl: coverUrl,
                fullscreen: true,
                blurSigma: 8,
                tilt: _coverTilt,
              ),
            ),
            const Positioned.fill(
              child: IgnorePointer(child: _PearlescentWash()),
            ),
          ] else if (current != null)
            const Positioned.fill(
              child: IgnorePointer(
                child: ButterflySwarmBackdrop(butterflyCount: 22),
              ),
            )
          else
            const Positioned.fill(child: CyberBackdrop()),
          Padding(
            padding: EdgeInsets.only(
              top: MediaQuery.paddingOf(context).top + kToolbarHeight,
            ),
            child: isPreview
                ? _OnDemandPreview(
                    item: previewItem,
                    audio: _audio,
                    playing: _playing,
                    onPlayPause: () => _togglePreview(previewItem),
                  )
                : current == null
                ? const _EmptyQueue()
                : _ProRadioPlayerBody(
                    item: current,
                    playlistTitle: widget.playlistTitle,
                    audio: _audio,
                    queue: _queue,
                    playing: _playing,
                    scrubTo: _scrubTo,
                    onScrubStart: (value) => setState(() => _scrubTo = value),
                    onScrubUpdate: (value) => setState(() => _scrubTo = value),
                    onScrubEnd: (value) async {
                      await _queue.seek(value);
                      if (mounted) setState(() => _scrubTo = null);
                    },
                    onPlayPause: _togglePlayPause,
                    onNext: _skipNext,
                    onPrevious: _skipPrevious,
                    onToggleShuffle: () {
                      _queue.toggleShuffle();
                      setState(() {});
                    },
                    onToggleRepeat: () {
                      _queue.toggleRepeat();
                      setState(() {});
                    },
                    onPlayAt: (index) => _queue.playAt(index),
                    coverTilt: _coverTilt,
                  ),
          ),
        ],
      ),
    );
  }
}

class _ProRadioPlayerBody extends StatelessWidget {
  const _ProRadioPlayerBody({
    required this.item,
    required this.playlistTitle,
    required this.audio,
    required this.queue,
    required this.playing,
    required this.scrubTo,
    required this.onScrubStart,
    required this.onScrubUpdate,
    required this.onScrubEnd,
    required this.onPlayPause,
    required this.onNext,
    required this.onPrevious,
    required this.onToggleShuffle,
    required this.onToggleRepeat,
    required this.onPlayAt,
    required this.coverTilt,
  });

  final ProRadioQueueItem item;
  final String? playlistTitle;
  final AudioPlayer audio;
  final ProRadioQueueService queue;
  final bool playing;
  final Duration? scrubTo;
  final ValueChanged<Duration> onScrubStart;
  final ValueChanged<Duration> onScrubUpdate;
  final Future<void> Function(Duration) onScrubEnd;
  final VoidCallback onPlayPause;
  final VoidCallback onNext;
  final VoidCallback onPrevious;
  final VoidCallback onToggleShuffle;
  final VoidCallback onToggleRepeat;
  final ValueChanged<int> onPlayAt;
  final ValueNotifier<Offset> coverTilt;

  static String _formatMmSs(Duration d) {
    final minutes = d.inMinutes;
    final seconds = d.inSeconds.remainder(60).toString().padLeft(2, '0');
    return '$minutes:$seconds';
  }

  @override
  Widget build(BuildContext context) {
    final surfaces = context.networxSurfaces;
    final scheme = Theme.of(context).colorScheme;

    Widget albumArt() {
      final artworkUrl = BrandAssets.displayArtworkUrl(item.artworkUrl);
      return AspectRatio(
        aspectRatio: 1,
        child: TouchTilt(
          share: coverTilt,
          child: DecoratedBox(
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(DimensionTokens.artworkRadius),
            boxShadow: DimensionTokens.artworkShadow(blur: 36),
          ),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(DimensionTokens.artworkRadius),
            child: artworkUrl != null
                ? FloatingAlbumScene(
                    key: ValueKey(artworkUrl),
                    imageUrl: artworkUrl,
                    floatAmplitude: 0,
                    borderRadius: BorderRadius.zero,
                  )
                : const ButterflySwarmBackdrop(
                    butterflyCount: 12,
                    intensity: 0.9,
                  ),
          ),
        ),
        ),
      );
    }

    // Track details sit on the scrimmed artwork rather than in a floating
    // frosted card — see the note on the live radio player.
    Widget glassPanel({required Widget child, double padding = 16}) {
      return Padding(
        padding: EdgeInsets.symmetric(horizontal: padding * 0.25),
        child: child,
      );
    }

    Widget progressBar() {
      return StreamBuilder<Duration>(
        stream: audio.positionStream,
        builder: (context, snap) {
          final duration = audio.duration ?? Duration.zero;
          final live = scrubTo ?? snap.data ?? Duration.zero;
          final maxMs = duration.inMilliseconds.toDouble();
          final valueMs = live.inMilliseconds.toDouble().clamp(
            0.0,
            maxMs <= 0 ? 0.0 : maxMs,
          );
          return Column(
            children: [
              SliderTheme(
                data: SliderTheme.of(context).copyWith(
                  trackHeight: 4,
                  overlayShape: const RoundSliderOverlayShape(
                    overlayRadius: 14,
                  ),
                  thumbShape: const RoundSliderThumbShape(
                    enabledThumbRadius: 7,
                  ),
                  inactiveTrackColor: scheme.onSurface.withValues(alpha: 0.16),
                ),
                child: Slider(
                  min: 0,
                  max: maxMs <= 0 ? 1 : maxMs,
                  value: maxMs <= 0 ? 0 : valueMs,
                  onChanged: maxMs <= 0
                      ? null
                      : (v) => onScrubUpdate(
                          Duration(milliseconds: v.round()),
                        ),
                  onChangeStart: maxMs <= 0
                      ? null
                      : (v) => onScrubStart(
                          Duration(milliseconds: v.round()),
                        ),
                  onChangeEnd: maxMs <= 0
                      ? null
                      : (v) => onScrubEnd(Duration(milliseconds: v.round())),
                ),
              ),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Text(
                    _formatMmSs(live),
                    style: Theme.of(context).textTheme.labelSmall?.copyWith(
                      color: surfaces.textMuted,
                    ),
                  ),
                  Text(
                    _formatMmSs(duration),
                    style: Theme.of(context).textTheme.labelSmall?.copyWith(
                      color: surfaces.textMuted,
                    ),
                  ),
                ],
              ),
            ],
          );
        },
      );
    }

    Widget controls({required double iconSize}) {
      return Row(
        mainAxisAlignment: MainAxisAlignment.spaceEvenly,
        children: [
          IconButton(
            tooltip: 'Shuffle',
            onPressed: onToggleShuffle,
            icon: Icon(
              Icons.shuffle,
              color: queue.shuffle ? scheme.primary : surfaces.textMuted,
            ),
          ),
          IconButton(
            tooltip: 'Previous',
            onPressed: onPrevious,
            icon: const Icon(Icons.skip_previous, size: 34),
          ),
          IconButton(
            tooltip: playing ? 'Pause' : 'Play',
            onPressed: onPlayPause,
            icon: Icon(
              playing
                  ? Icons.pause_circle_filled
                  : Icons.play_circle_fill,
              size: iconSize,
              color: DimensionTokens.neonCyan,
            ),
          ),
          IconButton(
            tooltip: 'Next',
            onPressed: queue.canSkipNext ? onNext : null,
            icon: const Icon(Icons.skip_next, size: 34),
          ),
          IconButton(
            tooltip: 'Repeat',
            onPressed: onToggleRepeat,
            icon: Icon(
              Icons.repeat,
              color: queue.repeat ? scheme.primary : surfaces.textMuted,
            ),
          ),
        ],
      );
    }

    Widget upNext() {
      final items = queue.queue;
      if (items.length <= 1) return const SizedBox.shrink();
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Up next',
            style: Theme.of(context).textTheme.labelLarge?.copyWith(
              color: surfaces.textSecondary,
              fontWeight: FontWeight.w600,
            ),
          ),
          const SizedBox(height: 6),
          ...items.asMap().entries.map((entry) {
            final index = entry.key;
            final queued = entry.value;
            final isCurrent = index == queue.currentIndex;
            return ListTile(
              dense: true,
              contentPadding: EdgeInsets.zero,
              visualDensity: VisualDensity.compact,
              leading: Icon(
                isCurrent ? Icons.equalizer : Icons.music_note,
                size: 18,
                color: isCurrent ? scheme.primary : surfaces.textMuted,
              ),
              title: Text(
                queued.title,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: Theme.of(context).textTheme.bodySmall?.copyWith(
                  color: isCurrent
                      ? scheme.primary
                      : surfaces.textSecondary,
                  fontWeight: isCurrent ? FontWeight.w700 : FontWeight.w400,
                ),
              ),
              subtitle: Text(
                queued.artistName ?? 'Artist',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: Theme.of(context).textTheme.labelSmall?.copyWith(
                  color: surfaces.textMuted,
                ),
              ),
              onTap: isCurrent ? null : () => onPlayAt(index),
            );
          }),
        ],
      );
    }

    return LayoutBuilder(
      builder: (context, constraints) {
        final isTablet =
            constraints.maxWidth >= DimensionTokens.breakpointTablet;
        final isWide = constraints.maxWidth >= DimensionTokens.breakpointWide;
        final isShortScreen = constraints.maxHeight < 760;
        final panelPadding = isShortScreen ? 12.0 : (isTablet ? 20.0 : 16.0);
        final outerPadding = isShortScreen ? 12.0 : (isTablet ? 24.0 : 16.0);
        final playIconSize = isShortScreen ? 56.0 : (isTablet ? 72.0 : 64.0);
        final compactArtSize = math.min(
          constraints.maxWidth,
          (constraints.maxHeight * 0.38)
              .clamp(180.0, isTablet ? 380.0 : 340.0)
              .toDouble(),
        );

        final art = SizedBox(
          width: isWide ? 360.0 : compactArtSize,
          child: albumArt(),
        );

        final details = glassPanel(
          padding: panelPadding,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Icon(Icons.queue_music, size: 16, color: surfaces.textMuted),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      playlistTitle ?? 'Pro-Radio · on demand',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: Theme.of(context).textTheme.labelLarge?.copyWith(
                        color: surfaces.textSecondary,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ],
              ),
              SizedBox(height: isShortScreen ? 8 : 12),
              Text(
                item.title,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: DimensionTypography.cardTitle(fontSize: 18),
              ),
              const SizedBox(height: 6),
              Text(
                item.artistName ?? 'Artist',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: Theme.of(context).textTheme.titleMedium?.copyWith(
                  color: surfaces.textSecondary,
                ),
              ),
              SizedBox(height: isShortScreen ? 10 : 14),
              progressBar(),
              SizedBox(height: isShortScreen ? 4 : 8),
              controls(iconSize: playIconSize),
              SizedBox(height: isShortScreen ? 8 : 12),
              SyncedLyricsPanel(
                songId: item.songId,
                positionStream: audio.positionStream,
                currentPosition: () => audio.position,
              ),
              SizedBox(height: isShortScreen ? 8 : 12),
              upNext(),
            ],
          ),
        );

        if (isWide) {
          return Padding(
            padding: EdgeInsets.all(outerPadding),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                art,
                const SizedBox(width: 24),
                Expanded(
                  child: SingleChildScrollView(child: details),
                ),
              ],
            ),
          );
        }

        return SingleChildScrollView(
          padding: EdgeInsets.all(outerPadding),
          child: Column(
            children: [
              art,
              const SizedBox(height: 16),
              details,
            ],
          ),
        );
      },
    );
  }
}

/// Scrubber for a single full song, beat, or 30s sample. No playlist queue.
class _OnDemandPreview extends StatefulWidget {
  const _OnDemandPreview({
    required this.item,
    required this.audio,
    required this.playing,
    required this.onPlayPause,
  });

  final MediaItem item;
  final AudioPlayer audio;
  final bool playing;
  final VoidCallback onPlayPause;

  @override
  State<_OnDemandPreview> createState() => _OnDemandPreviewState();
}

class _OnDemandPreviewState extends State<_OnDemandPreview> {
  Duration? _scrubTo;
  StreamSubscription<Duration?>? _durationSub;

  @override
  void initState() {
    super.initState();
    _durationSub = widget.audio.durationStream.listen((_) {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    _durationSub?.cancel();
    super.dispose();
  }

  SampleWindow? get _window => sampleWindowFromExtras(widget.item.extras);

  String get _source => widget.item.extras?['source']?.toString() ?? '';

  Duration get _start => _window?.start ?? Duration.zero;

  Duration _end(Duration? fileDuration) {
    final window = _window;
    if (window == null) return fileDuration ?? Duration.zero;
    if (fileDuration != null && window.end > fileDuration) return fileDuration;
    return window.end;
  }

  String _format(Duration d) {
    final minutes = d.inMinutes;
    final seconds = d.inSeconds.remainder(60).toString().padLeft(2, '0');
    return '$minutes:$seconds';
  }

  Future<void> _seekBy(Duration delta) async {
    final end = _end(widget.audio.duration);
    final next = clampSampleSeek(
      target: widget.audio.position + delta,
      window: _window ??
          SampleWindow(start: Duration.zero, end: end),
      fileDuration: widget.audio.duration,
    );
    await widget.audio.seek(next);
  }

  @override
  Widget build(BuildContext context) {
    final surfaces = context.networxSurfaces;
    final scheme = Theme.of(context).colorScheme;
    final artworkUrl = BrandAssets.displayArtworkUrl(widget.item.artUri?.toString());
    final sample = _source == 'sample';
    final label = sample
        ? 'Preview · 30s sample'
        : (_source == 'beat_preview' ? 'Beat preview' : 'Full song');

    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(20, 8, 20, 24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          AspectRatio(
            aspectRatio: 1,
            child: ClipRRect(
              borderRadius: BorderRadius.circular(DimensionTokens.artworkRadius),
              child: artworkUrl != null
                  ? FloatingAlbumScene(
                      key: ValueKey(artworkUrl),
                      imageUrl: artworkUrl,
                      floatAmplitude: 0,
                      borderRadius: BorderRadius.zero,
                    )
                  : const ButterflySwarmBackdrop(butterflyCount: 12, intensity: 0.9),
            ),
          ),
          const SizedBox(height: 16),
          Text(
            label,
            style: Theme.of(context).textTheme.labelLarge?.copyWith(
              color: sample ? scheme.primary : surfaces.textSecondary,
              fontWeight: FontWeight.w700,
              letterSpacing: 0.4,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            widget.item.title,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: DimensionTypography.cardTitle(fontSize: 20),
          ),
          const SizedBox(height: 4),
          Text(
            widget.item.artist ?? 'Artist',
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: Theme.of(context).textTheme.titleMedium?.copyWith(
              color: surfaces.textSecondary,
            ),
          ),
          const SizedBox(height: 12),
          StreamBuilder<Duration>(
            stream: widget.audio.positionStream,
            builder: (context, snap) {
              final end = _end(widget.audio.duration);
              final spanMs = (end - _start).inMilliseconds.toDouble();
              final live = _scrubTo ?? snap.data ?? widget.audio.position;
              final rel = (live - _start).inMilliseconds.toDouble();
              final value = spanMs <= 0 ? 0.0 : rel.clamp(0.0, spanMs);
              return Column(
                children: [
                  Slider(
                    min: 0,
                    max: spanMs <= 0 ? 1 : spanMs,
                    value: spanMs <= 0 ? 0 : value,
                    onChanged: spanMs <= 0
                        ? null
                        : (v) => setState(
                            () => _scrubTo = _start + Duration(milliseconds: v.round()),
                          ),
                    onChangeEnd: spanMs <= 0
                        ? null
                        : (v) async {
                            final target = clampSampleSeek(
                              target: _start + Duration(milliseconds: v.round()),
                              window: _window ??
                                  SampleWindow(start: Duration.zero, end: end),
                              fileDuration: widget.audio.duration,
                            );
                            await widget.audio.seek(target);
                            if (mounted) setState(() => _scrubTo = null);
                          },
                  ),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(
                        _format(Duration(milliseconds: value.round())),
                        style: Theme.of(context).textTheme.labelSmall?.copyWith(
                          color: surfaces.textMuted,
                        ),
                      ),
                      Text(
                        _format(end - _start),
                        style: Theme.of(context).textTheme.labelSmall?.copyWith(
                          color: surfaces.textMuted,
                        ),
                      ),
                    ],
                  ),
                ],
              );
            },
          ),
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              IconButton(
                tooltip: 'Back 10 seconds',
                onPressed: () => _seekBy(const Duration(seconds: -10)),
                icon: const Icon(Icons.replay_10),
              ),
              IconButton(
                tooltip: widget.playing ? 'Pause' : 'Play',
                onPressed: widget.onPlayPause,
                icon: Icon(
                  widget.playing ? Icons.pause_circle_filled : Icons.play_circle_fill,
                  size: 64,
                  color: DimensionTokens.neonCyan,
                ),
              ),
              IconButton(
                tooltip: 'Forward 10 seconds',
                onPressed: () => _seekBy(const Duration(seconds: 10)),
                icon: const Icon(Icons.forward_10),
              ),
            ],
          ),
          const SizedBox(height: 8),
          SyncedLyricsPanel(
            songId: widget.item.id,
            positionStream: widget.audio.positionStream,
            currentPosition: () => widget.audio.position,
          ),
          if (sample) ...[
            const SizedBox(height: 16),
            OutlinedButton(
              onPressed: () => ProRadioPaywallSheet.show(
                context,
                title: 'Play the full song',
                description:
                    'This is a 30-second sample. Pro-Radio plays the full song and lets you skip around it.',
              ),
              child: const Text('Get Pro-Radio'),
            ),
          ],
        ],
      ),
    );
  }
}

class _EmptyQueue extends StatelessWidget {
  const _EmptyQueue();

  @override
  Widget build(BuildContext context) {
    final surfaces = context.networxSurfaces;
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.queue_music, size: 48, color: surfaces.textMuted),
            const SizedBox(height: 12),
            Text(
              'Nothing queued yet',
              style: Theme.of(context).textTheme.titleMedium,
            ),
            const SizedBox(height: 6),
            Text(
              'Play a playlist to start listening on demand.',
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                color: surfaces.textSecondary,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// Contrast wash over the blurred cover (mirrors the radio player so both
/// players feel like one product).
class _PearlescentWash extends StatelessWidget {
  const _PearlescentWash();

  @override
  Widget build(BuildContext context) {
    DimensionTokens.watch(context);
    final base = DimensionTokens.isDark ? Colors.black : Colors.white;
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [
            base.withValues(alpha: 0.28),
            base.withValues(alpha: 0.12),
            base.withValues(alpha: 0.72),
          ],
          stops: const [0.0, 0.32, 1.0],
        ),
      ),
    );
  }
}
