import 'package:flutter/material.dart';

import '../../core/models/pro_networx_models.dart';
import '../../core/services/pro_networx_service.dart';
import '../pro_networx/widgets/feed_post_likes_sheet.dart';
import '../pro_networx/widgets/pro_feed_post_card.dart';

/// One feed post. A like notification opens this and the list of people
/// who liked it.
class FeedPostScreen extends StatefulWidget {
  const FeedPostScreen({
    super.key,
    required this.postId,
    this.showLikes = false,
  });

  final String postId;
  final bool showLikes;

  @override
  State<FeedPostScreen> createState() => _FeedPostScreenState();
}

class _FeedPostScreenState extends State<FeedPostScreen> {
  final ProNetworxService _service = ProNetworxService();
  ProFeedPost? _post;
  bool _loading = true;
  bool _missing = false;
  bool _openedLikes = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _missing = false;
    });
    try {
      final post = await _service.getFeedPost(widget.postId);
      if (!mounted) return;
      setState(() {
        _post = post;
        _missing = post == null;
      });
      if (post != null && widget.showLikes && !_openedLikes) {
        _openedLikes = true;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) showFeedPostLikes(context, post);
        });
      }
    } catch (_) {
      if (!mounted) return;
      setState(() => _missing = true);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final post = _post;
    return Scaffold(
      appBar: AppBar(title: const Text('Post')),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : post == null || _missing
          ? const Center(child: Text('Post not found.'))
          : ListView(
              children: [
                ProFeedPostCard(
                  post: post,
                  onChange: (next) => setState(() => _post = next),
                  onDeleted: () {
                    if (mounted) Navigator.of(context).maybePop();
                  },
                ),
              ],
            ),
    );
  }
}
