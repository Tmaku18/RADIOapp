export const FEED_CHANGED = 'networx-feed-changed';

/** Tell any open feed to load again after a radio selfie is posted. */
export function notifyFeedChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(FEED_CHANGED));
}
