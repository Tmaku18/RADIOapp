import 'dart:ui';

import 'package:audio_service/audio_service.dart';
import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:just_audio/just_audio.dart';

import '../../core/auth/require_account.dart';
import '../../core/brand/brand_assets.dart';
import '../../core/navigation/app_routes.dart';
import '../../core/services/audio_player_service.dart';
import '../../core/services/radio_share.dart';
import '../../core/theme/dimension_tokens.dart';
import '../../features/player/dimension_player_controller.dart';
import '../../features/player/radio_capture_screen.dart';
import '../../features/pro_radio/pro_radio_player_screen.dart';
import '../../features/player/widgets/song_stories_strip.dart';
import '../../features/player/widgets/synced_lyrics_panel.dart';
import '../../features/pro_radio/widgets/add_to_playlist_sheet.dart';
import 'dimension_widgets.dart';
import '../motion/now_playing_bars.dart';

/// The persistent now-playing bar.
///
/// Deliberately spare: artwork, what's playing, and transport. Reactions,
/// temperature, the equalizer animation and the add-to-playlist control used
/// to share this row too — ten targets across roughly 340 logical pixels — so
/// they now live in the full-screen player, one tap away, or in the long-press
/// menu here.
class DimensionRadioBar extends StatelessWidget {
  const DimensionRadioBar({
    super.key,
    this.onOpenPlayer,
    this.onSheetDragUpdate,
    this.onSheetDragEnd,
    this.includeBottomInset = true,
    this.shareParentGlass = false,
  });

  /// When set, a tap opens the in-shell player instead of pushing a second
  /// [PlayerScreen] route.
  final VoidCallback? onOpenPlayer;

  /// Finger movement while dragging the bar. Positive is downward.
  /// Only used for a live radio source; other playback keeps the lyrics sheet.
  final ValueChanged<double>? onSheetDragUpdate;

  /// Release velocity for [onSheetDragUpdate]. Negative is an upward flick.
  final ValueChanged<double>? onSheetDragEnd;

  /// Home indicator clearance. Off when a [NavigationBar] already sits under
  /// this row — otherwise the inset becomes an empty band between them.
  final bool includeBottomInset;

  /// The home shell already frosts this row together with the tab bar.
  final bool shareParentGlass;

  static const double _artSize = 48;
  static const double _rowHeight = 64;

