import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../core/models/pro_networx_models.dart';
import '../../core/navigation/home_tab_intent.dart';
import '../../core/services/playback_preferences.dart';
import '../../core/services/pro_networx_service.dart';
import '../../core/theme/dimension_tokens.dart';
import '../pro_networx/pro_create_post_screen.dart';
import '../pro_networx/widgets/feed_post_video.dart';
import '../pro_networx/widgets/pro_feed_post_card.dart';
import '../pro_networx/widgets/pro_feed_reel_item.dart';
import '../pro_networx/widgets/reel_media.dart';

/// Light icons on a clear status bar and navigation bar, on iPhone and Android.
/// The reel draws behind both; the in-app tab bar is the bottom chrome.
const SystemUiOverlayStyle feedSystemOverlay = SystemUiOverlayStyle(
  statusBarColor: Colors.transparent,
  statusBarIconBrightness: Brightness.light,
  statusBarBrightness: Brightness.dark,
  systemNavigationBarColor: Colors.transparent,
  systemNavigationBarDividerColor: Colors.transparent,
  systemNavigationBarIconBrightness: Brightness.light,
  systemNavigationBarContrastEnforced: false,
  systemStatusBarContrastEnforced: false,
);

enum _FeedTab { reels, photos }

/// Networks Radio Feed tab. Reels is a full-screen video pager. Photos is the
/// scrolling card list (photos and audio), like an Instagram home feed.
///
/// Listeners and artists can like and comment here. Post opens the upload
/// screen so a photo, video, or audio track can be shared without leaving Feed.
class SocialFeedScreen extends StatefulWidget {
  const SocialFeedScreen({
    super.key,
    this.onOpenNavDrawer,
    this.embeddedInProShell = false,
    this.isActive = true,
    this.reelsChrome,
    this.previewPosts,
  });

  /// Opens the app's left navigation drawer (shown as a hamburger in the bar).
  final VoidCallback? onOpenNavDrawer;

  /// When true, render as a Pro-Networx Discover tab body (no nested AppBar).
  final bool embeddedInProShell;

  /// False when this feed is kept alive under another tab. Clips pause so
  /// they don't keep playing over the radio.
  final bool isActive;

  /// Home shell listens so light status icons apply only while Reels is showing.
  final ValueNotifier<bool>? reelsChrome;

  /// Skips the network when set. Widget tests use this to show a known feed.
  @visibleForTesting
  final List<ProFeedPost>? previewPosts;

  @override
  State<SocialFeedScreen> createState() => _SocialFeedScreenState();
}

class _SocialFeedScreenState extends State<SocialFeedScreen> {
  final ProNetworxService _service = ProNetworxService();
  final PageController _pageController = PageController();
  final PageController _feedPager = PageController();
  final ScrollController _scrollController = ScrollController();
  int _page = 0;
  _FeedTab _tab = _FeedTab.reels;
  final List<ProFeedPost> _posts = [];
  String? _reelCursor;
  String? _photoCursor;
  String _reelSeed = '${DateTime.now().millisecondsSinceEpoch}-r';
  String _photoSeed = '${DateTime.now().millisecondsSinceEpoch}-p';
  bool _reelsFetched = false;
  bool _photosFetched = false;
  int _shownAtMs = DateTime.now().millisecondsSinceEpoch;
  bool _loading = true;
  bool _loadingMore = false;
  String? _error;
  final Set<String> _seenPosts = {};

  /// Extra pages pulled when a ranked page is still short.
  static const int _sparseTarget = 6;
  static const int _sparseMaxPages = 4;

  bool get _videoTab => _tab == _FeedTab.reels;

  String? get _nextCursor => _videoTab ? _reelCursor : _photoCursor;

  List<ProFeedPost> get _reels =>
      _posts.where((post) => post.mediaType == 'video').toList();

  List<ProFeedPost> get _photos =>
      _posts.where((post) => post.mediaType != 'video').toList();

  List<ProFeedPost> get _visible => _tab == _FeedTab.reels ? _reels : _photos;

  @override
  void initState() {
    super.initState();
    _scrollController.addListener(_onScroll);
    SocialFeedRefresh.tick.addListener(_onExternalRefresh);
    _publishChrome();
    if (widget.previewPosts != null) {
      _posts.addAll(widget.previewPosts!);
      _loading = false;
      _reelsFetched = true;
      _photosFetched = true;
    } else {
      _load();
      if (widget.isActive) unawaited(_applyFeedFocus(true));
    }
  }

