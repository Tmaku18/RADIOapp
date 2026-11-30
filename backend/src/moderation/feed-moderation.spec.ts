import {
  feedPostIsPublic,
  frameSampleSeconds,
  shouldAutoHide,
} from './feed-moderation';

describe('frameSampleSeconds', () => {
  it('samples every two seconds and stops at fifteen frames', () => {
    expect(frameSampleSeconds(15)).toEqual([0, 2, 4, 6, 8, 10, 12, 14]);
    expect(frameSampleSeconds(90)).toHaveLength(15);
    expect(frameSampleSeconds(90)[14]).toBe(28);
  });

  it('still takes the opening frame of a short or unknown video', () => {
    expect(frameSampleSeconds(0.4)).toEqual([0]);
    expect(frameSampleSeconds(0)).toEqual([0]);
  });
});

describe('shouldAutoHide', () => {
  it('hides only at the distinct-reporter threshold', () => {
    expect(shouldAutoHide(2, 3)).toBe(false);
    expect(shouldAutoHide(3, 3)).toBe(true);
    expect(shouldAutoHide(4, 3)).toBe(true);
  });

  it('ignores a broken threshold', () => {
    expect(shouldAutoHide(5, 0)).toBe(false);
    expect(shouldAutoHide(0, 3)).toBe(false);
  });
});

describe('feedPostIsPublic', () => {
  it('shows visible posts and hides review posts from everyone but the author', () => {
    expect(feedPostIsPublic('visible', 'author', 'viewer')).toBe(true);
    expect(feedPostIsPublic('hidden_review', 'author', 'viewer')).toBe(false);
    expect(feedPostIsPublic('hidden_review', 'author', 'author')).toBe(true);
    expect(feedPostIsPublic('removed', 'author', 'author')).toBe(false);
    expect(feedPostIsPublic(undefined, 'author', null)).toBe(true);
  });
});
