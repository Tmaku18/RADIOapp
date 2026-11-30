/** Seconds at which a video is sampled for SafeSearch. One frame every 2s, 15 max. */
export function frameSampleSeconds(
  durationSeconds: number,
  everySeconds = 2,
  maxFrames = 15,
): number[] {
  const every = everySeconds > 0 ? everySeconds : 2;
  const cap = maxFrames > 0 ? Math.floor(maxFrames) : 15;
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return [0];
  const times: number[] = [];
  for (let t = 0; times.length < cap && t < durationSeconds; t += every) {
    const at = Math.min(t, Math.max(0, durationSeconds - 0.05));
    times.push(Math.round(at * 100) / 100);
  }
  return times.length > 0 ? times : [0];
}

/** True once enough different people have reported the post. */
export function shouldAutoHide(
  distinctReporters: number,
  threshold: number,
): boolean {
  if (!Number.isFinite(threshold) || threshold < 1) return false;
  if (!Number.isFinite(distinctReporters) || distinctReporters < 1) {
    return false;
  }
  return distinctReporters >= threshold;
}

/**
 * Public feeds only show `visible` posts. The author can still open a post
 * that was pulled for review. Removed posts stay hidden from everyone.
 */
export function feedPostIsPublic(
  status: string | null | undefined,
  authorUserId: string,
  viewerUserId?: string | null,
): boolean {
  const value = status || 'visible';
  if (value === 'visible') return true;
  if (
    value === 'hidden_review' &&
    viewerUserId &&
    authorUserId &&
    viewerUserId === authorUserId
  ) {
    return true;
  }
  return false;
}