  @override
  void didUpdateWidget(SocialFeedScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.previewPosts != null) return;
    if (oldWidget.isActive == widget.isActive) return;
    unawaited(_applyFeedFocus(widget.isActive));
  }

  /// Feed sound on while this tab is showing, radio again when it is not.
  /// "Open Feed muted" leaves the station playing until the listener unmutes.
  Future<void> _applyFeedFocus(bool active) async {
    if (!active) {
      ReelSound.muted.value = true;
      return;
    }
    try {
      final mute = await PlaybackPreferences.muteOnFeedOpen();
      if (!mounted || !widget.isActive) return;
      ReelSound.muted.value = mute;
    } catch (_) {}
  }

  @override
  void dispose() {
    if (widget.previewPosts == null) {
      ReelSound.muted.value = true;
    }
    SocialFeedRefresh.tick.removeListener(_onExternalRefresh);
    _scrollController.removeListener(_onScroll);
    _scrollController.dispose();
    _pageController.dispose();
    _feedPager.dispose();
    super.dispose();
  }

  void _publishChrome() {
    widget.reelsChrome?.value = _tab == _FeedTab.reels;
  }

  void _selectTab(_FeedTab tab) {
    final index = tab == _FeedTab.reels ? 0 : 1;
    if (_feedPager.hasClients) {
      final page = _feedPager.page ?? index.toDouble();
      if ((page - index).abs() > 0.01) {
        _feedPager.animateToPage(
          index,
          duration: const Duration(milliseconds: 320),
          curve: Curves.easeOutCubic,
        );
        return;
      }
    }
    _commitTab(tab);
  }

  void _onFeedPageChanged(int index) {
    _commitTab(index == 0 ? _FeedTab.reels : _FeedTab.photos);
  }

  void _commitTab(_FeedTab tab) {
    if (_tab == tab) return;
    if (_tab == _FeedTab.reels) _logReelLeave(_page);
    setState(() => _tab = tab);
    _publishChrome();
    final fetched = tab == _FeedTab.reels ? _reelsFetched : _photosFetched;
    if (!fetched && widget.previewPosts == null) {
      unawaited(_load());
    } else {
      unawaited(_fillIfSparse());
    }
  }

  void _onExternalRefresh() {
    if (mounted) _load(refresh: true);
  }

  void _rememberCursor(bool video, String? cursor) {
    if (video) {
      _reelCursor = cursor;
      _reelsFetched = true;
    } else {
      _photoCursor = cursor;
      _photosFetched = true;
    }
  }

  Future<void> _load({bool refresh = false}) async {
    final video = _videoTab;
    setState(() {
      if (refresh) {
        _posts.removeWhere(
          (post) => video ? post.mediaType == 'video' : post.mediaType != 'video',
        );
        if (video) {
          _reelCursor = null;
          _page = 0;
          _reelSeed = '${DateTime.now().millisecondsSinceEpoch}-r';
        } else {
          _photoCursor = null;
          _photoSeed = '${DateTime.now().millisecondsSinceEpoch}-p';
        }
      }
      _loading = true;
      _error = null;
    });
    try {
      final res = await _service.listFeed(
        scope: 'all',
        seed: video ? _reelSeed : _photoSeed,
        mediaType: video ? 'video' : 'posts',
      );
      if (!mounted) return;
      setState(() {
        _posts.removeWhere(
          (post) => video ? post.mediaType == 'video' : post.mediaType != 'video',
        );
        _posts.addAll(res.items);
        _rememberCursor(video, res.nextCursor);
        if (video) _page = 0;
      });
      if (video && _pageController.hasClients) _pageController.jumpToPage(0);
    } catch (_) {
      if (!mounted) return;
      setState(() => _error = 'Could not load feed.');
    } finally {
      if (mounted) setState(() => _loading = false);
    }
    await _fillIfSparse();
  }

  Future<void> _loadMore({bool filling = false}) async {
    final video = _videoTab;
    final cursor = video ? _reelCursor : _photoCursor;
    if (_loadingMore || cursor == null) return;
    setState(() => _loadingMore = true);
    try {
      final res = await _service.listFeed(
        scope: 'all',
        cursor: cursor,
        seed: video ? _reelSeed : _photoSeed,
        mediaType: video ? 'video' : 'posts',
      );
      if (!mounted) return;
      setState(() {
        _posts.addAll(res.items);
        _rememberCursor(video, res.nextCursor);
      });
    } catch (_) {
      // ignore — keep current list visible
    } finally {
      if (mounted) setState(() => _loadingMore = false);
    }
    if (!filling) await _fillIfSparse();
  }

  /// Keep paging while the open tab has almost nothing and more posts exist.
  Future<void> _fillIfSparse() async {
    var pages = 0;
    while (mounted && pages < _sparseMaxPages && _nextCursor != null) {
      if (_visible.length >= _sparseTarget) return;
      pages++;
      await _loadMore(filling: true);
    }
  }

  void _onScroll() {
    if (!_scrollController.hasClients) return;
    if (_scrollController.position.pixels >=
        _scrollController.position.maxScrollExtent - 600) {
      _loadMore();
    }
  }

  void _logFeed(ProFeedPost post, String eventType, {int? dwellMs, int? loopCount}) {
    if (widget.previewPosts != null) return;
    unawaited(
      _service.logFeedEvents([
        {
          'postId': post.id,
          'authorUserId': post.authorUserId,
          'mediaType': post.mediaType,
          'eventType': eventType,
          if (dwellMs != null) 'dwellMs': dwellMs,
          if (loopCount != null) 'loopCount': loopCount,
        },
      ]),
    );
  }

  void _logImpression(ProFeedPost post) {
    if (!_seenPosts.add(post.id)) return;
    _logFeed(post, 'impression');
  }

  void _logReelLeave(int index) {
    if (index < 0 || index >= _reels.length) return;
    final post = _reels[index];
    final dwell = DateTime.now().millisecondsSinceEpoch - _shownAtMs;
    _logFeed(
      post,
      dwell < 1500 ? 'fast_scroll_skip' : 'view_dwell',
      dwellMs: dwell,
    );
  }

  void _onPageChanged(int index) {
    final previous = _page;
    if (previous != index) _logReelLeave(previous);
    setState(() {
      _page = index;
      _shownAtMs = DateTime.now().millisecondsSinceEpoch;
    });
    if (index >= 0 && index < _reels.length) _logImpression(_reels[index]);
    if (index >= _reels.length - 3) _loadMore();
  }

  void _replacePost(ProFeedPost next) {
    final at = _posts.indexWhere((post) => post.id == next.id);
    if (at >= 0) setState(() => _posts[at] = next);
  }

  void _removePost(String id) {
    setState(() {
      _posts.removeWhere((post) => post.id == id);
      final count = _reels.length;
      if (_page >= count) _page = count == 0 ? 0 : count - 1;
    });
    if (_pageController.hasClients && _reels.isNotEmpty) {
      final page = _page.clamp(0, _reels.length - 1);
      if (_pageController.page?.round() != page) {
        _pageController.jumpToPage(page);
      }
    }
  }

  Future<void> _openProNetworxToPost() async {
    await Navigator.of(
      context,
    ).push(MaterialPageRoute(builder: (_) => const ProCreatePostScreen()));
    if (mounted) await _load(refresh: true);
  }

  @override
  Widget build(BuildContext context) {
    DimensionTokens.watch(context);
    final immersive = !widget.embeddedInProShell;
    final reels = _tab == _FeedTab.reels;
    final top = immersive ? MediaQuery.paddingOf(context).top + 8 : 8.0;

    // Reels sits to the left of Photos. The pager follows the finger, then
    // settles. The pager stays in one place in the tree so the slide is not
    // reset when the status-bar style changes.
    final reelsPage = _reelsLayout(top: top, immersive: immersive);
    return PageView(
      controller: _feedPager,
      onPageChanged: _onFeedPageChanged,
      children: [
        FeedMediaPlayback(
          active: widget.isActive && reels,
          child: immersive
              ? AnnotatedRegion<SystemUiOverlayStyle>(
                  value: feedSystemOverlay,
                  child: reelsPage,
                )
              : reelsPage,
        ),
        FeedMediaPlayback(
          active: widget.isActive && !reels,
          child: _photosLayout(immersive: immersive),
        ),
      ],
    );
  }

  Widget _reelsLayout({required double top, required bool immersive}) {
    return Stack(
      fit: StackFit.expand,
      children: [
        _reelsBody(),
        Positioned(
          top: top,
          left: immersive ? 4 : 8,
          right: 8,
          child: _FeedTopBar(
            tab: _tab,
            overVideo: true,
            onSelect: _selectTab,
            onMenu: immersive ? widget.onOpenNavDrawer : null,
            onRefresh: _loading ? null : () => _load(refresh: true),
            onPost: _openProNetworxToPost,
          ),
        ),
        if (_loadingMore)
          Positioned(
            top: top + 52,
            left: 0,
            right: 0,
            child: const Center(
              child: SizedBox(
                width: 20,
                height: 20,
                child: CircularProgressIndicator(strokeWidth: 2),
              ),
            ),
          ),
      ],
    );
  }

  Widget _photosLayout({required bool immersive}) {
    final top = immersive ? MediaQuery.paddingOf(context).top : 0.0;
    return Column(
      children: [
        ColoredBox(
          color: DimensionTokens.bgBase,
          child: Padding(
            padding: EdgeInsets.only(top: top),
            child: DecoratedBox(
              decoration: BoxDecoration(
                border: Border(
                  bottom: BorderSide(color: DimensionTokens.glassBorder),
                ),
              ),
              child: Padding(
                padding: const EdgeInsets.fromLTRB(4, 4, 8, 4),
                child: _FeedTopBar(
                  tab: _tab,
                  overVideo: false,
                  onSelect: _selectTab,
                  onMenu: immersive ? widget.onOpenNavDrawer : null,
                  onRefresh: _loading ? null : () => _load(refresh: true),
                  onPost: _openProNetworxToPost,
                ),
              ),
            ),
          ),
        ),
        Expanded(child: _photosBody()),
      ],
    );
  }

  Widget _reelsBody() {
    if (_loading && _posts.isEmpty) {
      return const Center(child: CircularProgressIndicator());
    }
    if (_error != null && _posts.isEmpty) return _errorBody();
    final reels = _reels;
    if (reels.isEmpty) {
      if (_loading || _loadingMore) {
        return const Center(child: CircularProgressIndicator());
      }
      return _emptyBody(
        title: 'No videos yet',
        message: 'Videos you share show up here as reels.',
      );
    }
    return PageView.builder(
      controller: _pageController,
      scrollDirection: Axis.vertical,
      allowImplicitScrolling: true,
      itemCount: reels.length,
      onPageChanged: _onPageChanged,
      itemBuilder: (_, i) {
        final post = reels[i];
        return ProFeedReelItem(
          key: ValueKey(post.id),
          post: post,
          active: i == _page && widget.isActive && _tab == _FeedTab.reels,
          onChange: _replacePost,
          onDeleted: () => _removePost(post.id),
          onEvent: (event) => _logFeed(post, event),
        );
      },
    );
  }

  Widget _photosBody() {
    if (_loading && _posts.isEmpty) {
      return const Center(child: CircularProgressIndicator());
    }
    if (_error != null && _posts.isEmpty) return _errorBody();
    final photos = _photos;
    if (photos.isEmpty) {
      if (_loading || _loadingMore) {
        return const Center(child: CircularProgressIndicator());
      }
      return _emptyBody(
        title: 'No photos yet',
        message: 'Photos and audio you share show up here.',
      );
    }
    return RefreshIndicator(
      onRefresh: () => _load(refresh: true),
      child: ListView.builder(
        controller: _scrollController,
        // The header already clears the status bar. The default list padding
        // adds that inset again, which left a black band above the first card.
        padding: EdgeInsets.zero,
        physics: const AlwaysScrollableScrollPhysics(),
        itemCount: photos.length + (_loadingMore ? 1 : 0),
        itemBuilder: (_, i) {
          if (i >= photos.length) {
            return const Padding(
              padding: EdgeInsets.all(20),
              child: Center(child: CircularProgressIndicator()),
            );
          }
          final post = photos[i];
          _logImpression(post);
          return ProFeedPostCard(
            key: ValueKey(post.id),
            post: post,
            onChange: _replacePost,
            onDeleted: () => _removePost(post.id),
            onEvent: (event) => _logFeed(post, event),
          );
        },
      ),
    );
  }

  Widget _errorBody() {
    return Center(
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Text(_error!),
          const SizedBox(height: 8),
          TextButton(
            onPressed: () => _load(refresh: true),
            child: const Text('Retry'),
          ),
        ],
      ),
    );
  }

  Widget _emptyBody({required String title, required String message}) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Text(title, style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: 4),
            Text(
              message,
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodyMedium,
            ),
            const SizedBox(height: 12),
            FilledButton.icon(
              onPressed: _openProNetworxToPost,
              icon: const Icon(Icons.add_a_photo_outlined),
              label: const Text('Post'),
            ),
          ],
        ),
      ),
    );
  }
}