  /// Synced closed captions for owned/sample playback. The full-screen player
  /// is radio-only (it would tune the radio over the current track), so
  /// non-radio playback opens lyrics in a sheet instead.
  static void _showLyricsSheet(BuildContext context, MediaItem item) {
    final audio = AudioPlayerService().player;
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (context) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                item.title,
                style: Theme.of(context).textTheme.titleMedium,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
              const SizedBox(height: 12),
              SyncedLyricsPanel(
                songId: item.id,
                positionStream: audio.positionStream,
                currentPosition: () => audio.position,
                showEmptyMessage: true,
              ),
            ],
          ),
        ),
      ),
    );
  }

  /// Everything that used to be crammed into the bar itself.
  static void _showActionsSheet(BuildContext context, MediaItem item) {
    final ctrl = dimensionPlayerController;
    HapticFeedback.selectionClick();
    showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder: (sheetContext) => SafeArea(
        child: AnimatedBuilder(
          animation: ctrl,
          builder: (context, _) => Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              ListTile(
                leading: Icon(
                  ctrl.isFavorite
                      ? Icons.notifications_active
                      : Icons.notifications_none,
                  color: ctrl.isFavorite ? DimensionTokens.neonCyan : null,
                ),
                title: Text(
                  ctrl.isFavorite
                      ? 'Song alerts on'
                      : 'Notify me when this song plays',
                ),
                onTap: ctrl.favoriteBusy
                    ? null
                    : () async {
                        if (!await requireAccount(context)) return;
                        await ctrl.toggleFavorite();
                      },
              ),
              if (ctrl.canVote) ...[
                ListTile(
                  leading: const Text('🔥', style: TextStyle(fontSize: 20)),
                  title: const Text('Rate as fire'),
                  selected: ctrl.selectedReaction == 'fire',
                  onTap: () async {
                    if (!await requireAccount(context)) return;
                    ctrl.submitReaction('fire');
                    if (sheetContext.mounted) Navigator.of(sheetContext).pop();
                  },
                ),
                ListTile(
                  leading: const Text('💩', style: TextStyle(fontSize: 20)),
                  title: const Text('Rate as trash'),
                  selected: ctrl.selectedReaction == 'shit',
                  onTap: () async {
                    if (!await requireAccount(context)) return;
                    ctrl.submitReaction('shit');
                    if (sheetContext.mounted) Navigator.of(sheetContext).pop();
                  },
                ),
              ],
              if ((ctrl.playlistSongId ?? '').isNotEmpty)
                ListTile(
                  leading: const Icon(Icons.auto_stories_outlined),
                  title: const Text('Song stories'),
                  subtitle: const Text('Clips people posted of this song'),
                  onTap: () {
                    Navigator.of(sheetContext).pop();
                    Future<void>.microtask(() {
                      if (!context.mounted) return;
                      SongStoriesStrip.open(context, ctrl.playlistSongId!);
                    });
                  },
                ),
              if ((ctrl.playlistSongId ?? '').isNotEmpty)
                ListTile(
                  leading: const Icon(Icons.playlist_add),
                  title: const Text('Add to a playlist'),
                  onTap: () async {
                    final songId = ctrl.playlistSongId!;
                    final songTitle = ctrl.playlistSongTitle;
                    if (!await requireAccount(context)) return;
                    if (!context.mounted || !sheetContext.mounted) return;
                    Navigator.of(sheetContext).pop();
                    AddToPlaylistSheet.show(
                      context,
                      songId: songId,
                      songTitle: songTitle,
                    );
                  },
                ),
              if ((ctrl.captureAudioUrl ?? '').isNotEmpty)
                ListTile(
                  leading: const Icon(Icons.videocam_outlined),
                  title: const Text('Record with this song'),
                  subtitle: const Text(
                    'Photo or video for your feed, Instagram, Snapchat, or TikTok',
                  ),
                  onTap: () {
                    final url = ctrl.captureAudioUrl;
                    if (url == null || url.isEmpty) return;
                    Navigator.of(sheetContext).pop();
                    Future<void>.microtask(() {
                      if (!context.mounted) return;
                      Navigator.push(
                        context,
                        MaterialPageRoute<void>(
                          builder: (_) => RadioCaptureScreen(
                            audioUrl: url,
                            title: ctrl.playlistSongTitle ?? 'This song',
                            artistName: ctrl.shareArtistName ?? '',
                            artistId: ctrl.shareArtistId,
                            songId: ctrl.playlistSongId,
                            stationId: ctrl.shareRadioId,
                            durationMs: ctrl.captureDurationMs,
                          ),
                        ),
                      );
                    });
                  },
                ),
              ListTile(
                leading: const Icon(Icons.ios_share),
                title: const Text('Share'),
                onTap: () {
                  Navigator.of(sheetContext).pop();
                  Future<void>.microtask(() {
                    if (!context.mounted) return;
                    RadioShare.showSheet(
                      context,
                      stationId: ctrl.shareRadioId,
                      artistId: ctrl.shareArtistId,
                      artistName: ctrl.shareArtistName,
                      songTitle: ctrl.playlistSongTitle,
                      songId: ctrl.playlistSongId,
                      artworkUrl: ctrl.shareArtworkUrl,
                    );
                  });
                },
              ),
              ListTile(
                leading: const Icon(Icons.lyrics_outlined),
                title: const Text('Lyrics'),
                onTap: () {
                  Navigator.of(sheetContext).pop();
                  _showLyricsSheet(context, item);
                },
              ),
            ],
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    DimensionTokens.watch(context);

    return AnimatedBuilder(
      animation: dimensionPlayerController,
      builder: (context, _) {
        final ctrl = dimensionPlayerController;
        final audio = AudioPlayerService().player;
        return StreamBuilder<SequenceState?>(
          stream: audio.sequenceStateStream,
          builder: (context, seqSnap) {
            final media = seqSnap.data?.currentSource?.tag;
            final item = media is MediaItem ? media : null;
            if (item == null) return const SizedBox.shrink();

            final openInShell = onOpenPlayer;
            final extras = item.extras;
            final source = extras?['source']?.toString();
            final isOnDemand =
                source == 'pro_radio' ||
                source == 'sample' ||
                source == 'discography' ||
                source == 'beat_preview';
            final isRadio =
                !isOnDemand &&
                (extras == null ||
                    extras['source'] == 'radio' ||
                    extras['radioId'] != null);
            void openPlayer() {
              HapticFeedback.lightImpact();
              if (isOnDemand) {
                Navigator.of(context).push(
                  MaterialPageRoute<void>(
                    builder: (_) => const ProRadioPlayerScreen(),
                  ),
                );
                return;
              }
              if (isRadio && openInShell != null) {
                openInShell();
                return;
              }
              if (isRadio) {
                Navigator.of(context).pushNamed(AppRoutes.player);
              } else {
                _showLyricsSheet(context, item);
              }
            }

            final bar = GestureDetector(
              onVerticalDragUpdate: (details) {
                if (!isRadio || onSheetDragUpdate == null) return;
                onSheetDragUpdate!(details.delta.dy);
              },
              onVerticalDragEnd: (details) {
                final velocity = details.primaryVelocity ?? 0;
                if (isRadio && onSheetDragEnd != null) {
                  onSheetDragEnd!(velocity);
                  return;
                }
                if (velocity < -200) openPlayer();
              },
              onVerticalDragCancel: () {
                if (isRadio && onSheetDragEnd != null) onSheetDragEnd!(0);
              },
              child: DecoratedBox(
                decoration: BoxDecoration(
                  color: shareParentGlass
                      ? Colors.transparent
                      : DimensionTokens.chromeBarColor,
                  border: shareParentGlass
                      ? null
                      : Border(
                          top: BorderSide(color: DimensionTokens.glassBorder),
                        ),
                ),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    // A hairline of progress across the top edge. The old bar
                    // spent a whole row on a scrubber plus two timestamps; the
                    // full player is where you actually seek.
                    _ProgressHairline(progress: ctrl.progress),
                    SafeArea(
                      top: false,
                      bottom: includeBottomInset,
                      child: SizedBox(
                        height: _rowHeight,
                        child: Row(
                          children: [
                            Expanded(
                              child: InkWell(
                                onTap: openPlayer,
                                onLongPress: () =>
                                    _showActionsSheet(context, item),
                                child: Padding(
                                  padding: const EdgeInsets.only(left: 12),
                                  child: Row(
                                    children: [
                                      ClipRRect(
                                        borderRadius: BorderRadius.circular(6),
                                        child: SizedBox(
                                          width: _artSize,
                                          height: _artSize,
                                          child: _Artwork(item: item),
                                        ),
                                      ),
                                      const SizedBox(width: 12),
                                      Expanded(
                                        child: Column(
                                          crossAxisAlignment:
                                              CrossAxisAlignment.start,
                                          mainAxisSize: MainAxisSize.min,
                                          children: [
                                            Row(
                                              children: [
                                                if (ctrl.isPlaying) ...[
                                                  const NowPlayingBars(),
                                                  const SizedBox(width: 6),
                                                ],
                                                Expanded(
                                                  child: Text(
                                                    item.title,
                                                    maxLines: 1,
                                                    overflow:
                                                        TextOverflow.ellipsis,
                                                    style: TextStyle(
                                                      color: DimensionTokens
                                                          .textPrimary,
                                                      fontWeight:
                                                          FontWeight.w500,
                                                      fontSize: 15,
                                                      letterSpacing: -0.2,
                                                    ),
                                                  ),
                                                ),
                                              ],
                                            ),
                                            const SizedBox(height: 1),
                                            _SubtitleLine(
                                              text:
                                                  item.artist ??
                                                  'NETWORX Radio',
                                              live: ctrl.showLiveBadge,
                                              reconnecting: ctrl.isReconnecting,
                                            ),
                                          ],
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                            ),
                            _BarButton(
                              icon: ctrl.isPlaying
                                  ? Icons.volume_up_rounded
                                  : Icons.volume_off_rounded,
                              iconSize: 32,
                              tooltip: ctrl.isPlaying ? 'Mute' : 'Unmute',
                              onPressed: ctrl.togglePlay,
                            ),
                            _BarButton(
                              icon: Icons.more_horiz_rounded,
                              iconSize: 22,
                              tooltip: 'More',
                              onPressed: () => _showActionsSheet(context, item),
                            ),
                            const SizedBox(width: 4),
                          ],
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            );

            if (shareParentGlass) return bar;
            return ClipRect(
              child: BackdropFilter(
                filter: ImageFilter.blur(
                  sigmaX: DimensionTokens.glassStrongBlur,
                  sigmaY: DimensionTokens.glassStrongBlur,
                ),
                child: bar,
              ),
            );
          },
        );
      },
    );
  }
}

class _ProgressHairline extends StatelessWidget {
  const _ProgressHairline({required this.progress});

  final double progress;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: 2,
      child: LinearProgressIndicator(
        value: (progress / 100).clamp(0.0, 1.0),
        minHeight: 2,
        backgroundColor: Colors.transparent,
        valueColor: AlwaysStoppedAnimation(
          DimensionTokens.textPrimary.withValues(alpha: 0.30),
        ),
      ),
    );
  }
}

class _SubtitleLine extends StatelessWidget {
  const _SubtitleLine({
    required this.text,
    required this.live,
    required this.reconnecting,
  });

  final String text;
  final bool live;
  final bool reconnecting;

  @override
  Widget build(BuildContext context) {
    final style = TextStyle(
      color: DimensionTokens.textSecondary,
      fontSize: 13,
      letterSpacing: -0.1,
    );

    if (!live) {
      return Text(
        text,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: style,
      );
    }

    return Row(
      children: [
        LiveDot(
          size: 6,
          color: reconnecting ? DimensionTokens.neonYellow : null,
        ),
        const SizedBox(width: 5),
        Flexible(
          child: Text(
            reconnecting ? 'Reconnecting' : text,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: style,
          ),
        ),
      ],
    );
  }
}

class _BarButton extends StatelessWidget {
  const _BarButton({
    required this.icon,
    required this.onPressed,
    required this.tooltip,
    this.iconSize = 24,
  });

  final IconData icon;
  final VoidCallback? onPressed;
  final String tooltip;
  final double iconSize;

  @override
  Widget build(BuildContext context) {
    return IconButton(
      visualDensity: VisualDensity.compact,
      padding: EdgeInsets.zero,
      constraints: const BoxConstraints(minWidth: 44, minHeight: 44),
      iconSize: iconSize,
      tooltip: tooltip,
      icon: Icon(icon),
      color: DimensionTokens.textPrimary,
      onPressed: onPressed,
    );
  }
}

class _Artwork extends StatelessWidget {
  const _Artwork({required this.item});
  final MediaItem item;

  @override
  Widget build(BuildContext context) {
    final uri = BrandAssets.mediaArtUri(item.artUri?.toString());
    return CachedNetworkImage(
      imageUrl: uri.toString(),
      fit: BoxFit.cover,
      memCacheWidth: 128,
      memCacheHeight: 128,
      errorWidget: (context, url, error) => ColoredBox(
        color: DimensionTokens.bgSurface,
        child: Icon(
          Icons.music_note,
          size: 20,
          color: DimensionTokens.textMuted,
        ),
      ),
    );
  }
}
