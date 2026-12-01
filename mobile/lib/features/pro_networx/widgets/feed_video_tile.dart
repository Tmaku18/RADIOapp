import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';

import '../../../core/models/pro_networx_models.dart';

/// Portfolio tile for a video. A poster when we have one, otherwise a play mark.
Widget feedVideoTile(ProFeedPost post) {
  final poster = (post.thumbnailUrl ?? '').trim();
  return ColoredBox(
    color: Colors.black87,
    child: Stack(
      fit: StackFit.expand,
      children: [
        if (poster.isNotEmpty)
          CachedNetworkImage(
            imageUrl: poster,
            fit: BoxFit.cover,
            errorWidget: (_, _, _) => const SizedBox.shrink(),
          ),
        const Center(
          child: Icon(
            Icons.play_circle_outline,
            color: Colors.white70,
            size: 28,
          ),
        ),
      ],
    ),
  );
}
