class DiscoverAudioSongCard {
  final String songId;
  final String artistId;
  final String artistName;
  final String? artistDisplayName;
  final String? artistAvatarUrl;
  final String? artistHeadline;
  final String title;
  final String clipUrl;
  final String? backgroundUrl;
  final double clipDurationSeconds;
  final int likeCount;
  final bool likedByMe;
  final List<String> genres;

  const DiscoverAudioSongCard({
    required this.songId,
    required this.artistId,
    required this.artistName,
    required this.artistDisplayName,
    required this.artistAvatarUrl,
    required this.artistHeadline,
    required this.title,
    required this.clipUrl,
    required this.backgroundUrl,
    required this.clipDurationSeconds,
    required this.likeCount,
    required this.likedByMe,
    this.genres = const [],
  });

  factory DiscoverAudioSongCard.fromJson(Map<String, dynamic> json) {
    double parseDouble(dynamic value, {double fallback = 15}) {
      if (value is num) return value.toDouble();
      return double.tryParse(value?.toString() ?? '') ?? fallback;
    }

    int parseInt(dynamic value, {int fallback = 0}) {
      if (value is int) return value;
      return int.tryParse(value?.toString() ?? '') ?? fallback;
    }

    return DiscoverAudioSongCard(
      songId: (json['songId'] ?? '').toString(),
      artistId: (json['artistId'] ?? '').toString(),
      artistName: (json['artistName'] ?? '').toString(),
      artistDisplayName: json['artistDisplayName']?.toString(),
      artistAvatarUrl: json['artistAvatarUrl']?.toString(),
      artistHeadline: json['artistHeadline']?.toString(),
      title: (json['title'] ?? '').toString(),
      clipUrl: (json['clipUrl'] ?? '').toString(),
      backgroundUrl: json['backgroundUrl']?.toString(),
      clipDurationSeconds: parseDouble(json['clipDurationSeconds']),
      likeCount: parseInt(json['likeCount']),
      likedByMe: json['likedByMe'] == true,
      genres: ((json['genres'] as List?) ?? const [])
          .map((genre) => genre.toString())
          .where((genre) => genre.isNotEmpty)
          .toList(),
    );
  }
}

class DiscoverGenreOption {
  final String id;
  final String label;
  final int songCount;
  final bool isFavorite;

  const DiscoverGenreOption({
    required this.id,
    required this.label,
    required this.songCount,
    required this.isFavorite,
  });

  factory DiscoverGenreOption.fromJson(Map<String, dynamic> json) {
    return DiscoverGenreOption(
      id: (json['id'] ?? '').toString(),
      label: (json['label'] ?? json['id'] ?? '').toString(),
      songCount: json['songCount'] is int
          ? json['songCount'] as int
          : int.tryParse('${json['songCount'] ?? 0}') ?? 0,
      isFavorite: json['isFavorite'] == true,
    );
  }
}

class DiscoverAudioFeedPage {
  final List<DiscoverAudioSongCard> items;
  final String? nextCursor;

  const DiscoverAudioFeedPage({required this.items, required this.nextCursor});

  factory DiscoverAudioFeedPage.fromJson(Map<String, dynamic> json) {
    final raw = (json['items'] as List?) ?? const [];
    return DiscoverAudioFeedPage(
      items: raw
          .whereType<Map>()
          .map(
            (e) => DiscoverAudioSongCard.fromJson(
              e.map((k, v) => MapEntry(k.toString(), v)),
            ),
          )
          .toList(),
      nextCursor: json['nextCursor']?.toString(),
    );
  }
}

class DiscoverAudioLikedItem extends DiscoverAudioSongCard {
  final DateTime? likedAt;

  const DiscoverAudioLikedItem({
    required super.songId,
    required super.artistId,
    required super.artistName,
    required super.artistDisplayName,
    required super.artistAvatarUrl,
    required super.artistHeadline,
    required super.title,
    required super.clipUrl,
    required super.backgroundUrl,
    required super.clipDurationSeconds,
    required super.likeCount,
    required super.likedByMe,
    required this.likedAt,
  });

  factory DiscoverAudioLikedItem.fromJson(Map<String, dynamic> json) {
    final base = DiscoverAudioSongCard.fromJson(json);
    return DiscoverAudioLikedItem(
      songId: base.songId,
      artistId: base.artistId,
      artistName: base.artistName,
      artistDisplayName: base.artistDisplayName,
      artistAvatarUrl: base.artistAvatarUrl,
      artistHeadline: base.artistHeadline,
      title: base.title,
      clipUrl: base.clipUrl,
      backgroundUrl: base.backgroundUrl,
      clipDurationSeconds: base.clipDurationSeconds,
      likeCount: base.likeCount,
      likedByMe: base.likedByMe,
      likedAt: json['likedAt'] != null
          ? DateTime.tryParse(json['likedAt'].toString())
          : null,
    );
  }
}

/// Artist profile derived from songs the viewer has liked.
class DiscoverLikedArtist {
  final String userId;
  final String? displayName;
  final String? username;
  final String? avatarUrl;
  final String? headline;
  final int likedSongCount;
  final DateTime? lastLikedAt;

  const DiscoverLikedArtist({
    required this.userId,
    required this.displayName,
    required this.username,
    required this.avatarUrl,
    required this.headline,
    required this.likedSongCount,
    required this.lastLikedAt,
  });

  factory DiscoverLikedArtist.fromJson(Map<String, dynamic> json) {
    return DiscoverLikedArtist(
      userId: (json['userId'] ?? json['id'] ?? '').toString(),
      displayName: json['displayName']?.toString(),
      username: json['username']?.toString(),
      avatarUrl: json['avatarUrl']?.toString(),
      headline: json['headline']?.toString(),
      likedSongCount: json['likedSongCount'] is int
          ? json['likedSongCount'] as int
          : int.tryParse('${json['likedSongCount'] ?? 0}') ?? 0,
      lastLikedAt: json['lastLikedAt'] != null
          ? DateTime.tryParse(json['lastLikedAt'].toString())
          : null,
    );
  }
}

/// Discover swipe history row for Library (liked or disliked).
class DiscoverAudioHistoryItem extends DiscoverAudioLikedItem {
  final String direction; // right_like | left_skip

  const DiscoverAudioHistoryItem({
    required super.songId,
    required super.artistId,
    required super.artistName,
    required super.artistDisplayName,
    required super.artistAvatarUrl,
    required super.artistHeadline,
    required super.title,
    required super.clipUrl,
    required super.backgroundUrl,
    required super.clipDurationSeconds,
    required super.likeCount,
    required super.likedByMe,
    required super.likedAt,
    required this.direction,
  });

  bool get isLiked => direction == 'right_like';
  bool get isDisliked => direction == 'left_skip';

  factory DiscoverAudioHistoryItem.fromJson(Map<String, dynamic> json) {
    final base = DiscoverAudioLikedItem.fromJson(json);
    return DiscoverAudioHistoryItem(
      songId: base.songId,
      artistId: base.artistId,
      artistName: base.artistName,
      artistDisplayName: base.artistDisplayName,
      artistAvatarUrl: base.artistAvatarUrl,
      artistHeadline: base.artistHeadline,
      title: base.title,
      clipUrl: base.clipUrl,
      backgroundUrl: base.backgroundUrl,
      clipDurationSeconds: base.clipDurationSeconds,
      likeCount: base.likeCount,
      likedByMe: base.likedByMe,
      likedAt: base.likedAt,
      direction: (json['direction'] ?? 'right_like').toString(),
    );
  }
}
