import 'dart:async';
import 'dart:math';
import 'package:flutter/material.dart';
import 'package:just_audio/just_audio.dart';
import 'package:audio_service/audio_service.dart';
import '../../core/models/discover_audio_models.dart';
import '../../core/services/discover_audio_service.dart';
import '../../core/services/audio_player_service.dart';
import '../../core/services/radio_background_sync_service.dart';
import '../../core/theme/networx_extensions.dart';
import '../pro_radio/widgets/add_to_playlist_sheet.dart';

class DiscoverAudioTab extends StatefulWidget {
  const DiscoverAudioTab({super.key, this.isActive = true});

  /// False once the listener leaves the Discover tab. The clip must not keep
  /// the shared player after that.
  final bool isActive;

  @override
  DiscoverAudioTabState createState() => DiscoverAudioTabState();
}

class DiscoverAudioTabState extends State<DiscoverAudioTab>
    with SingleTickerProviderStateMixin {
  static const int _pageSize = 12;
  final DiscoverAudioService _service = DiscoverAudioService();
  final AudioPlayer _player = AudioPlayerService().player;
  StreamSubscription<PlayerState>? _playerStateSub;
  StreamSubscription<SequenceState?>? _sequenceStateSub;

  bool _loading = true;
  bool _loadingMore = false;
  bool _busySwipe = false;
  String? _error;
  String? _nextCursor;
  List<DiscoverAudioSongCard> _cards = const [];
  int _shownAtMs = DateTime.now().millisecondsSinceEpoch;
  Timer? _clipStopTimer;
  List<DiscoverGenreOption> _genreOptions = const [];
  List<String> _selectedGenres = const [];
  String _seed =
      '${DateTime.now().millisecondsSinceEpoch}-${Random().nextInt(1 << 30)}';
  bool _clipIsAudible = false;
  int _playEpoch = 0;
  double _dragDx = 0;
  bool _dragActive = false;
  bool _flyingOff = false;
  late final AnimationController _coverMotion;

  static const double _swipeActionThreshold = 120;
  static const double _swipeMaxDx = 220;

  DiscoverAudioSongCard? get _currentCard =>
      _cards.isEmpty ? null : _cards.first;

  @override
  void initState() {
    super.initState();
    // Shared player also runs live radio. Soft-pause keeps music.playing=true
    // while muted — only treat the Discover clip as "playing" when that clip
    // is the loaded source, otherwise the button shows Pause and needs a
    // double-tap.
    _playerStateSub = _player.playerStateStream.listen((_) {
      _syncClipPlayingState();
    });
    _sequenceStateSub = _player.sequenceStateStream.listen((_) {
      _syncClipPlayingState();
    });
    _syncClipPlayingState();
    AudioPlayerService.handler.userPausedNotifier
        .addListener(_syncClipPlayingState);
    _coverMotion = AnimationController(
      vsync: this,
      duration: const Duration(seconds: 14),
    )..repeat(reverse: true);
    unawaited(_loadGenres());
    _loadPage(append: false);
  }

  Future<void> _loadGenres() async {
    try {
      final page = await _service.getGenres();
      if (!mounted) return;
      setState(() {
        _genreOptions = page.genres;
        _selectedGenres = page.selected;
      });
    } catch (_) {}
  }

  @override
  void didUpdateWidget(DiscoverAudioTab oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.isActive && !widget.isActive) {
      _abandonClip();
    }
  }

  @override
  void dispose() {
    _abandonClip();
    _coverMotion.dispose();
    AudioPlayerService.handler.userPausedNotifier
        .removeListener(_syncClipPlayingState);
    _playerStateSub?.cancel();
    _sequenceStateSub?.cancel();
    // Only stop if we're the ones playing a discover clip (check the media tag).
    // Calling _player.stop() unconditionally would kill radio playback when the
    // user simply navigates away from the Social tab.
    final currentTag = _player.sequenceState.currentSource?.tag;
    if (currentTag is MediaItem && currentTag.id.startsWith('discover:')) {
      _player.stop();
    }
    super.dispose();
  }

  String _clipMediaId(DiscoverAudioSongCard card) => 'discover:${card.songId}';

  bool _isCurrentClipLoaded(DiscoverAudioSongCard card) {
    final currentTag = _player.sequenceState.currentSource?.tag;
    if (currentTag is MediaItem) {
      return currentTag.id == _clipMediaId(card);
    }
    return false;
  }

  void _abandonClip() {
    _playEpoch++;
    _clipStopTimer?.cancel();
    RadioBackgroundSyncService.instance.releaseDiscoverClip();
  }

  /// True only when this card's clip is loaded and can actually be heard.
  /// A muted radio session shares this player, so "playing" alone is not enough.
  bool _isClipAudibleNow([DiscoverAudioSongCard? card]) {
    final c = card ?? _currentCard;
    if (c == null || c.clipUrl.isEmpty) return false;
    if (!_isCurrentClipLoaded(c)) return false;
    final handler = AudioPlayerService.handler;
    return _player.playing && !handler.userPaused && _player.volume > 0.001;
  }

  void _syncClipPlayingState() {
    if (!mounted) return;
    final next = _isClipAudibleNow();
    if (next == _clipIsAudible) return;
    setState(() => _clipIsAudible = next);
  }

  /// Discover shares the app-wide player with radio. Don't hijack it on startup.
  bool _radioOwnsPlayer() {
    if (RadioBackgroundSyncService.instance.playerScreenActive) return true;
    final currentTag = _player.sequenceState.currentSource?.tag;
    if (currentTag is MediaItem && currentTag.extras?['source'] == 'radio') {
      return true;
    }
    return false;
  }

  void _startClipStopTimer(DiscoverAudioSongCard card) {
    _clipStopTimer?.cancel();
    final capSeconds = card.clipDurationSeconds.clamp(1, 15).toDouble();
    _clipStopTimer = Timer(
      Duration(milliseconds: (capSeconds * 1000).toInt()),
      () async {
        try {
          await _player.pause();
          await _player.seek(Duration.zero);
        } catch (_) {}
      },
    );
  }

  /// App-bar / pull-to-refresh: reshuffle the full remaining Discover deck.
  Future<void> reshuffleFeed() => _loadPage(append: false);

  /// Clear the genre filter and the taste Discover learned from swipes.
  Future<void> resetPreferences() async {
    setState(() => _selectedGenres = const []);
    try {
      await _service.saveSelectedGenres(const []);
    } catch (_) {}
    await _resetDeck('full_reset');
  }

  Future<void> _loadPage({required bool append}) async {
    if (!append) {
      // New seed every refresh re-ranks the remaining clip list.
      _seed =
          '${DateTime.now().millisecondsSinceEpoch}-${Random().nextInt(1 << 30)}';
      _nextCursor = null;
      _cards = const [];
    }
    if (!mounted) return;
    if (append) {
      setState(() => _loadingMore = true);
    } else {
      setState(() {
        _loading = true;
        _error = null;
      });
    }

    try {
      final page = await _service.getFeed(
        limit: _pageSize,
        cursor: append ? _nextCursor : null,
        seed: _seed,
        genres: _selectedGenres,
      );
      if (!mounted) return;
      setState(() {
        _cards = append ? [..._cards, ...page.items] : page.items;
        _nextCursor = page.nextCursor;
      });
      _syncClipPlayingState();
      if (!append) {
        _shownAtMs = DateTime.now().millisecondsSinceEpoch;
        await _autoplayCurrent();
        _syncClipPlayingState();
      }
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = e.toString());
    } finally {
      if (mounted) {
        setState(() {
          _loading = false;
          _loadingMore = false;
        });
      }
    }
  }

  bool _clipLoadIsStale(int epoch, int discoverEpoch) {
    return !widget.isActive ||
        epoch != _playEpoch ||
        discoverEpoch != RadioBackgroundSyncService.instance.discoverEpoch;
  }

  Future<void> _autoplayCurrent({bool userInitiated = false}) async {
    _clipStopTimer?.cancel();
    final epoch = ++_playEpoch;
    final discoverEpoch = RadioBackgroundSyncService.instance.discoverEpoch;
    final card = _currentCard;
    if (_clipLoadIsStale(epoch, discoverEpoch)) return;
    if (card == null || card.clipUrl.isEmpty) {
      if (!userInitiated && _radioOwnsPlayer()) return;
      try {
        await _player.stop();
      } catch (_) {}
      return;
    }

    if (!userInitiated && _radioOwnsPlayer()) return;

    try {
      final applied = await AudioPlayerService().loadSource(
        AudioSource.uri(
          Uri.parse(card.clipUrl),
          tag: MediaItem(
            id: _clipMediaId(card),
            title: card.title,
            artist: card.artistDisplayName ?? card.artistName,
            artUri:
                (card.backgroundUrl != null && card.backgroundUrl!.isNotEmpty)
                ? Uri.tryParse(card.backgroundUrl!)
                : null,
          ),
        ),
        initialPosition: Duration.zero,
        isStale: () => _clipLoadIsStale(epoch, discoverEpoch),
      );
      if (!applied || _clipLoadIsStale(epoch, discoverEpoch)) {
        if (_clipLoadIsStale(epoch, discoverEpoch)) {
          unawaited(
            RadioBackgroundSyncService.instance.reclaimFromDiscoverClip(),
          );
        }
        return;
      }
      // The bottom mute belongs to the station. A clip the listener just
      // started should be heard, not inherit that mute.
      final handler = AudioPlayerService.handler;
      await handler.setUserPaused(false);
      await handler.applyOutputVolume();
      if (_clipLoadIsStale(epoch, discoverEpoch)) {
        unawaited(
          RadioBackgroundSyncService.instance.reclaimFromDiscoverClip(),
        );
        return;
      }
      unawaited(_player.play());
      _startClipStopTimer(card);
    } catch (e) {
      if (!mounted) return;
      final msg = e.toString();
      if (msg.contains('Loading interrupted')) return;
      setState(() => _error = 'Could not play clip preview.');
    }
  }

  /// Mute or unmute the clip. This is not play/pause — leaving Discover is
  /// what hands the player back to the radio.
  Future<void> _toggleClipMute() async {
    final card = _currentCard;
    if (card == null || card.clipUrl.isEmpty || !widget.isActive) return;

    if (!_isCurrentClipLoaded(card)) {
      await _autoplayCurrent(userInitiated: true);
      _syncClipPlayingState();
      return;
    }

    final handler = AudioPlayerService.handler;
    if (_isClipAudibleNow(card)) {
      await handler.setUserPaused(true);
    } else {
      await handler.setUserPaused(false);
      await handler.applyOutputVolume();
      if (!_player.playing) {
        unawaited(_player.play());
        _startClipStopTimer(card);
      }
    }
    _syncClipPlayingState();
  }

  Future<void> _applySwipe(String direction) async {
    final card = _currentCard;
    if (card == null || _busySwipe) return;

    final sign = direction == 'right_like' ? 1.0 : -1.0;
    final flyTo = sign * (MediaQuery.sizeOf(context).width + 160);
    setState(() {
      _busySwipe = true;
      _dragActive = false;
      _flyingOff = true;
      _dragDx = flyTo;
    });
    final decisionMs = DateTime.now().millisecondsSinceEpoch - _shownAtMs;
    // The card leaves immediately. The vote can finish in the background so
    // the next card isn't stuck waiting on the network.
    unawaited(() async {
      try {
        await _service.swipe(
          songId: card.songId,
          direction: direction,
          decisionMs: decisionMs < 0 ? 0 : decisionMs,
          listenMs: decisionMs < 0 ? 0 : decisionMs,
          clipDurationMs: (card.clipDurationSeconds * 1000).round(),
          muted: !_clipIsAudible,
        );
      } catch (e) {
        if (mounted) setState(() => _error = e.toString());
      }
    }());
    await Future<void>.delayed(const Duration(milliseconds: 340));
    if (!mounted) return;
    setState(() {
      _cards = _cards.skip(1).toList();
      _shownAtMs = DateTime.now().millisecondsSinceEpoch;
      _flyingOff = false;
      // Zero duration so the incoming card doesn't slide in from off-screen.
      _dragActive = true;
      _dragDx = 0;
      _busySwipe = false;
    });
    await _autoplayCurrent(userInitiated: true);
    if (_cards.length < 3 && _nextCursor != null) {
      unawaited(_loadPage(append: true));
    }
  }

  void _handleCardHorizontalDragStart(DragStartDetails details) {
    if (_busySwipe) return;
    setState(() => _dragActive = true);
  }

  void _handleCardHorizontalDragUpdate(DragUpdateDetails details) {
    if (_busySwipe) return;
    setState(() {
      final next = _dragDx + details.delta.dx;
      _dragDx = next.clamp(-_swipeMaxDx, _swipeMaxDx);
    });
  }

  void _handleCardHorizontalDragEnd(DragEndDetails details) {
    if (_busySwipe) return;
    final velocity = details.primaryVelocity ?? 0;
    final shouldSkip = _dragDx <= -_swipeActionThreshold || velocity <= -450;
    final shouldSave = _dragDx >= _swipeActionThreshold || velocity >= 450;

    if (shouldSkip) {
      unawaited(_applySwipe('left_skip'));
      return;
    }

    if (shouldSave) {
      unawaited(_applySwipe('right_like'));
      return;
    }

    setState(() {
      _dragActive = false;
      _dragDx = 0;
    });
  }

  String get _genreChipLabel {
    if (_selectedGenres.isEmpty) return 'All genres';
    if (_selectedGenres.length == 1) {
      final match = _genreOptions.where((g) => g.id == _selectedGenres.first);
      if (match.isNotEmpty) return match.first.label;
    }
    return '${_selectedGenres.length} genres';
  }

  String _clipBadge(DiscoverAudioSongCard card) {
    final seconds = '${card.clipDurationSeconds.toStringAsFixed(0)}s clip';
    if (card.genres.isEmpty) return seconds;
    return '$seconds • ${card.genres.first}';
  }

  Future<void> _openGenreFilter() async {
    if (_genreOptions.isEmpty) await _loadGenres();
    if (!mounted) return;
    final picked = await showModalBottomSheet<List<String>>(
      context: context,
      isScrollControlled: true,
      builder: (context) => DiscoverGenreFilterSheet(
        options: _genreOptions,
        initial: _selectedGenres,
      ),
    );
    if (picked == null || !mounted) return;
    setState(() => _selectedGenres = picked);
    try {
      await _service.saveSelectedGenres(picked);
    } catch (_) {}
    await _loadPage(append: false);
  }

  Future<void> _resetDeck(String mode) async {
    try {
      final available = await _service.resetDeck(mode);
      if (!mounted) return;
      if (available == 0 && mode == 'keep_preferences') {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Saved songs are back, but skipped clips stay hidden. Reset entirely or clear the genre filter to see more.',
            ),
          ),
        );
      }
      await _loadPage(append: false);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Could not reset the deck: $e')),
      );
    }
  }

  Future<void> _confirmFullReset() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Reset deck entirely?'),
        content: const Text(
          'This clears what Discover has learned about you and brings skipped clips back. Likes you already saved stay in your library.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Reset'),
          ),
        ],
      ),
    );
    if (ok == true) await _resetDeck('full_reset');
  }

  @override
  Widget build(BuildContext context) {
    final surfaces = context.networxSurfaces;
    final card = _currentCard;
    final swipeStrength = (_dragDx.abs() / _swipeActionThreshold).clamp(
      0.0,
      1.0,
    );
    final swipingRight = _dragDx > 0;
    final swipingLeft = _dragDx < 0;

    if (_loading && card == null) {
      return const Center(child: CircularProgressIndicator());
    }

    if (card == null) {
      return RefreshIndicator(
        onRefresh: reshuffleFeed,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          children: [
            const SizedBox(height: 80),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 28),
              child: Text(
                "You're out of clips in this deck.",
                textAlign: TextAlign.center,
                style: TextStyle(
                  color: surfaces.textSecondary,
                  fontSize: 16,
                  height: 1.45,
                ),
              ),
            ),
            const SizedBox(height: 16),
            DiscoverDeckResetActions(
              onKeepPreferences: () => _resetDeck('keep_preferences'),
              onFullReset: _confirmFullReset,
            ),
          ],
        ),
      );
    }

    return RefreshIndicator(
      onRefresh: reshuffleFeed,
      child: ListView(
        padding: const EdgeInsets.all(12),
        children: [
          Align(
            alignment: Alignment.centerLeft,
            child: ActionChip(
              avatar: const Icon(Icons.tune, size: 18),
              label: Text(_genreChipLabel),
              onPressed: _openGenreFilter,
            ),
          ),
          const SizedBox(height: 8),
          if (_error != null)
            Card(
              color: Theme.of(context).colorScheme.errorContainer,
              child: Padding(
                padding: const EdgeInsets.all(12),
                child: Text(_error!),
              ),
            ),
          GestureDetector(
            onHorizontalDragStart: _handleCardHorizontalDragStart,
            onHorizontalDragUpdate: _handleCardHorizontalDragUpdate,
            onHorizontalDragEnd: _handleCardHorizontalDragEnd,
            child: Stack(
              children: [
                Positioned.fill(
                  child: Container(
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(12),
                      color: swipingRight
                          ? Colors.teal.withValues(alpha: 0.22 * swipeStrength)
                          : swipingLeft
                          ? Colors.orange.withValues(
                              alpha: 0.22 * swipeStrength,
                            )
                          : Colors.transparent,
                    ),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 18),
                      child: Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Opacity(
                            opacity: swipingLeft ? swipeStrength : 0,
                            child: const Row(
                              children: [
                                Icon(Icons.keyboard_double_arrow_left),
                                SizedBox(width: 6),
                                Text('Skip'),
                              ],
                            ),
                          ),
                          Opacity(
                            opacity: swipingRight ? swipeStrength : 0,
                            child: const Row(
                              children: [
                                Icon(Icons.favorite_outline),
                                SizedBox(width: 6),
                                Text('Save'),
                              ],
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
                AnimatedContainer(
                  key: ValueKey(card.songId),
                  duration: _dragActive
                      ? Duration.zero
                      : Duration(milliseconds: _flyingOff ? 340 : 220),
                  curve: _flyingOff ? Curves.easeIn : Curves.easeOutCubic,
                  transform: Matrix4.identity()
                    ..setTranslationRaw(_dragDx, -_dragDx.abs() * 0.06, 0.0)
                    ..rotateZ((_dragDx / 700).clamp(-0.42, 0.42)),
                  child: Card(
                    clipBehavior: Clip.antiAlias,
                    child: Column(
                      children: [
                        AspectRatio(
                          aspectRatio: 1,
                          child: Stack(
                            fit: StackFit.expand,
                            children: [
                              AnimatedBuilder(
                                animation: _coverMotion,
                                builder: (context, child) {
                                  final t = Curves.easeInOut.transform(
                                    _coverMotion.value,
                                  );
                                  return Transform.translate(
                                    offset: Offset(
                                      (t - 0.5) * 18,
                                      (0.5 - t) * 12,
                                    ),
                                    child: Transform.scale(
                                      scale: 1.0 + (0.1 * t),
                                      child: child,
                                    ),
                                  );
                                },
                                child: (card.backgroundUrl != null &&
                                        card.backgroundUrl!.isNotEmpty)
                                    ? Image.network(
                                        card.backgroundUrl!,
                                        fit: BoxFit.cover,
                                        errorBuilder:
                                            (context, error, stackTrace) =>
                                                Container(
                                          decoration: BoxDecoration(
                                            gradient:
                                                surfaces.signatureGradient,
                                          ),
                                        ),
                                      )
                                    : Container(
                                        decoration: BoxDecoration(
                                          gradient: surfaces.signatureGradient,
                                        ),
                                      ),
                              ),
                              Container(
                                color: Colors.black.withValues(alpha: 0.35),
                              ),
                              Positioned(
                                top: 10,
                                left: 10,
                                child: Container(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 10,
                                    vertical: 6,
                                  ),
                                  decoration: BoxDecoration(
                                    color: Colors.black.withValues(alpha: 0.5),
                                    borderRadius: BorderRadius.circular(999),
                                  ),
                                  child: Text(
                                    _clipBadge(card),
                                    style: const TextStyle(color: Colors.white),
                                  ),
                                ),
                              ),
                              Positioned(
                                top: 10,
                                right: 10,
                                child: Container(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 10,
                                    vertical: 6,
                                  ),
                                  decoration: BoxDecoration(
                                    color: Colors.black.withValues(alpha: 0.5),
                                    borderRadius: BorderRadius.circular(999),
                                  ),
                                  child: Text(
                                    '${card.likeCount} likes',
                                    style: const TextStyle(color: Colors.white),
                                  ),
                                ),
                              ),
                              Positioned(
                                left: 14,
                                right: 14,
                                bottom: 14,
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      card.title,
                                      style: const TextStyle(
                                        color: Colors.white,
                                        fontSize: 24,
                                        fontWeight: FontWeight.w700,
                                      ),
                                      maxLines: 2,
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                    const SizedBox(height: 4),
                                    Text(
                                      card.artistDisplayName ?? card.artistName,
                                      style: const TextStyle(
                                        color: Colors.white70,
                                        fontSize: 14,
                                      ),
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                        ),
                        Padding(
                          padding: const EdgeInsets.fromLTRB(8, 10, 8, 12),
                          child: Row(
                            mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                            children: [
                              IconButton(
                                tooltip: 'Add to playlist',
                                onPressed: _busySwipe
                                    ? null
                                    : () async {
                                        final added = await AddToPlaylistSheet.show(
                                          context,
                                          songId: card.songId,
                                          songTitle: card.title,
                                        );
                                        if (added == true) {
                                          unawaited(
                                            _service.logEvent(
                                              songId: card.songId,
                                              artistId: card.artistId,
                                              eventType: 'playlist_add',
                                              genreIds: card.genres,
                                            ),
                                          );
                                        }
                                      },
                                icon: const Icon(Icons.add_circle_outline),
                                iconSize: 28,
                              ),
                              _SwipeCircleButton(
                                tooltip: 'Skip',
                                icon: Icons.thumb_down_alt_outlined,
                                onPressed: _busySwipe
                                    ? null
                                    : () => _applySwipe('left_skip'),
                              ),
                              _SwipeCircleButton(
                                tooltip: _clipIsAudible ? 'Mute' : 'Unmute',
                                icon: _clipIsAudible
                                    ? Icons.volume_up_rounded
                                    : Icons.volume_off_rounded,
                                filled: true,
                                large: true,
                                onPressed: _busySwipe ? null : _toggleClipMute,
                              ),
                              _SwipeCircleButton(
                                tooltip: 'Like',
                                icon: Icons.favorite,
                                filled: true,
                                onPressed: _busySwipe
                                    ? null
                                    : () => _applySwipe('right_like'),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          ),
          if (_loadingMore)
            const Padding(
              padding: EdgeInsets.only(top: 12),
              child: Center(child: CircularProgressIndicator()),
            ),
        ],
      ),
    );
  }
}

/// The two ways to refill an empty Discover deck.
class DiscoverDeckResetActions extends StatelessWidget {
  const DiscoverDeckResetActions({
    super.key,
    required this.onKeepPreferences,
    required this.onFullReset,
  });

  final VoidCallback onKeepPreferences;
  final VoidCallback onFullReset;

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        Center(
          child: FilledButton(
            onPressed: onKeepPreferences,
            child: const Text('Reset deck and save preferences'),
          ),
        ),
        const SizedBox(height: 8),
        Center(
          child: OutlinedButton(
            onPressed: onFullReset,
            child: const Text('Reset deck entirely'),
          ),
        ),
      ],
    );
  }
}

class DiscoverGenreFilterSheet extends StatefulWidget {
  const DiscoverGenreFilterSheet({
    super.key,
    required this.options,
    required this.initial,
  });

  final List<DiscoverGenreOption> options;
  final List<String> initial;

  @override
  State<DiscoverGenreFilterSheet> createState() => DiscoverGenreFilterSheetState();
}

class DiscoverGenreFilterSheetState extends State<DiscoverGenreFilterSheet> {
  late Set<String> _picked = widget.initial.toSet();

  @override
  Widget build(BuildContext context) {
    final favorites = widget.options.where((g) => g.isFavorite).toList();
    final rest = widget.options.where((g) => !g.isFavorite).toList();
    return SafeArea(
      child: SizedBox(
        height: MediaQuery.sizeOf(context).height * 0.72,
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 8, 4),
              child: Row(
                children: [
                  const Expanded(
                    child: Text(
                      'Genres',
                      style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
                    ),
                  ),
                  TextButton(
                    onPressed: () => setState(() {
                      _picked = widget.options.map((g) => g.id).toSet();
                    }),
                    child: const Text('Select all'),
                  ),
                  TextButton(
                    onPressed: () => setState(_picked.clear),
                    child: const Text('Clear all'),
                  ),
                ],
              ),
            ),
            Expanded(
              child: ListView(
                children: [
                  if (favorites.isNotEmpty)
                    const ListTile(
                      title: Text('Your favorite genres'),
                      dense: true,
                    ),
                  for (final genre in favorites) _tile(genre),
                  const ListTile(title: Text('Most popular'), dense: true),
                  for (final genre in rest) _tile(genre),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.all(12),
              child: FilledButton(
                onPressed: () => Navigator.pop(context, _picked.toList()),
                child: const Text('Apply'),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _tile(DiscoverGenreOption genre) {
    return CheckboxListTile(
      value: _picked.contains(genre.id),
      onChanged: (checked) {
        setState(() {
          if (checked == true) {
            _picked.add(genre.id);
          } else {
            _picked.remove(genre.id);
          }
        });
      },
      title: Text(genre.label),
      subtitle: Text('${genre.songCount} clips'),
      controlAffinity: ListTileControlAffinity.leading,
    );
  }
}

class _SwipeCircleButton extends StatelessWidget {
  const _SwipeCircleButton({
    required this.tooltip,
    required this.icon,
    required this.onPressed,
    this.filled = false,
    this.large = false,
  });

  final String tooltip;
  final IconData icon;
  final VoidCallback? onPressed;
  final bool filled;
  final bool large;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final size = large ? 58.0 : 48.0;
    final bg = filled ? scheme.primary : scheme.surfaceContainerHighest;
    final fg = filled ? scheme.onPrimary : scheme.onSurface;
    return Tooltip(
      message: tooltip,
      child: Material(
        color: bg,
        shape: const CircleBorder(),
        child: InkWell(
          customBorder: const CircleBorder(),
          onTap: onPressed,
          child: SizedBox(
            width: size,
            height: size,
            child: Icon(icon, color: fg, size: large ? 30 : 22),
          ),
        ),
      ),
    );
  }
}