class _FeedTopBar extends StatelessWidget {
  const _FeedTopBar({
    required this.tab,
    required this.overVideo,
    required this.onSelect,
    required this.onRefresh,
    required this.onPost,
    this.onMenu,
  });

  final _FeedTab tab;
  final bool overVideo;
  final ValueChanged<_FeedTab> onSelect;
  final VoidCallback? onMenu;
  final VoidCallback? onRefresh;
  final VoidCallback onPost;

  @override
  Widget build(BuildContext context) {
    final onBar = overVideo ? Colors.white : DimensionTokens.textPrimary;
    final dim = overVideo ? Colors.white60 : DimensionTokens.textSecondary;
    return SizedBox(
      height: 48,
      child: Row(
        children: [
          if (onMenu != null)
            _OverlayIconButton(
              tooltip: 'Menu',
              icon: Icons.menu,
              onPressed: onMenu,
              color: onBar,
              filled: overVideo,
            )
          else
            const SizedBox(width: 8),
          Expanded(
            child: FittedBox(
              fit: BoxFit.scaleDown,
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  _TabLabel(
                    label: 'Reels',
                    selected: tab == _FeedTab.reels,
                    color: onBar,
                    dim: dim,
                    onTap: () => onSelect(_FeedTab.reels),
                  ),
                  const SizedBox(width: 18),
                  _TabLabel(
                    label: 'Photos',
                    selected: tab == _FeedTab.photos,
                    color: onBar,
                    dim: dim,
                    onTap: () => onSelect(_FeedTab.photos),
                  ),
                ],
              ),
            ),
          ),
          _OverlayIconButton(
            tooltip: 'Refresh',
            icon: Icons.refresh,
            onPressed: onRefresh,
            color: onBar,
            filled: overVideo,
          ),
          const SizedBox(width: 4),
          FilledButton.icon(
            onPressed: onPost,
            icon: const Icon(Icons.add_a_photo_outlined, size: 18),
            label: const Text('Post'),
          ),
        ],
      ),
    );
  }
}

