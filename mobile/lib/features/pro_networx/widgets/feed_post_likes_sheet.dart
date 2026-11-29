import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';

import '../../../core/models/pro_networx_models.dart';
import '../../../core/navigation/app_routes.dart';
import '../../../core/services/pro_networx_service.dart';

/// People who liked [post], newest first. Tapping a name opens their profile.
Future<void> showFeedPostLikes(BuildContext context, ProFeedPost post) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (sheetContext) {
      return SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 16),
          child: FutureBuilder<({int totalLikes, List<ProFeedPostLike> likes})>(
            future: ProNetworxService().listPostLikes(post.id),
            builder: (context, snap) {
              if (snap.connectionState == ConnectionState.waiting) {
                return const SizedBox(
                  height: 220,
                  child: Center(child: CircularProgressIndicator()),
                );
              }
              if (snap.hasError) {
                return const SizedBox(
                  height: 220,
                  child: Center(child: Text('Could not load likes.')),
                );
              }
              final data = snap.data ??
                  (totalLikes: 0, likes: const <ProFeedPostLike>[]);
              final likes = data.likes;
              return SizedBox(
                height: MediaQuery.sizeOf(context).height * 0.6,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Likes (${data.totalLikes})',
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                    const SizedBox(height: 12),
                    if (likes.isEmpty)
                      const Expanded(
                        child: Center(child: Text('No likes yet.')),
                      )
                    else
                      Expanded(
                        child: ListView.separated(
                          itemCount: likes.length,
                          separatorBuilder: (_, _) => const Divider(height: 1),
                          itemBuilder: (context, index) {
                            final like = likes[index];
                            final name = (like.displayName ?? '').trim();
                            final avatar = (like.avatarUrl ?? '').trim();
                            return ListTile(
                              contentPadding: EdgeInsets.zero,
                              leading: CircleAvatar(
                                backgroundImage: avatar.isNotEmpty
                                    ? CachedNetworkImageProvider(avatar)
                                    : null,
                                child: avatar.isEmpty
                                    ? const Icon(Icons.person_outline)
                                    : null,
                              ),
                              title: Text(
                                name.isNotEmpty ? name : 'Someone',
                              ),
                              subtitle: Text(_likedAgo(like.likedAt)),
                              onTap: like.userId.trim().isEmpty
                                  ? null
                                  : () {
                                      Navigator.pop(sheetContext);
                                      Navigator.pushNamed(
                                        context,
                                        AppRoutes.proProfile,
                                        arguments: like.userId,
                                      );
                                    },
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

String _likedAgo(String? raw) {
  final likedAt = DateTime.tryParse(raw ?? '');
  if (likedAt == null) return 'Recently';
  final diff = DateTime.now().difference(likedAt);
  if (diff.inMinutes < 1) return 'Just now';
  if (diff.inHours < 1) return '${diff.inMinutes}m ago';
  if (diff.inDays < 1) return '${diff.inHours}h ago';
  if (diff.inDays < 7) return '${diff.inDays}d ago';
  return '${likedAt.month}/${likedAt.day}/${likedAt.year}';
}
