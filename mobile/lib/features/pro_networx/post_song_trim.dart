import 'widgets/post_soundtrack_sheet.dart';

/// Pure timing for recording to a song section and trimming the take.
class PostSongTrim {
  const PostSongTrim._();

  static const int minTrimMs = 500;
  static const int minRecordSeconds = 3;
  static const int maxRecordSeconds = 60;

  /// Keep a trim inside the video and at least [minMs] long.
  static ({int startMs, int endMs}) clamp({
    required int startMs,
    required int endMs,
    required int durationMs,
    int minMs = minTrimMs,
  }) {
    final duration = durationMs < minMs ? minMs : durationMs;
    final minGap = minMs > duration ? duration : minMs;
    var start = startMs;
    var end = endMs;
    if (start < 0) start = 0;
    if (end > duration) end = duration;
    if (end < start) end = start;
    if (end - start < minGap) {
      end = start + minGap;
      if (end > duration) {
        end = duration;
        start = end - minGap;
      }
    }
    if (start < 0) start = 0;
    return (startMs: start, endMs: end);
  }

  /// Map a trimmed take onto the song file the native mux expects.
  static ({int audioStartMs, int durationMs, int videoStartMs}) bake({
    required int sectionAudioStartMs,
    required int trimStartMs,
    required int trimEndMs,
  }) {
    final start = trimStartMs < 0 ? 0 : trimStartMs;
    final end = trimEndMs < start ? start : trimEndMs;
    final section = sectionAudioStartMs < 0 ? 0 : sectionAudioStartMs;
    return (
      audioStartMs: section + start,
      durationMs: end - start,
      videoStartMs: start,
    );
  }

  /// How long to record, in whole seconds, for the chosen window.
  static int recordSeconds({
    required double startSeconds,
    required double endSeconds,
    int minSeconds = minRecordSeconds,
    int maxSeconds = maxRecordSeconds,
  }) {
    final raw = (endSeconds - startSeconds).round();
    if (raw < minSeconds) return minSeconds;
    if (raw > maxSeconds) return maxSeconds;
    return raw;
  }

  static String clock(int ms) {
    final total = ms <= 0 ? 0 : ms ~/ 1000;
    final minutes = total ~/ 60;
    final seconds = (total % 60).toString().padLeft(2, '0');
    return '$minutes:$seconds';
  }
}

/// Where the camera should start the song, and which file to bake later.
class SongRecordSource {
  const SongRecordSource({
    required this.url,
    required this.audioStartMs,
    required this.recordSeconds,
  });

  final String url;
  final int audioStartMs;
  final int recordSeconds;

  /// Discover and sample files already start at the window. A full song
  /// starts at the chosen offset inside the track.
  static SongRecordSource? fromChoice(SoundtrackChoice choice) {
    final seconds = PostSongTrim.recordSeconds(
      startSeconds: choice.startSeconds,
      endSeconds: choice.endSeconds,
    );
    switch (choice.source) {
      case 'discover':
        final url = choice.song.discoverClipUrl?.trim() ?? '';
        if (url.isEmpty) return null;
        final relative = (choice.startSeconds - choice.song.discoverStartSeconds)
            .clamp(0.0, 60.0);
        return SongRecordSource(
          url: url,
          audioStartMs: (relative * 1000).round(),
          recordSeconds: seconds,
        );
      case 'sample':
        final url = choice.song.sampleUrl?.trim() ?? '';
        if (url.isEmpty) return null;
        final relative = (choice.startSeconds - choice.song.sampleStartSeconds)
            .clamp(0.0, 60.0);
        return SongRecordSource(
          url: url,
          audioStartMs: (relative * 1000).round(),
          recordSeconds: seconds,
        );
      default:
        final url = choice.song.audioUrl?.trim() ?? '';
        if (url.isEmpty) return null;
        return SongRecordSource(
          url: url,
          audioStartMs: (choice.startSeconds * 1000).round(),
          recordSeconds: seconds,
        );
    }
  }
}
