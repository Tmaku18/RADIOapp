import '../models/discover_audio_models.dart';
import 'api_service.dart';

class DiscoverAudioService {
  final ApiService _api = ApiService();

  Future<DiscoverAudioFeedPage> getFeed({
    int limit = 12,
    String? cursor,
    String? seed,
    String? stationId,
    List<String> genres = const [],
  }) async {
    final q = <String>[
      'limit=$limit',
      if (cursor != null && cursor.isNotEmpty) 'cursor=$cursor',
      if (seed != null && seed.isNotEmpty) 'seed=${Uri.encodeComponent(seed)}',
      if (stationId != null && stationId.isNotEmpty) 'stationId=$stationId',
      if (genres.isNotEmpty) 'genres=${Uri.encodeComponent(genres.join(','))}',
    ].join('&');
    final res = await _api.get('songs/discover/feed?$q');
    if (res is Map<String, dynamic>) {
      return DiscoverAudioFeedPage.fromJson(res);
    }
    return const DiscoverAudioFeedPage(items: [], nextCursor: null);
  }

  Future<void> swipe({
    required String songId,
    required String direction,
    int? decisionMs,
    String? stationId,
    int? listenMs,
    int? clipDurationMs,
    bool? replayed,
    bool? muted,
  }) async {
    await _api.post('songs/discover/swipe', {
      'songId': songId,
      'direction': direction,
      if (decisionMs != null) 'decisionMs': decisionMs,
      if (stationId != null && stationId.isNotEmpty) 'stationId': stationId,
      if (listenMs != null) 'listenMs': listenMs,
      if (clipDurationMs != null) 'clipDurationMs': clipDurationMs,
      if (replayed != null) 'replayed': replayed,
      if (muted != null) 'muted': muted,
    });
  }

  Future<({List<DiscoverGenreOption> genres, List<String> selected})>
      getGenres() async {
    final res = await _api.get('songs/discover/genres');
    if (res is! Map<String, dynamic>) {
      return (genres: const <DiscoverGenreOption>[], selected: const <String>[]);
    }
    final raw = (res['genres'] as List?) ?? const [];
    return (
      genres: raw
          .whereType<Map>()
          .map(
            (e) => DiscoverGenreOption.fromJson(
              e.map((k, v) => MapEntry(k.toString(), v)),
            ),
          )
          .toList(),
      selected: ((res['selectedGenres'] as List?) ?? const [])
          .map((genre) => genre.toString())
          .toList(),
    );
  }

  Future<void> saveSelectedGenres(List<String> genres) async {
    await _api.put('songs/discover/preferences', {'selectedGenres': genres});
  }

  Future<int> resetDeck(String mode) async {
    final res = await _api.post('songs/discover/reset', {'mode': mode});
    if (res is Map && res['availableCount'] is int) {
      return res['availableCount'] as int;
    }
    return 0;
  }

  Future<void> logEvent({
    required String songId,
    required String eventType,
    String? artistId,
    int? listenMs,
    List<String> genreIds = const [],
  }) async {
    await _api.post('songs/discover/events', {
      'songId': songId,
      'eventType': eventType,
      if (artistId != null) 'artistId': artistId,
      if (listenMs != null) 'listenMs': listenMs,
      if (genreIds.isNotEmpty) 'genreIds': genreIds,
    });
  }

  Future<List<DiscoverAudioLikedItem>> getLikedList({
    int limit = 100,
    int offset = 0,
  }) async {
    final safeLimit = limit.clamp(1, 200);
    final safeOffset = offset < 0 ? 0 : offset;
    final res = await _api.get(
      'songs/discover/list?limit=$safeLimit&offset=$safeOffset',
    );
    if (res is! Map<String, dynamic>) return const <DiscoverAudioLikedItem>[];
    final raw = (res['items'] as List?) ?? const [];
    return raw
        .whereType<Map>()
        .map(
          (e) => DiscoverAudioLikedItem.fromJson(
            e.map((k, v) => MapEntry(k.toString(), v)),
          ),
        )
        .toList();
  }

  /// Artist profiles for songs you've liked (Discover Artists tab).
  Future<List<DiscoverLikedArtist>> getLikedArtists({
    int limit = 50,
    int offset = 0,
  }) async {
    final safeLimit = limit.clamp(1, 100);
    final safeOffset = offset < 0 ? 0 : offset;
    final res = await _api.get(
      'songs/discover/liked-artists?limit=$safeLimit&offset=$safeOffset',
    );
    if (res is! Map<String, dynamic>) return const <DiscoverLikedArtist>[];
    final raw = (res['items'] as List?) ?? const [];
    return raw
        .whereType<Map>()
        .map(
          (e) => DiscoverLikedArtist.fromJson(
            e.map((k, v) => MapEntry(k.toString(), v)),
          ),
        )
        .toList();
  }

  /// Liked (`right_like`) or disliked (`left_skip`) Discover history.
  Future<List<DiscoverAudioHistoryItem>> getHistory({
    required String direction,
    int limit = 100,
    int offset = 0,
  }) async {
    final safeLimit = limit.clamp(1, 200);
    final safeOffset = offset < 0 ? 0 : offset;
    final res = await _api.get(
      'songs/discover/history?direction=${Uri.encodeQueryComponent(direction)}'
      '&limit=$safeLimit&offset=$safeOffset',
    );
    if (res is! Map<String, dynamic>) {
      return const <DiscoverAudioHistoryItem>[];
    }
    final raw = (res['items'] as List?) ?? const [];
    return raw
        .whereType<Map>()
        .map(
          (e) => DiscoverAudioHistoryItem.fromJson(
            e.map((k, v) => MapEntry(k.toString(), v)),
          ),
        )
        .toList();
  }

  Future<void> removeLikedSong(String songId) async {
    await _api.delete('songs/discover/list/$songId');
  }

  Future<void> clearLikedList() async {
    await _api.delete('songs/discover/list');
  }

  /// Remove a swipe so the song can appear in Discover again.
  Future<void> removeSwipe(String songId) async {
    await _api.delete('songs/discover/swipes/$songId');
  }
}
