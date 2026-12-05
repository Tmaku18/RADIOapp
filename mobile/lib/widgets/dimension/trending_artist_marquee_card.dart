import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';

import '../../core/analytics/analytics_metrics.dart';
import '../../core/services/songs_service.dart';
import '../../core/theme/dimension_tokens.dart';
import 'dimension_typography.dart';
import 'glass_card.dart';

/// Web marquee artist pill — glass card with avatar, listens, and likes.
class TrendingArtistMarqueeCard extends StatelessWidget {
  const TrendingArtistMarqueeCard({
    super.key,
    required this.artist,
    required this.onTap,
  });

  final TrendingArtist artist;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final listens = resolveListens({
      'listens': artist.listens,
      'earsReached': artist.earsReached,
      'playCount': artist.playCount,
    });
    final avatar = artist.avatarUrl?.trim();

    return SizedBox(
      width: 224,
      child: GlassCard(
        padding: const EdgeInsets.all(16),
        onTap: onTap,
        child: Row(
          children: [
            Container(
              width: 48,
              height: 48,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                border: Border.all(
                  color: DimensionTokens.textPrimary.withValues(alpha: 0.1),
                ),
                gradient: LinearGradient(
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                  colors: [
                    DimensionTokens.cyan300.withValues(alpha: 0.2),
                    DimensionTokens.pink400.withValues(alpha: 0.2),
                  ],
                ),
              ),
              clipBehavior: Clip.antiAlias,
              child: avatar != null && avatar.isNotEmpty
                  ? CachedNetworkImage(
                      imageUrl: avatar,
                      fit: BoxFit.cover,
                    )
                  : Center(
                      child: Text(
                        artist.displayName.isNotEmpty
                            ? artist.displayName[0].toUpperCase()
                            : '?',
                        style: DimensionTypography.cardTitle(fontSize: 18),
                      ),
                    ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Text(
                    artist.displayName,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: DimensionTypography.cardTitle(fontSize: 14),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    '🎧 ${formatMetricCount(listens)} · ♥ ${formatMetricCount(artist.likeCount)}',
                    style: DimensionTypography.monoCaps(fontSize: 10),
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