class _TabLabel extends StatelessWidget {
  const _TabLabel({
    required this.label,
    required this.selected,
    required this.color,
    required this.dim,
    required this.onTap,
  });

  final String label;
  final bool selected;
  final Color color;
  final Color dim;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      behavior: HitTestBehavior.opaque,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 10, horizontal: 2),
        child: Text(
          label,
          style: TextStyle(
            color: selected ? color : dim,
            fontSize: 17,
            fontWeight: selected ? FontWeight.w800 : FontWeight.w600,
            shadows: selected && color == Colors.white
                ? const [Shadow(blurRadius: 8, color: Colors.black87)]
                : null,
          ),
        ),
      ),
    );
  }
}

/// Small control that stays readable on top of a reel, or plain on the photo bar.
class _OverlayIconButton extends StatelessWidget {
  const _OverlayIconButton({
    required this.tooltip,
    required this.icon,
    required this.onPressed,
    required this.color,
    required this.filled,
  });

  final String tooltip;
  final IconData icon;
  final VoidCallback? onPressed;
  final Color color;
  final bool filled;

  @override
  Widget build(BuildContext context) {
    return IconButton(
      tooltip: tooltip,
      onPressed: onPressed,
      icon: Icon(icon, color: color, size: 22),
      style: IconButton.styleFrom(
        backgroundColor: filled ? Colors.black54 : Colors.transparent,
        disabledBackgroundColor: filled ? Colors.black38 : Colors.transparent,
        foregroundColor: color,
        disabledForegroundColor: color.withValues(alpha: 0.4),
        minimumSize: const Size(40, 40),
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
        visualDensity: VisualDensity.compact,
      ),
    );
  }
}
