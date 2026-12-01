import 'dart:async';
import 'dart:ui';
import 'package:flutter/material.dart';
import 'package:cached_network_image/cached_network_image.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';
import '../../core/auth/auth_service.dart';
import '../../core/models/pro_networx_models.dart';
import '../../core/navigation/app_routes.dart';
import '../../core/services/pro_networx_service.dart';
import '../../core/services/radio_share.dart';
import '../../core/services/users_service.dart';
import '../artist/share_artist_sheet.dart';
import '../../core/theme/networx_extensions.dart';
import '../../widgets/dimension/dimension_widgets.dart';
import '../profile/profile_stories.dart';
import 'widgets/feed_video_tile.dart';
import 'widgets/pro_network_paywall_sheet.dart';

class ProNetworxProfileScreen extends StatefulWidget {
  final String userId;
  const ProNetworxProfileScreen({
    super.key,
    required this.userId,
    this.embedded = false,
    this.previewAsVisitor = false,
  });

  final bool embedded;
  final bool previewAsVisitor;

  @override
  State<ProNetworxProfileScreen> createState() => _ProNetworxProfileScreenState();
}

class _ProNetworxProfileScreenState extends State<ProNetworxProfileScreen> {
  final ProNetworxService _service = ProNetworxService();
  final UsersService _users = UsersService();
  bool _loading = true;
  Map<String, dynamic>? _profile;
  String? _error;
  String? _myUserId;
  bool _following = false;
  bool _followLoading = false;
  List<ProFeedPost> _posts = const [];
  List<ProFeedPost> _tagged = const [];
  int _portfolioTab = 0;
  List<ProServiceListing> _services = const [];

