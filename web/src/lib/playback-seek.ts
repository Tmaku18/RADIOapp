/** On-demand preview length. Rendered samples are trimmed to this. */
export const SAMPLE_WINDOW_SECONDS = 30;

/**
 * Duration the scrubber should trust.
 *
 * Browsers report `NaN` before metadata and `Infinity` when the file has no
 * finite length yet (missing Content-Length). Either value was wiping the
 * known length, so the sample bar stayed at 0 and seeking turned off.
 * R2/S3 signed GETs already advertise byte ranges; this keeps the UI moving
 * until the real duration arrives.
 */
export function finiteMediaDuration(
  reported: number,
  fallbackSeconds: number,
  isSample?: boolean,
): number {
  const fallback = isSample
    ? SAMPLE_WINDOW_SECONDS
    : Number.isFinite(fallbackSeconds) && fallbackSeconds > 0
      ? fallbackSeconds
      : 0;
  if (!Number.isFinite(reported) || reported <= 0) return fallback;
  if (isSample) return Math.min(reported, SAMPLE_WINDOW_SECONDS);
  return reported;
}

/**
 * Clamp a seek. A seekable range is applied only when it already covers the
 * known duration — a short buffered range must not pin the playhead at 0,
 * because setting `currentTime` is what triggers the Range request.
 */
export function clampSeekTime(opts: {
  time: number;
  duration: number;
  seekableStart?: number;
  seekableEnd?: number;
}): number {
  if (!Number.isFinite(opts.time)) return 0;
  const cap =
    Number.isFinite(opts.duration) && opts.duration > 0 ? opts.duration : opts.time;
  let t = Math.max(0, Math.min(opts.time, Math.max(0, cap)));
  const start = opts.seekableStart;
  const end = opts.seekableEnd;
  if (
    start == null ||
    end == null ||
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    end <= start
  ) {
    return t;
  }
  const covers =
    !Number.isFinite(opts.duration) || opts.duration <= 0 || end >= opts.duration - 0.75;
  if (covers) {
    t = Math.max(start, Math.min(t, end));
  }
  return t;
}
