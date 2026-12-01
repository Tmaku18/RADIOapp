import 'dart:async';

import 'package:audio_service/audio_service.dart';
import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:just_audio/just_audio.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';
import '../../core/auth/auth_service.dart';
import '../../core/brand/brand_assets.dart';
import '../../core/navigation/app_routes.dart';
import '../../core/models/song.dart';
import '../../core/models/song_sort.dart';
import '../../core/services/audio_player_service.dart';
import '../../core/services/refinery_service.dart';
import '../../core/services/songs_service.dart';
import '../../core/services/payments_service.dart';
import '../../core/theme/networx_extensions.dart';
import '../../core/theme/dimension_tokens.dart';
import '../../widgets/dimension/dimension_widgets.dart';
import '../../widgets/clip_window_sheet.dart';
import '../refinery/refinery_submit_sheet.dart';
import 'fan_list_sheet.dart';

class StudioScreen extends StatefulWidget {
  const StudioScreen({super.key, this.onOpenNavDrawer});

  /// Opens the app's left navigation drawer (shown as a hamburger in the bar).
  final VoidCallback? onOpenNavDrawer;

  @override
  State<StudioScreen> createState() => _StudioScreenState();
}

class _StudioScreenState extends State<StudioScreen>
    with SingleTickerProviderStateMixin {
  final SongsService _songs = SongsService();
  final RefineryService _refinery = RefineryService();
  final AudioPlayer _player = AudioPlayerService().player;
  late final TabController _tabController;
  bool _loading = true;
  bool _likedLoading = false;
  bool _favoritesLoading = false;
  List<Song> _items = const [];
  SongSort _trackSort = SongSort.newest;
  List<LibrarySong> _liked = const [];
  List<LibrarySong> _favorites = const [];
  String? _activeSongId;
  String? _preparingSongId;
  String? _deletingSongId;
  bool _isPlaying = false;
  StreamSubscription<PlayerState>? _playerStateSub;

  // Tab indices: 0 Tracks · 1 Liked (🔥) · 2 Favorites (⭐)
  static const int _tabLiked = 1;
  static const int _tabFavorites = 2;

  @override
  void initState() {
    super.initState();
    _tabController = TabController(length: 3, vsync: this);
    _tabController.addListener(() {
      if (_tabController.indexIsChanging) return;
      if (_tabController.index == _tabLiked &&
          _liked.isEmpty &&
          !_likedLoading) {
        unawaited(_loadLiked());
      }
      if (_tabController.index == _tabFavorites &&
          _favorites.isEmpty &&
          !_favoritesLoading) {
        unawaited(_loadFavorites());
      }
    });
    _load();
    unawaited(_loadLiked());
    unawaited(_loadFavorites());
    _playerStateSub = _player.playerStateStream.listen((s) {
      if (!mounted) return;
      setState(() => _isPlaying = s.playing);
    });
    // Listeners land on Liked; artists keep Tracks first.
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      final auth = Provider.of<AuthService>(context, listen: false);
      final profile = await auth.getUserProfile();
      final role = profile?.role;
      final isUploader = role == 'artist' ||
          role == 'admin' ||
          role == 'service_provider' ||
          role == 'dj' ||
          role == 'musician';
      if (!isUploader && mounted) {
        _tabController.index = _tabLiked;
      }
    });
  }

  @override
  void dispose() {
    _tabController.dispose();
    _playerStateSub?.cancel();
    super.dispose();
  }

  List<Song> get _sortedTracks {
    final copy = [..._items];
    copy.sort(
      (a, b) => compareBySongSort(
        _trackSort,
        titleA: a.title,
        titleB: b.title,
        createdA: a.createdAt,
        createdB: b.createdAt,
        likesA: a.likeCount,
        likesB: b.likeCount,
        heardA: a.listenCount ?? a.playCount,
        heardB: b.listenCount ?? b.playCount,
      ),
    );
    return copy;
  }

  Future<void> _loadLiked() async {
    setState(() => _likedLoading = true);
    try {
      final items = await _songs.getLibrary(limit: 200);
      if (!mounted) return;
      setState(() {
        _liked = items;
        _likedLoading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() => _likedLoading = false);
    }
  }

  Future<void> _loadFavorites() async {
    setState(() => _favoritesLoading = true);
    try {
      final items = await _songs.getFavorites(limit: 200);
      if (!mounted) return;
      setState(() {
        _favorites = items;
        _favoritesLoading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() => _favoritesLoading = false);
    }
  }

  /// Artists always stream their own uploads in full — the backend entitles
  /// the uploader, so /songs/:id/stream returns a signed full-length URL.
  Future<void> _playFull(Song song) async {
    if (_activeSongId == song.id) {
      if (_isPlaying) {
        await _player.pause();
      } else {
        await _player.play();
      }
      return;
    }
    if (_preparingSongId != null) return;
    setState(() => _preparingSongId = song.id);
    try {
      final url = (await _songs.getStreamUrl(song.id)) ??
          (song.audioUrl.isNotEmpty ? song.audioUrl : null);
      if (url == null || url.isEmpty) {
        throw Exception('No playable audio for this song yet.');
      }
      await AudioPlayerService().loadSource(
        AudioSource.uri(
          Uri.parse(url),
          tag: MediaItem(
            id: song.id,
            title: song.title,
            artist: song.artistName,
            artUri: BrandAssets.mediaArtUri(song.artworkUrl),
            // Own upload — seekable in the bottom bar (not radio-locked).
            extras: const {'source': 'discography'},
          ),
        ),
      );
      await _player.play();
      if (!mounted) return;
      setState(() => _activeSongId = song.id);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Could not play this song: $e')),
      );
    } finally {
      if (mounted) setState(() => _preparingSongId = null);
    }
  }

  Future<void> _load() async {
    setState(() => _loading = true);
    try {
      final auth = Provider.of<AuthService>(context, listen: false);
      await auth.getUserProfile();
      List<Song> items = const [];
      try {
        items = await _songs.getMine();
      } catch (_) {
        // Listeners may not have upload access — Liked / Favorites still work.
        items = const [];
      }
      if (!mounted) return;
      setState(() => _items = items);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  String _likeTimeAgo(DateTime? dt) {
    if (dt == null) return 'Recently';
    final local = dt.toLocal();
    final diff = DateTime.now().difference(local);
    if (diff.inMinutes < 1) return 'Just now';
    if (diff.inMinutes < 60) return '${diff.inMinutes}m ago';
    if (diff.inHours < 24) return '${diff.inHours}h ago';
    if (diff.inDays < 7) return '${diff.inDays}d ago';
    return '${local.month}/${local.day}/${local.year}';
  }

  Future<void> _showLikesSheet(Song song) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (context) {
        final surfaces = context.networxSurfaces;
        return SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 16),
            child: FutureBuilder<SongLikesResponse>(
              future: _songs.getLikes(song.id),
              builder: (context, snap) {
                if (snap.connectionState == ConnectionState.waiting) {
                  return const SizedBox(
                    height: 220,
                    child: Center(child: CircularProgressIndicator()),
                  );
                }
                if (snap.hasError) {
                  return SizedBox(
                    height: 220,
                    child: Center(
                      child: Text(
                        'Could not load likes.',
                        style: TextStyle(color: surfaces.textSecondary),
                      ),
                    ),
                  );
                }
                final data = snap.data ??
                    const SongLikesResponse(totalLikes: 0, likes: <SongLikeUser>[]);
                return SizedBox(
                  height: MediaQuery.of(context).size.height * 0.6,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Likes for "${song.title}" (${data.totalLikes})',
                        style: Theme.of(context).textTheme.titleMedium,
                      ),
                      const SizedBox(height: 12),
                      if (data.likes.isEmpty)
                        Expanded(
                          child: Center(
                            child: Text(
                              'No likes yet.',
                              style: TextStyle(color: surfaces.textSecondary),
                            ),
                          ),
                        )
                      else
                        Expanded(
                          child: ListView.separated(
                            itemCount: data.likes.length,
                            separatorBuilder: (context, index) =>
                                const Divider(height: 1),
                            itemBuilder: (context, index) {
                              final like = data.likes[index];
                              return ListTile(
                                contentPadding: EdgeInsets.zero,
                                leading: CircleAvatar(
                                  backgroundImage:
                                      (like.avatarUrl ?? '').trim().isNotEmpty
                                      ? CachedNetworkImageProvider(like.avatarUrl!)
                                      : null,
                                  child: (like.avatarUrl ?? '').trim().isEmpty
                                      ? const Icon(Icons.person_outline)
                                      : null,
                                ),
                                title: Text(
                                  like.displayName?.trim().isNotEmpty == true
                                      ? like.displayName!
                                      : 'Unknown user',
                                ),
                                subtitle: Text(_likeTimeAgo(like.likedAt)),
                              );
                            },
                          ),
                        ),
                    ],
                  ),
                );
              },
            ),
          ),
        );
      },
    );
  }

  Future<void> _openFans() async {
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (_) => const FanListSheet(),
    );
  }

  Future<void> _openPayouts() async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => const _PayoutsSheet(),
    );
  }

  Future<void> _openSampleTrim(Song song) async {
    final double start = song.sampleStartSeconds;
    final double end =
        (song.sampleEndSeconds != null && song.sampleEndSeconds! > start)
            ? song.sampleEndSeconds!
            : start + _kSampleLengthSeconds;
    final updated = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => ClipWindowSheet(
        audioUrl: song.audioUrl,
        displayTitle: song.title,
        durationSeconds: song.durationSeconds,
        heading: 'Set preview sample',
        saveLabel: 'Save sample',
        savedMessage: 'Sample saved. Rendering preview…',
        minLength: _kSampleMinSeconds,
        maxLength: _kSampleLengthSeconds,
        initialStart: start,
        initialEnd: end,
        alreadySet: song.sampleUrl != null || song.sampleStartSeconds > 0,
        overwriteWarning:
            'A sample is already set (${clipFmtTime(start)} – ${clipFmtTime(end)}). Saving overwrites it.',
        onSave: (s, e) =>
            _songs.setSample(song.id, s, endSeconds: e),
      ),
    );
    if (updated == true && mounted) await _load();
  }

  Future<void> _deleteSong(Song song) async {
    if (_deletingSongId != null) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Delete song?'),
        content: Text(
          'Delete "${song.title}"? This removes the song from My Songs and the radio. It cannot be undone.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    setState(() => _deletingSongId = song.id);
    try {
      await _songs.deleteSong(song.id);
      if (_activeSongId == song.id) {
        await _player.stop();
      }
      if (!mounted) return;
      setState(() {
        _items = _items.where((item) => item.id != song.id).toList();
        if (_activeSongId == song.id) _activeSongId = null;
      });
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Could not delete this song: $e')),
      );
    } finally {
      if (mounted) setState(() => _deletingSongId = null);
    }
  }

  Future<void> _renameSong(Song song) async {
    final next = await showDialog<String>(
      context: context,
      builder: (_) => _RenameSongDialog(initial: song.title),
    );
    final title = next?.trim() ?? '';
    if (title.isEmpty || title == song.title) return;
    try {
      final saved = await _songs.updateTitle(song.id, title);
      if (!mounted) return;
      setState(() {
        _items = [
          for (final item in _items)
            if (item.id == song.id) item.withTitle(saved) else item,
        ];
      });
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Could not rename this song: $e')),
      );
    }
  }

  Future<void> _openLyricsEditor(Song song) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => _LyricsSheet(song: song, songsService: _songs),
    );
  }

  Future<void> _openDiscoverClip(Song song) async {
    final double start = song.discoverClipStartSeconds ?? 0;
    final double? storedEnd = song.discoverClipEndSeconds;
    final double end = (storedEnd != null && storedEnd > start)
        ? storedEnd
        : start + _kDiscoverClipMaxSeconds;
    final updated = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => ClipWindowSheet(
        audioUrl: song.audioUrl,
        displayTitle: song.title,
        durationSeconds: song.durationSeconds,
        heading: 'Set Discover clip',
        saveLabel: 'Publish to Discover',
        savedMessage: 'Discover clip saved. Rendering…',
        minLength: _kDiscoverClipMinSeconds,
        maxLength: _kDiscoverClipMaxSeconds,
        initialStart: start,
        initialEnd: end,
        alreadySet:
            song.discoverEnabled || song.discoverClipStartSeconds != null,
        overwriteWarning:
            'A Discover clip is already set (${clipFmtTime(start)} – ${clipFmtTime(end)}). Saving overwrites it.',
        onSave: (s, e) => _songs.publishDiscover(
          song.id,
          clipStartSeconds: s,
          clipEndSeconds: e,
        ),
      ),
    );
    if (updated == true && mounted) await _load();
  }

  @override
  Widget build(BuildContext context) {
    final surfaces = context.networxSurfaces;
    final scheme = Theme.of(context).colorScheme;

    return Scaffold(
      backgroundColor: Colors.transparent,
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        leading: widget.onOpenNavDrawer != null
            ? IconButton(
                icon: const Icon(Icons.menu),
                tooltip: 'Menu',
                onPressed: widget.onOpenNavDrawer,
              )
            : null,
        title: const Text('My Songs'),
        actions: [
          IconButton(
            onPressed: _loading
                ? null
                : () {
                    unawaited(_load());
                    unawaited(_loadLiked());
                    unawaited(_loadFavorites());
                  },
            icon: const Icon(Icons.refresh),
          ),
        ],
        bottom: TabBar(
          controller: _tabController,
          tabs: const [
            Tab(text: 'Tracks'),
            Tab(text: 'Liked'),
            Tab(text: 'Favorites'),
          ],
        ),
      ),
      body: TabBarView(
        controller: _tabController,
        children: [
          _loading
              ? const Center(child: CircularProgressIndicator())
              : ListView(
                  padding: const EdgeInsets.all(16),
                  children: [
                    Card(
                      child: Padding(
                        padding: const EdgeInsets.all(16),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            Text(
                              'Manage your uploaded songs and track performance',
                              style: TextStyle(
                                color: surfaces.textSecondary,
                                fontSize: 13,
                              ),
                            ),
                            const SizedBox(height: 12),
                            Wrap(
                              spacing: 8,
                              runSpacing: 8,
                              alignment: WrapAlignment.end,
                              children: [
                                FilledButton.icon(
                                  onPressed: () {
                                    Navigator.pushNamed(
                                            context, AppRoutes.upload)
                                        .then((_) => _load());
                                  },
                                  icon: const Icon(Icons.upload),
                                  label: const Text('Upload New Song'),
                                ),
                                OutlinedButton.icon(
                                  onPressed: () {
                                    Navigator.pushNamed(
                                      context,
                                      AppRoutes.analytics,
                                    );
                                  },
                                  icon: const Icon(Icons.show_chart),
                                  label: const Text('Analytics'),
                                ),
                                OutlinedButton.icon(
                                  onPressed: () {
                                    Navigator.pushNamed(
                                            context, AppRoutes.liveServices)
                                        .then((_) => _load());
                                  },
                                  icon: const Icon(
                                      Icons.event_available_outlined),
                                  label: const Text('Live services'),
                                ),
                                OutlinedButton.icon(
                                  onPressed: _openPayouts,
                                  icon: const Icon(Icons.payments_outlined),
                                  label: const Text('Payouts'),
                                ),
                                OutlinedButton.icon(
                                  onPressed: _openFans,
                                  icon: const Icon(Icons.mail_outline),
                                  label: const Text('Email list'),
                                ),
                              ],
                            ),
                          ],
                        ),
                      ),
                    ),
                    const SizedBox(height: 12),
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            'Tracks',
                            style: DimensionTypography.cardTitle(fontSize: 20),
                          ),
                        ),
                        DropdownButton<SongSort>(
                          value: _trackSort,
                          underline: const SizedBox.shrink(),
                          items: [
                            for (final sort in SongSort.values)
                              DropdownMenuItem(
                                value: sort,
                                child: Text(songSortLabels[sort] ?? ''),
                              ),
                          ],
                          onChanged: (value) {
                            if (value == null) return;
                            setState(() => _trackSort = value);
                          },
                        ),
                        TextButton(
                          onPressed: () {
                            Navigator.pushNamed(context, AppRoutes.credits)
                                .then((_) => _load());
                          },
                          child: const Text('History'),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    if (_items.isEmpty)
                      Center(
                        child: Padding(
                          padding: const EdgeInsets.symmetric(vertical: 24),
                          child: Text(
                            'No songs yet. Upload your first song to get on the radio.',
                            style: TextStyle(color: surfaces.textSecondary),
                            textAlign: TextAlign.center,
                          ),
                        ),
                      )
                    else
                      ...(_sortedTracks.map((s) => Padding(
                            padding: const EdgeInsets.only(bottom: 10),
                            child: Card(
                              child: Padding(
                                padding:
                                    const EdgeInsets.fromLTRB(12, 12, 12, 10),
                                child: Column(
                                  crossAxisAlignment:
                                      CrossAxisAlignment.stretch,
                                  children: [
                                    Row(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.start,
                                      children: [
                                        _PlayFullButton(
                                      song: s,
                                      isActive: _activeSongId == s.id,
                                      isPlaying:
                                          _activeSongId == s.id && _isPlaying,
                                      isPreparing: _preparingSongId == s.id,
                                      onPressed: () => _playFull(s),
                                    ),
                                    const SizedBox(width: 12),
                                    Expanded(
                                      child: Column(
                                        crossAxisAlignment:
                                            CrossAxisAlignment.start,
                                        children: [
                                          Row(
                                            crossAxisAlignment:
                                                CrossAxisAlignment.start,
                                            children: [
                                              Expanded(
                                                child: Text(
                                                  s.title,
                                                  maxLines: 2,
                                                  overflow:
                                                      TextOverflow.ellipsis,
                                                  style: const TextStyle(
                                                    fontWeight: FontWeight.w700,
                                                    fontSize: 15,
                                                  ),
                                                ),
                                              ),
                                              IconButton(
                                                tooltip: 'Edit name',
                                                visualDensity:
                                                    VisualDensity.compact,
                                                padding: EdgeInsets.zero,
                                                constraints:
                                                    const BoxConstraints(
                                                  minWidth: 32,
                                                  minHeight: 32,
                                                ),
                                                onPressed: () => _renameSong(s),
                                                icon: const Icon(
                                                  Icons.edit_outlined,
                                                  size: 18,
                                                ),
                                              ),
                                              IconButton(
                                                tooltip: 'Delete song',
                                                visualDensity:
                                                    VisualDensity.compact,
                                                padding: EdgeInsets.zero,
                                                constraints:
                                                    const BoxConstraints(
                                                  minWidth: 32,
                                                  minHeight: 32,
                                                ),
                                                onPressed: _deletingSongId ==
                                                        s.id
                                                    ? null
                                                    : () => _deleteSong(s),
                                                icon: _deletingSongId == s.id
                                                    ? const SizedBox(
                                                        width: 18,
                                                        height: 18,
                                                        child:
                                                            CircularProgressIndicator(
                                                          strokeWidth: 2,
                                                        ),
                                                      )
                                                    : Icon(
                                                        Icons.delete_outline,
                                                        size: 18,
                                                        color: scheme.error,
                                                      ),
                                              ),
                                            ],
                                          ),
                                          const SizedBox(height: 4),
                                          Text(
                                            '${s.status} · ${s.earsReachedCount} ears reached · ${s.likeCount} likes',
                                            maxLines: 2,
                                            overflow: TextOverflow.ellipsis,
                                            style: TextStyle(
                                              color: surfaces.textSecondary,
                                              fontSize: 12,
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                    const SizedBox(width: 8),
                                    Column(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.end,
                                      children: [
                                        Text(
                                          '${s.creditsRemaining}',
                                          style: TextStyle(
                                            color: scheme.primary,
                                            fontWeight: FontWeight.w700,
                                            fontSize: 16,
                                          ),
                                        ),
                                        Text(
                                          'plays left',
                                          style: TextStyle(
                                            color: surfaces.textMuted,
                                            fontSize: 11,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ],
                                ),
                                if (s.showCopyrightMatchCard) ...[
                                  const SizedBox(height: 10),
                                  _CopyrightMatchCard(song: s),
                                ] else if (s.status == 'rejected') ...[
                                  const SizedBox(height: 10),
                                  Container(
                                    width: double.infinity,
                                    padding: const EdgeInsets.all(10),
                                    decoration: BoxDecoration(
                                      color: Colors.red.withValues(alpha: 0.12),
                                      borderRadius: BorderRadius.circular(10),
                                      border: Border.all(
                                        color: Colors.red.withValues(alpha: 0.35),
                                      ),
                                    ),
                                    child: Text(
                                      s.rejectionReason?.trim().isNotEmpty == true
                                          ? 'Not approved — ${s.rejectionReason!.trim()}'
                                          : 'Not approved. Check notifications for details, or contact support.',
                                      style: TextStyle(
                                        color: Theme.of(context)
                                            .colorScheme
                                            .onSurface,
                                        fontSize: 12,
                                        height: 1.35,
                                      ),
                                    ),
                                  ),
                                ],
                                if (s.status == 'approved') ...[
                                  const SizedBox(height: 10),
                                  Wrap(
                                    spacing: 8,
                                    runSpacing: 8,
                                    children: [
                                      FilledButton(
                                        onPressed: () {
                                          Navigator.pushNamed(
                                            context,
                                            AppRoutes.buyPlays,
                                            arguments: s,
                                          ).then((result) {
                                            if (result == true) _load();
                                          });
                                        },
                                        child: const Text('Buy placements'),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: 4),
                                  Wrap(
                                    spacing: 4,
                                    runSpacing: 0,
                                    crossAxisAlignment:
                                        WrapCrossAlignment.center,
                                    children: [
                                      if (s.inRefinery)
                                        Chip(
                                          visualDensity: VisualDensity.compact,
                                          label: const Text('In The Refinery'),
                                          avatar: Icon(
                                            Icons.science_outlined,
                                            size: 18,
                                            color: scheme.primary,
                                          ),
                                        ),
                                      if (s.inRefinery)
                                        TextButton.icon(
                                          onPressed: () => Navigator.pushNamed(
                                            context,
                                            AppRoutes.refineryAnalytics,
                                            arguments: s.id,
                                          ),
                                          icon: const Icon(Icons.bar_chart),
                                          label: const Text('View reviews'),
                                        ),
                                      TextButton.icon(
                                        onPressed: () => _showLikesSheet(s),
                                        icon: const Icon(Icons.favorite_border),
                                        label: const Text('View likes'),
                                      ),
                                      TextButton.icon(
                                        onPressed: () => _openSampleTrim(s),
                                        icon: Icon(
                                          (s.sampleUrl != null ||
                                                  s.sampleStartSeconds > 0)
                                              ? Icons.check_circle_outline
                                              : Icons.cut,
                                        ),
                                        label: Text(
                                          (s.sampleUrl != null ||
                                                  s.sampleStartSeconds > 0)
                                              ? 'Edit sample'
                                              : 'Set sample',
                                        ),
                                      ),
                                      TextButton.icon(
                                        onPressed: () => _openDiscoverClip(s),
                                        icon: Icon(
                                          (s.discoverEnabled ||
                                                  s.discoverClipStartSeconds !=
                                                      null)
                                              ? Icons.check_circle_outline
                                              : Icons.swipe_outlined,
                                        ),
                                        label: Text(
                                          (s.discoverEnabled ||
                                                  s.discoverClipStartSeconds !=
                                                      null)
                                              ? 'Edit Discover clip'
                                              : 'Set Discover clip',
                                        ),
                                      ),
                                      TextButton.icon(
                                        onPressed: () => _openLyricsEditor(s),
                                        icon: const Icon(
                                          Icons.lyrics_outlined,
                                        ),
                                        label: const Text('Lyrics'),
                                      ),
                                      TextButton.icon(
                                        onPressed: s.inRefinery
                                            ? null
                                            : () async {
                                                final messenger =
                                                    ScaffoldMessenger.of(
                                                  context,
                                                );
                                                final ok =
                                                    await showRefinerySubmitSheet(
                                                  context,
                                                  songId: s.id,
                                                  songTitle: s.title,
                                                );
                                                if (!mounted) return;
                                                if (ok) {
                                                  await _load();
                                                  if (!mounted) return;
                                                  messenger.showSnackBar(
                                                    SnackBar(
                                                      content: Text(
                                                        '"${s.title}" is in The Refinery',
                                                      ),
                                                    ),
                                                  );
                                                }
                                              },
                                        icon: const Icon(
                                          Icons.add_circle_outline,
                                        ),
                                        label: const Text('Add to Refinery'),
                                      ),
                                      TextButton.icon(
                                        onPressed: !s.inRefinery
                                            ? null
                                            : () async {
                                                final messenger =
                                                    ScaffoldMessenger.of(
                                                  context,
                                                );
                                                try {
                                                  await _refinery
                                                      .removeSongFromRefinery(
                                                    s.id,
                                                  );
                                                  if (mounted) await _load();
                                                } catch (e) {
                                                  if (mounted) {
                                                    messenger.showSnackBar(
                                                      SnackBar(
                                                        content: Text(
                                                          'Refinery: $e',
                                                        ),
                                                      ),
                                                    );
                                                  }
                                                }
                                              },
                                        icon: const Icon(
                                          Icons.remove_circle_outline,
                                        ),
                                        label: const Text(
                                          'Remove from Refinery',
                                        ),
                                      ),
                                    ],
                                  ),
                                ],
                              ],
                            ),
                          ),
                        ),
                      ))),
                  ],
                ),
          _buildLikedTab(surfaces),
          _buildFavoritesTab(surfaces),
        ],
      ),
    );
  }

  Widget _buildLikedTab(NetworxSurfaces surfaces) {
    if (_likedLoading && _liked.isEmpty) {
      return const Center(child: CircularProgressIndicator());
    }
    return RefreshIndicator(
      onRefresh: _loadLiked,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.all(16),
        children: [
          Text(
            'Songs you liked with 🔥. On the radio, 🔥 is to the right of the song title. Likes stay here and do not send play alerts.',
            style: TextStyle(color: surfaces.textSecondary, fontSize: 13),
          ),
          const SizedBox(height: 12),
          if (_liked.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 32),
              child: Center(
                child: Text(
                  'No liked songs yet. On the radio, tap 🔥 to the right of the song title.',
                  style: TextStyle(color: surfaces.textSecondary),
                  textAlign: TextAlign.center,
                ),
              ),
            )
          else
            ..._liked.map(
              (song) => _buildLibrarySongTile(
                surfaces,
                song,
                trailingIcon: const Icon(Icons.local_fire_department),
                removeTooltip: 'Remove like',
                onRemove: () => _unlike(song),
                source: 'liked',
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildFavoritesTab(NetworxSurfaces surfaces) {
    if (_favoritesLoading && _favorites.isEmpty) {
      return const Center(child: CircularProgressIndicator());
    }
    return RefreshIndicator(
      onRefresh: _loadFavorites,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.all(16),
        children: [
          Text(
            'Songs you starred. On the radio, the star is to the right of the speaker button, under the progress bar. We’ll notify you when they’re about to play.',
            style: TextStyle(color: surfaces.textSecondary, fontSize: 13),
          ),
          const SizedBox(height: 12),
          if (_favorites.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 32),
              child: Center(
                child: Text(
                  'No favorites yet. On the radio, tap the star to the right of the speaker button.',
                  style: TextStyle(color: surfaces.textSecondary),
                  textAlign: TextAlign.center,
                ),
              ),
            )
          else
            ..._favorites.map(
              (fav) => _buildLibrarySongTile(
                surfaces,
                fav,
                trailingIcon: const Icon(
                  Icons.star,
                  color: Color(0xFFFFC107),
                ),
                removeTooltip: 'Remove favorite',
                onRemove: () => _unfavorite(fav),
                source: 'favorites',
              ),
            ),
        ],
      ),
    );
  }

  void _openArtistForSong(LibrarySong song) {
    final artistId = song.artistId.trim();
    if (artistId.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Artist profile unavailable for this song.')),
      );
      return;
    }
    unawaited(
      AppRoutes.openArtistProfile(
        context,
        artistId: artistId,
        songId: song.id,
      ),
    );
  }

  Widget _buildLibrarySongTile(
    NetworxSurfaces surfaces,
    LibrarySong song, {
    required Widget trailingIcon,
    required String removeTooltip,
    required VoidCallback onRemove,
    required String source,
  }) {
    final artwork = (song.artworkUrl ?? '').trim();
    final active = _activeSongId == song.id;
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Card(
        child: ListTile(
          onTap: () => _openArtistForSong(song),
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 12,
            vertical: 6,
          ),
          leading: ClipRRect(
            borderRadius: BorderRadius.circular(DimensionTokens.tileRadius),
            child: SizedBox(
              width: 48,
              height: 48,
              child: artwork.isNotEmpty
                  ? CachedNetworkImage(
                      imageUrl: artwork,
                      fit: BoxFit.cover,
                      errorWidget: (_, error, stackTrace) => const ColoredBox(
                        color: Colors.black26,
                        child: Icon(Icons.music_note),
                      ),
                    )
                  : const ColoredBox(
                      color: Colors.black26,
                      child: Icon(Icons.music_note),
                    ),
            ),
          ),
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
          trailing: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              IconButton(
                tooltip: active && _isPlaying ? 'Pause' : 'Play',
                onPressed: () => _playLibrarySong(song, source: source),
                icon: Icon(
                  active && _isPlaying
                      ? Icons.pause_circle
                      : Icons.play_circle,
                ),
              ),
              IconButton(
                tooltip: removeTooltip,
                onPressed: onRemove,
                icon: trailingIcon,
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _playLibrarySong(
    LibrarySong song, {
    required String source,
  }) async {
    if (_activeSongId == song.id) {
      if (_isPlaying) {
        await _player.pause();
      } else {
        await _player.play();
      }
      return;
    }
    if (_preparingSongId != null) return;
    setState(() => _preparingSongId = song.id);
    try {
      final url = (await _songs.getStreamUrl(song.id)) ??
          ((song.audioUrl ?? '').isNotEmpty ? song.audioUrl : null) ??
          ((song.sampleUrl ?? '').isNotEmpty ? song.sampleUrl : null);
      if (url == null || url.isEmpty) {
        throw Exception('No playable audio for this song yet.');
      }
      await AudioPlayerService().loadSource(
        AudioSource.uri(
          Uri.parse(url),
          tag: MediaItem(
            id: song.id,
            title: song.title,
            artist: song.artistName,
            artUri: BrandAssets.mediaArtUri(song.artworkUrl),
            extras: {'source': source},
          ),
        ),
      );
      await _player.play();
      if (!mounted) return;
      setState(() => _activeSongId = song.id);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Could not play this song: $e')),
      );
    } finally {
      if (mounted) setState(() => _preparingSongId = null);
    }
  }

  Future<void> _unlike(LibrarySong song) async {
    try {
      await _songs.unlike(song.id);
      if (!mounted) return;
      setState(() {
        _liked = _liked.where((f) => f.id != song.id).toList();
      });
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Could not remove like: $e')),
      );
    }
  }

  Future<void> _unfavorite(LibrarySong fav) async {
    try {
      await _songs.unfavorite(fav.id);
      if (!mounted) return;
      setState(() {
        _favorites = _favorites.where((f) => f.id != fav.id).toList();
      });
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Could not remove favorite: $e')),
      );
    }
  }
}

/// Artwork thumbnail with a play/pause overlay so artists can listen to their
/// own uploads in full straight from My Songs.
class _PlayFullButton extends StatelessWidget {
  const _PlayFullButton({
    required this.song,
    required this.isActive,
    required this.isPlaying,
    required this.isPreparing,
    required this.onPressed,
  });

  final Song song;
  final bool isActive;
  final bool isPlaying;
  final bool isPreparing;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final artwork = (song.artworkUrl ?? '').trim();
    return InkWell(
      onTap: isPreparing ? null : onPressed,
      borderRadius: BorderRadius.circular(DimensionTokens.tileRadius),
      child: SizedBox(
        width: 48,
        height: 48,
        child: Stack(
          fit: StackFit.expand,
          children: [
            ClipRRect(
              borderRadius: BorderRadius.circular(DimensionTokens.tileRadius),
              child: artwork.isNotEmpty
                  ? CachedNetworkImage(
                      imageUrl: artwork,
                      fit: BoxFit.cover,
                      errorWidget: (context, error, stackTrace) => ColoredBox(
                        color: scheme.surfaceContainerHighest,
                        child: const Icon(Icons.music_note),
                      ),
                    )
                  : ColoredBox(
                      color: scheme.surfaceContainerHighest,
                      child: const Icon(Icons.music_note),
                    ),
            ),
            DecoratedBox(
              decoration: BoxDecoration(
                color: Colors.black.withValues(alpha: isActive ? 0.45 : 0.35),
                borderRadius: BorderRadius.circular(DimensionTokens.tileRadius),
              ),
              child: Center(
                child: isPreparing
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: Colors.white,
                        ),
                      )
                    : Icon(
                        isPlaying
                            ? Icons.pause_rounded
                            : Icons.play_arrow_rounded,
                        color: Colors.white,
                        size: 28,
                      ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

const int _kSampleLengthSeconds = 30;
const int _kSampleMinSeconds = 5;
const int _kDiscoverClipMaxSeconds = 15;
const int _kDiscoverClipMinSeconds = 5;

/// Stripe Connect onboarding + payout status for artists.
class _PayoutsSheet extends StatefulWidget {
  const _PayoutsSheet();

  @override
  State<_PayoutsSheet> createState() => _PayoutsSheetState();
}

class _PayoutsSheetState extends State<_PayoutsSheet> {
  final PaymentsService _payments = PaymentsService();
  bool _loading = true;
  bool _working = false;
  Map<String, dynamic> _status = const {};

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _loading = true);
    try {
      final res = await _payments.getConnectStatus();
      if (!mounted) return;
      setState(() => _status = res);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  bool get _payoutsEnabled => _status['payoutsEnabled'] == true;
  int get _pendingOwedCents =>
      (_status['pendingOwedCents'] as num?)?.toInt() ?? 0;
  bool get _detailsSubmitted => _status['detailsSubmitted'] == true;
  bool get _hasAccount =>
      (_status['accountId']?.toString().isNotEmpty ?? false) ||
      _detailsSubmitted ||
      _payoutsEnabled;

  Future<void> _openExternal(String? url) async {
    if (url == null || url.isEmpty) return;
    final uri = Uri.tryParse(url);
    if (uri != null && await canLaunchUrl(uri)) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    }
  }

  Future<void> _startOnboarding() async {
    setState(() => _working = true);
    try {
      final res = await _payments.startConnectOnboarding();
      final url = (res['url'] ?? res['onboardingUrl'])?.toString();
      if (url == null || url.isEmpty) {
        throw Exception('Could not start onboarding.');
      }
      await _openExternal(url);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Finish setup in the browser, then reopen Payouts.'),
        ),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text('Onboarding failed: $e')));
    } finally {
      if (mounted) setState(() => _working = false);
    }
  }

  Future<void> _openDashboard() async {
    setState(() => _working = true);
    try {
      final res = await _payments.createConnectLoginLink();
      final url = (res['url'] ?? res['loginUrl'])?.toString();
      await _openExternal(url);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text('Could not open dashboard: $e')));
    } finally {
      if (mounted) setState(() => _working = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final surfaces = context.networxSurfaces;
    final scheme = Theme.of(context).colorScheme;
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
        child: _loading
            ? const SizedBox(
                height: 160,
                child: Center(child: CircularProgressIndicator()),
              )
            : Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Artist payouts',
                    style: Theme.of(context).textTheme.titleMedium,
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Connect a payout account to get paid automatically when '
                    'listeners buy your songs.',
                    style: TextStyle(color: surfaces.textSecondary),
                  ),
                  const SizedBox(height: 16),
                  if (_pendingOwedCents > 0) ...[
                    Text(
                      _payoutsEnabled
                          ? '\$${(_pendingOwedCents / 100).toStringAsFixed(2)} from earlier sales is still settling with Stripe. Refresh in a little while.'
                          : '\$${(_pendingOwedCents / 100).toStringAsFixed(2)} from earlier sales is waiting. It sends automatically once payouts are enabled.',
                      style: TextStyle(color: surfaces.textSecondary),
                    ),
                    const SizedBox(height: 16),
                  ],
                  Row(
                    children: [
                      Icon(
                        _payoutsEnabled
                            ? Icons.check_circle
                            : Icons.pending_outlined,
                        color: _payoutsEnabled ? Colors.green : scheme.primary,
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          _payoutsEnabled
                              ? 'Payouts enabled — you’re ready to sell.'
                              : _hasAccount
                                  ? 'Setup started — finish verification to enable payouts.'
                                  : 'Not set up yet.',
                          style: const TextStyle(fontWeight: FontWeight.w600),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 16),
                  if (_payoutsEnabled)
                    OutlinedButton.icon(
                      onPressed: _working ? null : _openDashboard,
                      icon: const Icon(Icons.open_in_new),
                      label: const Text('Open payout dashboard'),
                    )
                  else
                    FilledButton.icon(
                      onPressed: _working ? null : _startOnboarding,
                      icon: _working
                          ? const SizedBox(
                              width: 18,
                              height: 18,
                              child:
                                  CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Icon(Icons.account_balance_outlined),
                      label: Text(
                        _hasAccount ? 'Continue setup' : 'Set up payouts',
                      ),
                    ),
                  const SizedBox(height: 8),
                  TextButton.icon(
                    onPressed: _working ? null : _load,
                    icon: const Icon(Icons.refresh),
                    label: const Text('Refresh status'),
                  ),
                ],
              ),
      ),
    );
  }
}

/// Bottom sheet for viewing/editing a song's lyrics. Saved text is
/// automatically force-aligned to the audio server-side (closed captions).
class _LyricsSheet extends StatefulWidget {
  const _LyricsSheet({required this.song, required this.songsService});

  final Song song;
  final SongsService songsService;

  @override
  State<_LyricsSheet> createState() => _LyricsSheetState();
}

class _LyricsSheetState extends State<_LyricsSheet> {
  final TextEditingController _controller = TextEditingController();
  bool _loading = true;
  bool _saving = false;
  String _status = 'none';
  bool _autoGenerated = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _fetch();
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  Future<void> _fetch() async {
    try {
      final lyrics = await widget.songsService.getLyrics(widget.song.id);
      if (!mounted) return;
      setState(() {
        _controller.text = lyrics?.plainText ?? '';
        _status = lyrics?.status ?? 'none';
        _autoGenerated = lyrics?.autoGenerated ?? false;
        _loading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() => _loading = false);
    }
  }

  Future<void> _save() async {
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final saved = await widget.songsService.upsertLyrics(
        widget.song.id,
        _controller.text.trim(),
      );
      if (!mounted) return;
      setState(() {
        _status = saved?.status ?? _status;
        // Saving artist text replaces any auto-transcribed version.
        _autoGenerated = saved?.autoGenerated ?? false;
        _saving = false;
      });
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            _controller.text.trim().isEmpty
                ? 'Lyrics removed.'
                : 'Lyrics saved. Captions are syncing to your track…',
          ),
        ),
      );
      Navigator.of(context).pop();
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _saving = false;
        _error = 'Could not save lyrics: $e';
      });
    }
  }

  Widget? _statusChip(ColorScheme scheme) {
    switch (_status) {
      case 'pending':
        return Chip(
          visualDensity: VisualDensity.compact,
          avatar: const SizedBox(
            width: 14,
            height: 14,
            child: CircularProgressIndicator(strokeWidth: 2),
          ),
          label: const Text('Syncing…'),
        );
      case 'ready':
        return Chip(
          visualDensity: VisualDensity.compact,
          avatar: Icon(Icons.check_circle, size: 16, color: scheme.primary),
          label: const Text('Synced'),
        );
      case 'failed':
        return Chip(
          visualDensity: VisualDensity.compact,
          avatar: Icon(Icons.error_outline, size: 16, color: scheme.error),
          label: const Text('Sync failed'),
        );
      default:
        return null;
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final surfaces = context.networxSurfaces;
    final bottomInset = MediaQuery.of(context).viewInsets.bottom;
    final chip = _statusChip(scheme);

    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(16, 8, 16, 16 + bottomInset),
        child: _loading
            ? const SizedBox(
                height: 220,
                child: Center(child: CircularProgressIndicator()),
              )
            : Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          'Lyrics — ${widget.song.title}',
                          style: Theme.of(context).textTheme.titleMedium,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                      if (_autoGenerated)
                        Padding(
                          padding: const EdgeInsets.only(right: 6),
                          child: Chip(
                            visualDensity: VisualDensity.compact,
                            avatar: Icon(
                              Icons.auto_awesome,
                              size: 16,
                              color: scheme.secondary,
                            ),
                            label: const Text('Auto-generated'),
                          ),
                        ),
                      ?chip,
                    ],
                  ),
                  const SizedBox(height: 4),
                  Text(
                    _autoGenerated
                        ? 'These lyrics were auto-transcribed from your audio — '
                            'review and correct them, then save to replace the '
                            'auto-generated version.'
                        : 'Lyrics are auto-synced to your audio as closed captions. '
                            'Saving new text re-syncs them.',
                    style: TextStyle(color: surfaces.textSecondary, fontSize: 12),
                  ),
                  if (_error != null)
                    Padding(
                      padding: const EdgeInsets.only(top: 8),
                      child: Text(
                        _error!,
                        style: TextStyle(color: scheme.error, fontSize: 12),
                      ),
                    ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: _controller,
                    enabled: !_saving,
                    minLines: 6,
                    maxLines: 14,
                    decoration: const InputDecoration(
                      hintText: 'Paste your lyrics, one line per lyric line.',
                      border: OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 12),
                  SizedBox(
                    width: double.infinity,
                    child: FilledButton.icon(
                      onPressed: _saving ? null : _save,
                      icon: _saving
                          ? const SizedBox(
                              width: 18,
                              height: 18,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Icon(Icons.lyrics_outlined),
                      label: const Text('Save lyrics'),
                    ),
                  ),
                ],
              ),
      ),
    );
  }
}