  bool get _isOwnProfile =>
      _myUserId != null && _myUserId == widget.userId && !widget.previewAsVisitor;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final auth = Provider.of<AuthService>(context, listen: false);
      final me = await auth.getUserProfile();
      final p = await _service.getProfileByUserId(widget.userId);
      if (!mounted) return;
      setState(() {
        _myUserId = me?.id;
        _profile = p;
      });
      // Load portfolio + services in parallel; failures are non-fatal.
      final results = await Future.wait([
        _service.listUserPosts(widget.userId, limit: 24).catchError(
              (_) => (items: <ProFeedPost>[], nextCursor: null),
            ),
        _service.listServicesForUser(widget.userId).catchError(
              (_) => <ProServiceListing>[],
            ),
        _service.listTaggedPosts(widget.userId).catchError(
              (_) => (items: <ProFeedPost>[], nextCursor: null),
            ),
      ]);
      if (!mounted) return;
      setState(() {
        _posts = (results[0] as ({List<ProFeedPost> items, String? nextCursor}))
            .items;
        _services = results[1] as List<ProServiceListing>;
        _tagged = (results[2] as ({List<ProFeedPost> items, String? nextCursor}))
            .items;
      });
      if (!_isOwnProfile) {
        final following = await _users
            .isFollowing(widget.userId)
            .catchError((_) => false);
        if (mounted) setState(() => _following = following);
      }
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _openResume(String url) async {
    final uri = Uri.tryParse(url);
    if (uri == null) return;
    if (await canLaunchUrl(uri)) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    }
  }

  /// Resumes hold personal contact info, so non-subscribers are sent to the
  /// paywall instead of the file. On a successful subscribe we reload so the
  /// resume opens immediately.
  Future<void> _openResumeSubscribe() async {
    final ok = await ProNetworkPaywallSheet.show(
      context,
      title: 'Subscribe to view resume',
      description:
          "Resumes include contact info. Subscribe to Pro-Networx to open this creator's resume.",
    );
    if (ok == true) _load();
  }

  Future<void> _toggleFollow() async {
    if (_isOwnProfile || _followLoading) return;
    final next = !_following;
    setState(() {
      _followLoading = true;
      _following = next;
    });
    try {
      if (next) {
        await _users.follow(widget.userId);
      } else {
        await _users.unfollow(widget.userId);
      }
    } catch (e) {
      if (!mounted) return;
      setState(() => _following = !next);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Failed to update follow: $e')),
      );
    } finally {
      if (mounted) setState(() => _followLoading = false);
    }
  }

  /// DMs are subscription-gated the same way as resumes.
  Future<void> _openMessageSubscribe() async {
    final ok = await ProNetworkPaywallSheet.show(
      context,
      title: 'Subscribe to send messages',
      description:
          'Direct messaging unlocks with a Pro-Networx subscription. Cancel anytime.',
    );
    if (ok == true) _load();
  }

  @override
  Widget build(BuildContext context) {
    final surfaces = context.networxSurfaces;
    final scheme = Theme.of(context).colorScheme;

    final isDark = Theme.of(context).brightness == Brightness.dark;
    Widget glass({required Widget child}) {
      final panel = Container(
        decoration: BoxDecoration(
          color: isDark
              ? Colors.white.withValues(alpha: surfaces.glassBgOpacity)
              : surfaces.elevated,
          border: Border.all(
            color: isDark
                ? Colors.white.withValues(alpha: surfaces.glassBorderOpacity)
                : surfaces.border,
          ),
          boxShadow: surfaces.glassShadow,
          borderRadius: BorderRadius.circular(18),
        ),
        padding: const EdgeInsets.all(14),
        child: child,
      );
      return ClipRRect(
        borderRadius: BorderRadius.circular(18),
        child: isDark
            ? BackdropFilter(
                filter: ImageFilter.blur(
                  sigmaX: surfaces.glassBlur,
                  sigmaY: surfaces.glassBlur,
                ),
                child: panel,
              )
            : panel,
      );
    }

    if (_loading) {
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    }
    if (_error != null || _profile == null) {
      return Scaffold(
        appBar: AppBar(title: const Text('Pro-Networx')),
        body: Center(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Text(_error ?? 'Failed to load profile', style: TextStyle(color: surfaces.textSecondary)),
          ),
        ),
      );
    }

    final p = _profile!;
    final displayName = (p['displayName'] ?? p['display_name'] ?? 'Producer').toString();
    final headline = (p['headline'] ?? '').toString();
    final bio = (p['bio'] ?? '').toString();
    final location = (p['locationRegion'] ?? p['location_region'] ?? '').toString();
    final avatar = (p['avatarUrl'] ?? p['avatar_url'] ?? '').toString();
    final skills = (p['skills'] is List) ? (p['skills'] as List).map((e) => e.toString()).toList() : <String>[];
    final serviceTitle = (p['serviceTitle'] ?? p['service_title'] ?? p['skillsHeadline'] ?? p['skills_headline'] ?? '').toString();
    final heroUrl = (p['heroImageUrl'] ?? p['hero_image_url'] ?? '').toString();
    final mediaUrl = (p['mediaPreviewUrl'] ?? p['media_preview_url'] ?? '').toString();
    final bannerUrl = heroUrl.isNotEmpty ? heroUrl : mediaUrl;
    final resumeUrl = (p['resumeUrl'] ?? p['resume_url'] ?? '').toString();
    final resumeLocked = p['resumeLocked'] == true || p['resume_locked'] == true;
    final messagingLocked =
        p['messagingLocked'] == true || p['messaging_locked'] == true;
    final mentor = p['mentorOptIn'] == true || p['mentor_opt_in'] == true;
    final available = p['availableForWork'] == true || p['available_for_work'] == true;

    final portfolio = (p['portfolio'] is List) ? (p['portfolio'] as List) : const [];

    return Scaffold(
      appBar: widget.embedded
          ? null
          : AppBar(
        title: const Text('Pro-Networx Profile'),
        actions: [IconButton(onPressed: _load, icon: const Icon(Icons.refresh))],
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          ClipRRect(
            borderRadius: BorderRadius.circular(16),
            child: AspectRatio(
              aspectRatio: 16 / 6,
              child: bannerUrl.isNotEmpty
                  ? CachedNetworkImage(
                      imageUrl: bannerUrl,
                      fit: BoxFit.cover,
                      errorWidget: (context, url, error) => Container(
                        decoration:
                            BoxDecoration(gradient: surfaces.signatureGradient),
                        alignment: Alignment.center,
                        child: const Icon(Icons.auto_awesome),
                      ),
                    )
                  : Container(
                      decoration:
                          BoxDecoration(gradient: surfaces.signatureGradient),
                      alignment: Alignment.center,
                      child: const Icon(Icons.auto_awesome),
                    ),
            ),
          ),
          const SizedBox(height: 12),

          glass(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                ProfileStoryRing(
                  userId: widget.userId,
                  mine: _isOwnProfile,
                  hidePrivate: widget.previewAsVisitor,
                  child: CircleAvatar(
                    radius: 26,
                    backgroundColor: surfaces.elevated,
                    backgroundImage: avatar.isNotEmpty ? CachedNetworkImageProvider(avatar) : null,
                    child: avatar.isEmpty ? const Icon(Icons.person_outline) : null,
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              displayName,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: DimensionTypography.cardTitle(fontSize: 20),
                            ),
                          ),
                          if (available)
                            Container(
                              width: 10,
                              height: 10,
                              decoration: BoxDecoration(
                                color: scheme.secondary,
                                shape: BoxShape.circle,
                                boxShadow: [
                                  BoxShadow(
                                    color: scheme.secondary.withValues(alpha: 0.35),
                                    blurRadius: 12,
                                  ),
                                ],
                              ),
                            ),
                        ],
                      ),
                      if (headline.trim().isNotEmpty) ...[
                        const SizedBox(height: 4),
                        Text(headline, style: TextStyle(color: surfaces.textSecondary)),
                      ],
                      if (location.trim().isNotEmpty) ...[
                        const SizedBox(height: 2),
                        Text(location, style: TextStyle(color: surfaces.textMuted, fontSize: 12)),
                      ],
                      if (serviceTitle.trim().isNotEmpty) ...[
                        const SizedBox(height: 10),
                        Text(
                          serviceTitle,
                          style: DimensionTypography.cardTitle(fontSize: 16),
                        ),
                      ],
                      if (bio.trim().isNotEmpty) ...[
                        const SizedBox(height: 10),
                        Text(bio, style: TextStyle(color: surfaces.textSecondary)),
                      ],
                      const SizedBox(height: 10),
                      Wrap(
                        spacing: 8,
                        runSpacing: 8,
                        children: [
                          if (mentor)
                            _Pill(text: 'Mentor', color: scheme.primary, border: scheme.primary.withValues(alpha: 0.35), fill: scheme.primary.withValues(alpha: 0.10)),
                          ...skills.take(10).map((s) => _Pill(text: s, color: surfaces.textSecondary, border: surfaces.border)),
                        ],
                      ),
                      const SizedBox(height: 12),
                      SizedBox(
                        width: double.infinity,
                        child: OutlinedButton.icon(
                          onPressed: () {
                            final userId = (p['userId'] ??
                                    p['user_id'] ??
                                    widget.userId)
                                .toString();
                            unawaited(
                              showShareArtistSheet(
                                context,
                                artistId: userId,
                                artistName: displayName,
                                shareText: RadioShare.proProfileMessage(
                                  userId: userId,
                                  name: displayName,
                                ),
                              ),
                            );
                          },
                          icon: const Icon(Icons.ios_share, size: 18),
                          label: const Text('Share'),
                        ),
                      ),
                      const SizedBox(height: 8),
                      if (!_isOwnProfile && _myUserId != null) ...[
                        SizedBox(
                          width: double.infinity,
                          child: _following
                              ? OutlinedButton.icon(
                                  onPressed:
                                      _followLoading ? null : _toggleFollow,
                                  icon: const Icon(Icons.check, size: 18),
                                  label: const Text('Following'),
                                )
                              : FilledButton.icon(
                                  onPressed:
                                      _followLoading ? null : _toggleFollow,
                                  icon: const Icon(Icons.person_add_alt_1,
                                      size: 18),
                                  label: const Text('Follow'),
                                ),
                        ),
                        const SizedBox(height: 8),
                      ],
                      Row(
                        children: [
                          Expanded(
                            child: FilledButton.icon(
                              onPressed: _myUserId == null
                                  ? null
                                  : () {
                                      if (messagingLocked) {
                                        _openMessageSubscribe();
                                        return;
                                      }
                                      Navigator.pushNamed(
                                        context,
                                        AppRoutes.thread,
                                        arguments: {
                                          'myUserId': _myUserId!,
                                          'otherUserId': (p['userId'] ??
                                                  p['user_id'] ??
                                                  widget.userId)
                                              .toString(),
                                          'otherDisplayName': displayName,
                                        },
                                      );
                                    },
                              icon: Icon(
                                messagingLocked
                                    ? Icons.lock_outline
                                    : Icons.mail_outline,
                              ),
                              label: const Text('Message'),
                            ),
                          ),
                          if (resumeUrl.isNotEmpty || resumeLocked) ...[
                            const SizedBox(width: 8),
                            OutlinedButton.icon(
                              onPressed: resumeUrl.isNotEmpty
                                  ? () => _openResume(resumeUrl)
                                  : _openResumeSubscribe,
                              icon: Icon(
                                resumeUrl.isNotEmpty
                                    ? Icons.description_outlined
                                    : Icons.lock_outline,
                              ),
                              label: const Text('Resume'),
                            ),
                          ],
                        ],
                      ),
                      const SizedBox(height: 8),
                      if (!widget.embedded)
                        SizedBox(
                        width: double.infinity,
                        child: OutlinedButton.icon(
                          onPressed: () => AppRoutes.openArtistProfile(
                            context,
                            artistId: widget.userId,
                          ),
                          icon: const Icon(Icons.library_music_outlined, size: 18),
                          label: const Text('Discography'),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),

          if (portfolio.isNotEmpty) ...[
            const SizedBox(height: 14),
            Text('Featured work', style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: 8),
            ...portfolio.map((item) {
              final map = item is Map ? item : const {};
              final title = (map['title'] ?? map['type'] ?? 'Sample').toString();
              final url = (map['fileUrl'] ?? '').toString();
              return ListTile(
                contentPadding: EdgeInsets.zero,
                title: Text(title),
                subtitle: Text((map['type'] ?? '').toString()),
                onTap: url.isEmpty
                    ? null
                    : () => launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication),
              );
            }),
          ],
          const SizedBox(height: 14),
          Text('Services', style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 10),
          if (_services.isEmpty)
            Text('No services listed yet.',
                style: TextStyle(color: surfaces.textSecondary))
          else
            glass(
              child: Column(
                children: _services.map((s) {
                  final price = s.priceCents == null
                      ? '\$—'
                      : '\$${(s.priceCents! / 100).toStringAsFixed(2)}';
                  return InkWell(
                    onTap: () => Navigator.pushNamed(
                      context,
                      AppRoutes.proNetworxServiceDetail,
                      arguments: s.id,
                    ),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 10),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(s.title,
                                    style: const TextStyle(
                                        fontWeight: FontWeight.w700)),
                                if ((s.description ?? '').trim().isNotEmpty) ...[
                                  const SizedBox(height: 4),
                                  Text(s.description!,
                                      maxLines: 2,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(
                                          color: surfaces.textSecondary)),
                                ],
                              ],
                            ),
                          ),
                          const SizedBox(width: 12),
                          Text(price,
                              style: TextStyle(
                                  color: scheme.primary,
                                  fontWeight: FontWeight.w800)),
                        ],
                      ),
                    ),
                  );
                }).toList(),
              ),
            ),

          const SizedBox(height: 18),
          SegmentedButton<int>(
            segments: const [
              ButtonSegment(value: 0, label: Text('Posts'), icon: Icon(Icons.grid_on)),
              ButtonSegment(value: 1, label: Text('Tagged'), icon: Icon(Icons.person_pin_outlined)),
            ],
            selected: {_portfolioTab},
            onSelectionChanged: (value) =>
                setState(() => _portfolioTab = value.first),
          ),
          const SizedBox(height: 10),
          if ((_portfolioTab == 0 ? _posts : _tagged).isEmpty)
            Text(
              _portfolioTab == 0
                  ? 'No posts yet.'
                  : 'No posts tag this profile yet.',
              style: TextStyle(color: surfaces.textSecondary),
            )
          else
            GridView.builder(
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                crossAxisCount: 3,
                mainAxisSpacing: 4,
                crossAxisSpacing: 4,
                childAspectRatio: 1,
              ),
              itemCount: (_portfolioTab == 0 ? _posts : _tagged).length,
              itemBuilder: (context, i) {
                final post = (_portfolioTab == 0 ? _posts : _tagged)[i];
                final url = post.imageUrl;
                final isVideo = post.mediaType == 'video' ||
                    url.toLowerCase().contains('.mov') ||
                    url.toLowerCase().contains('.mp4') ||
                    url.toLowerCase().contains('.webm');
                return InkWell(
                  onTap: () => Navigator.pushNamed(
                    context,
                    AppRoutes.proNetworxExploreDetail,
                    arguments: {
                      'postId': post.id,
                      'authorUserId': post.authorUserId,
                    },
                  ),
                  child: Container(
                    color: surfaces.elevated,
                    child: url.isEmpty
                        ? const Icon(Icons.image_outlined)
                        : isVideo
                            ? feedVideoTile(post)
                            : CachedNetworkImage(
                                imageUrl: url,
                                fit: BoxFit.cover,
                                errorWidget: (context, _, _) =>
                                    const Icon(Icons.broken_image_outlined),
                              ),
                  ),
                );
              },
            ),
        ],
      ),
    );
  }
}

class _Pill extends StatelessWidget {
  final String text;
  final Color color;
  final Color border;
  final Color? fill;
  const _Pill({required this.text, required this.color, required this.border, this.fill});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: border),
        color: fill,
      ),
      child: Text(
        text,
        style: Theme.of(context).textTheme.labelSmall?.copyWith(
              color: color,
              fontWeight: FontWeight.w600,
            ),
      ),
    );
  }
}

