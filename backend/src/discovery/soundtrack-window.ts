/** Longest slice of a platform song a feed post may attach. */
export const MAX_SOUNDTRACK_WINDOW_SECONDS = 60;

/**
 * Clamp a listener-chosen region of a full song to a short, playable window.
 * Discover clips and samples are already rendered files and do not use this.
 */
export function clampFullSongWindow(
  startSeconds: number,
  endSeconds: number,
  durationSeconds: number,
): { start: number; end: number } {
  const duration =
    Number.isFinite(durationSeconds) && durationSeconds > 0
      ? durationSeconds
      : 0;
  let start = Number.isFinite(startSeconds) ? Math.max(0, startSeconds) : 0;
  if (duration > 0) start = Math.min(start, Math.max(0, duration - 1));
  let end = Number.isFinite(endSeconds) ? endSeconds : start + 15;
  if (duration > 0) end = Math.min(end, duration);
  if (!(end > start)) {
    end = Math.min(duration > 0 ? duration : start + 15, start + 15);
  }
  if (end - start > MAX_SOUNDTRACK_WINDOW_SECONDS) {
    end = start + MAX_SOUNDTRACK_WINDOW_SECONDS;
  }
  return { start, end };
}
