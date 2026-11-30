import 'package:flutter_test/flutter_test.dart';
import 'package:radio_app/core/models/pro_networx_models.dart';
import 'package:radio_app/features/pro_networx/post_song_trim.dart';
import 'package:radio_app/features/pro_networx/widgets/post_soundtrack_sheet.dart';

SoundtrackSongOption _song({
  String? discoverClipUrl,
  String? sampleUrl,
  String? audioUrl,
}) {
  return SoundtrackSongOption(
    songId: 'song-1',
    title: 'Night Drive',
    artistId: 'artist-1',
    artistName: 'Ada',
    durationSeconds: 180,
    discoverClipUrl: discoverClipUrl,
    discoverStartSeconds: 20,
    discoverEndSeconds: 35,
    sampleUrl: sampleUrl,
    sampleStartSeconds: 40,
    sampleEndSeconds: 70,
    audioUrl: audioUrl,
  );
}

void main() {
  group('PostSongTrim.clamp', () {
    test('cuts the end so the window stays inside the video', () {
      final window = PostSongTrim.clamp(
        startMs: 12000,
        endMs: 20000,
        durationMs: 15000,
      );
      expect(window.startMs, 12000);
      expect(window.endMs, 15000);
    });

    test('slides the start back when the end has no room', () {
      final window = PostSongTrim.clamp(
        startMs: 14800,
        endMs: 16000,
        durationMs: 15000,
      );
      expect(window.startMs, 14500);
      expect(window.endMs, 15000);
    });

    test('keeps at least half a second', () {
      final window = PostSongTrim.clamp(
        startMs: 1000,
        endMs: 1100,
        durationMs: 8000,
      );
      expect(window.endMs - window.startMs, PostSongTrim.minTrimMs);
    });
  });

  group('PostSongTrim.bake', () {
    test('adds the section offset to the trim start', () {
      final baked = PostSongTrim.bake(
        sectionAudioStartMs: 20000,
        trimStartMs: 1500,
        trimEndMs: 6000,
      );
      expect(baked.audioStartMs, 21500);
      expect(baked.durationMs, 4500);
      expect(baked.videoStartMs, 1500);
    });
  });

  group('PostSongTrim.recordSeconds', () {
    test('clamps the chosen section between 3 and 60 seconds', () {
      expect(
        PostSongTrim.recordSeconds(startSeconds: 0, endSeconds: 1.2),
        3,
      );
      expect(
        PostSongTrim.recordSeconds(startSeconds: 10, endSeconds: 24.6),
        15,
      );
      expect(
        PostSongTrim.recordSeconds(startSeconds: 0, endSeconds: 90),
        60,
      );
    });
  });

  group('SongRecordSource.fromChoice', () {
    test('a discover clip starts at the beginning of the clip file', () {
      final source = SongRecordSource.fromChoice(
        SoundtrackChoice(
          song: _song(discoverClipUrl: 'https://cdn.example/clip.mp3'),
          source: 'discover',
          startSeconds: 20,
          endSeconds: 35,
        ),
      );
      expect(source?.url, 'https://cdn.example/clip.mp3');
      expect(source?.audioStartMs, 0);
      expect(source?.recordSeconds, 15);
    });

    test('a full song starts at the chosen offset', () {
      final source = SongRecordSource.fromChoice(
        SoundtrackChoice(
          song: _song(audioUrl: 'https://cdn.example/full.mp3'),
          source: 'full',
          startSeconds: 12.5,
          endSeconds: 22.5,
        ),
      );
      expect(source?.url, 'https://cdn.example/full.mp3');
      expect(source?.audioStartMs, 12500);
      expect(source?.recordSeconds, 10);
    });

    test('is null when that source has no file', () {
      final source = SongRecordSource.fromChoice(
        SoundtrackChoice(
          song: _song(),
          source: 'sample',
          startSeconds: 0,
          endSeconds: 15,
        ),
      );
      expect(source, isNull);
    });
  });
}
