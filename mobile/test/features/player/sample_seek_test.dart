import 'package:flutter_test/flutter_test.dart';
import 'package:radio_app/features/player/sample_seek.dart';

void main() {
  group('sampleWindowFromExtras', () {
    test('reads the start and 30s window', () {
      final window = sampleWindowFromExtras(const {
        'sampleStartMs': 15000,
        'sampleWindowMs': 30000,
      });
      expect(window?.start, const Duration(seconds: 15));
      expect(window?.end, const Duration(seconds: 45));
    });

    test('is null when the track is not a windowed sample', () {
      expect(sampleWindowFromExtras(const {'noSeek': true}), isNull);
      expect(sampleWindowFromExtras(null), isNull);
    });
  });

  group('clampSampleSeek', () {
    const window = SampleWindow(
      start: Duration(seconds: 10),
      end: Duration(seconds: 40),
    );

    test('keeps seeks inside the 30s window', () {
      expect(
        clampSampleSeek(
          target: const Duration(seconds: 5),
          window: window,
          fileDuration: const Duration(minutes: 3),
        ),
        const Duration(seconds: 10),
      );
      expect(
        clampSampleSeek(
          target: const Duration(seconds: 90),
          window: window,
          fileDuration: const Duration(minutes: 3),
        ),
        const Duration(seconds: 40),
      );
      expect(
        clampSampleSeek(
          target: const Duration(seconds: 20),
          window: window,
          fileDuration: const Duration(minutes: 3),
        ),
        const Duration(seconds: 20),
      );
    });

    test('does not seek past the end of a short file', () {
      expect(
        clampSampleSeek(
          target: const Duration(seconds: 25),
          window: const SampleWindow(
            start: Duration.zero,
            end: Duration(seconds: 30),
          ),
          fileDuration: const Duration(seconds: 22),
        ),
        const Duration(seconds: 22),
      );
    });
  });

  group('sampleProgress', () {
    test('fills the bar across the window, not the whole file', () {
      const window = SampleWindow(
        start: Duration(seconds: 10),
        end: Duration(seconds: 40),
      );
      expect(
        sampleProgress(
          position: const Duration(seconds: 25),
          window: window,
          fileDuration: const Duration(minutes: 3),
        ),
        closeTo(50, 0.01),
      );
    });
  });
}
