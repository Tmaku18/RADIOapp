import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/auth/auth_service.dart';
import '../../core/navigation/app_routes.dart';
import '../artist/artist_profile_screen.dart';
import '../pro_networx/pro_profile_screen.dart';
import 'profile_stories.dart';

/// One public page for the radio artist profile and the Pro-Networx profile.
/// Music, posts, services, and portfolio stay in the screens that already
/// have them. Stories sit above both.
class UnifiedProfileScreen extends StatefulWidget {
  const UnifiedProfileScreen({
    super.key,
    required this.userId,
    this.focusSongId,
    this.initialTab = 0,
  });

  final String userId;
  final String? focusSongId;
  final int initialTab;

  @override
  State<UnifiedProfileScreen> createState() => _UnifiedProfileScreenState();
}

class _UnifiedProfileScreenState extends State<UnifiedProfileScreen> {
  bool _mine = false;
  bool _viewAsVisitor = false;

  @override
  void initState() {
    super.initState();
    _checkMe();
  }

  Future<void> _checkMe() async {
    final me = await Provider.of<AuthService>(context, listen: false).getUserProfile();
    if (!mounted) return;
    setState(() => _mine = me?.id == widget.userId);
  }

  @override
  Widget build(BuildContext context) {
    final showOwner = _mine && !_viewAsVisitor;
    return DefaultTabController(
      length: 2,
      initialIndex: widget.initialTab.clamp(0, 1),
      child: Scaffold(
        appBar: AppBar(
          title: const Text('Profile'),
          bottom: const TabBar(
            tabs: [
              Tab(text: 'Music'),
              Tab(text: 'Posts & work'),
            ],
          ),
        ),
        body: Column(
          children: [
            if (_mine)
              Material(
                color: Theme.of(context).colorScheme.surfaceContainerHigh,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(
                          _viewAsVisitor
                              ? 'This is what other people see.'
                              : 'This is your profile.',
                        ),
                      ),
                      TextButton(
                        onPressed: () => setState(() => _viewAsVisitor = !_viewAsVisitor),
                        child: Text(_viewAsVisitor ? 'My view' : 'View as others'),
                      ),
                      if (showOwner)
                        TextButton(
                          onPressed: () => Navigator.pushNamed(context, AppRoutes.profile),
                          child: const Text('Edit'),
                        ),
                    ],
                  ),
                ),
              ),
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
              child: ProfileStoryRing(
                userId: widget.userId,
                mine: showOwner,
                hidePrivate: _viewAsVisitor,
              ),
            ),
            Expanded(
              child: TabBarView(
                children: [
                  ArtistProfileScreen(
                    artistId: widget.userId,
                    focusSongId: widget.focusSongId,
                    embedded: true,
                    previewAsVisitor: _viewAsVisitor,
                  ),
                  ProNetworxProfileScreen(
                    userId: widget.userId,
                    embedded: true,
                    previewAsVisitor: _viewAsVisitor,
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
