/// Seek window for a 30s sample playing on the shared player.
class SampleWindow {
  const SampleWindow({required this.start, required this.end});

  final Duration start;
  final Duration end;

  Duration get span => end - start;
}

/// `sampleStartMs` + `sampleWindowMs` on a media item. Missing window means
/// the file itself is the seek range (full song, beat, or a rendered sample
/// whose duration is already ~30s and was not tagged).
SampleWindow? sampleWindowFromExtras(Map<String, dynamic>? extras) {
  if (extras == null) return null;
  final window = extras['sampleWindowMs'];
  if (window is! num || window <= 0) return null;
  final startRaw = extras['sampleStartMs'];
  final startMs = startRaw is num ? startRaw.round() : 0;
  return SampleWindow(
    start: Duration(milliseconds: startMs < 0 ? 0 : startMs),
    end: Duration(milliseconds: startMs + window.round()),
  );
}

/// Clamp [target] into the sample window, and never past the file itself.
Duration clampSampleSeek({
  required Duration target,
  required SampleWindow? window,
  Duration? fileDuration,
}) {
  var t = target < Duration.zero ? Duration.zero : target;
  if (window != null) {
    if (t < window.start) t = window.start;
    if (t > window.end) t = window.end;
  }
  if (fileDuration != null && fileDuration > Duration.zero && t > fileDuration) {
    t = fileDuration;
  }
  return t;
}

/// 0–100 progress. Sample windows are measured from the window start so a
/// 30s slice of a longer file fills the bar instead of sitting at the front.
double sampleProgress({
  required Duration position,
  required SampleWindow? window,
  Duration? fileDuration,
}) {
  if (window != null && window.span.inMilliseconds > 0) {
    final rel = position - window.start;
    final ms = rel.inMilliseconds;
    final span = window.span.inMilliseconds;
    if (ms <= 0) return 0;
    if (ms >= span) return 100;
    return ms / span * 100;
  }
  if (fileDuration == null || fileDuration.inMilliseconds <= 0) return 0;
  final ratio = position.inMilliseconds / fileDuration.inMilliseconds * 100;
  if (ratio < 0) return 0;
  if (ratio > 100) return 100;
  return ratio;
}