class _CopyrightMatchCard extends StatelessWidget {
  const _CopyrightMatchCard({required this.song});

  final Song song;

  @override
  Widget build(BuildContext context) {
    final match = song.copyrightMatch;
    final album = match?.album?.trim();
    final label = match?.label?.trim();
    final score = match?.score;
    final extras = <String>[
      if (album != null && album.isNotEmpty) 'Album: $album',
      if (label != null && label.isNotEmpty) 'Label: $label',
      if (score != null) 'Confidence: ${score.round()}%',
    ];
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: Colors.orange.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(
          color: Colors.orange.withValues(alpha: 0.4),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Your upload was flagged',
            style: TextStyle(
              color: Theme.of(context).colorScheme.onSurface,
              fontWeight: FontWeight.w700,
              fontSize: 13,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            'The catalog song that supposedly holds the copyright:',
            style: TextStyle(
              color: Theme.of(context)
                  .colorScheme
                  .onSurface
                  .withValues(alpha: 0.8),
              fontSize: 12,
              height: 1.35,
            ),
          ),
          const SizedBox(height: 4),
          Text(
            match?.catalogLabel ?? '"an existing recording"',
            style: TextStyle(
              color: Theme.of(context).colorScheme.onSurface,
              fontWeight: FontWeight.w700,
              fontSize: 14,
              height: 1.3,
            ),
          ),
          if (extras.isNotEmpty) ...[
            const SizedBox(height: 4),
            Text(
              extras.join(' · '),
              style: TextStyle(
                color: Theme.of(context)
                    .colorScheme
                    .onSurface
                    .withValues(alpha: 0.7),
                fontSize: 12,
              ),
            ),
          ],
          const SizedBox(height: 8),
          Text(
            'You can still be approved if you own or control those rights. Contact support with proof, or wait for a reviewer.',
            style: TextStyle(
              color: Theme.of(context).colorScheme.onSurface,
              fontSize: 12,
              height: 1.35,
            ),
          ),
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton(
              onPressed: () {
                final subject = Uri.encodeComponent(
                  'Copyright match: ${song.title}',
                );
                launchUrl(
                  Uri.parse(
                    'mailto:support@networxradio.com?subject=$subject',
                  ),
                );
              },
              child: const Text('Contact support'),
            ),
          ),
        ],
      ),
    );
  }
}

class _RenameSongDialog extends StatefulWidget {
  const _RenameSongDialog({required this.initial});

  final String initial;

  @override
  State<_RenameSongDialog> createState() => _RenameSongDialogState();
}

class _RenameSongDialogState extends State<_RenameSongDialog> {
  late final TextEditingController _controller =
      TextEditingController(text: widget.initial);

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _save() {
    final title = _controller.text.trim();
    if (title.isEmpty) return;
    Navigator.pop(context, title);
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Edit name'),
      content: TextField(
        controller: _controller,
        autofocus: true,
        maxLength: 200,
        textCapitalization: TextCapitalization.sentences,
        decoration: const InputDecoration(labelText: 'Name'),
        onSubmitted: (_) => _save(),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: const Text('Cancel'),
        ),
        FilledButton(onPressed: _save, child: const Text('Save')),
      ],
    );
  }
}


