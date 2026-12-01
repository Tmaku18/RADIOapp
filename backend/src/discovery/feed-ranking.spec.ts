import {
  feedEventDelta,
  pinFreshOwnPosts,
  rerankFeed,
  scoreFeedCandidate,
  type FeedRankInput,
  type FeedTaste,
} from './feed-ranking';

function post(partial: Partial<FeedRankInput>): FeedRankInput {
  return {
    id: 'post',
    authorId: 'author',
    mediaType: 'video',
    createdAt: new Date().toISOString(),
    likeCount: 1,
    commentCount: 0,
    genreIds: [],
    impressions: 10,
    completions: 1,
    loops: 0,
    fastSkips: 0,
    shares: 0,
    bookmarks: 0,
    dwellMs: 1000,
    collaborative: 0,
    seenRecently: false,
    reported: false,
    ...partial,
  };
}

const taste: FeedTaste = {
  creatorScores: {},
  formatScores: {},
  followedIds: [],
  discoverArtistScores: { 'discover-artist': 4 },
  favoriteGenres: ['jazz'],
  discoverGenreScores: { jazz: 2 },
};

describe('feed ranking', () => {
  it('rewards a finished reel more than a fast skip', () => {
    const finish = feedEventDelta('video_complete', 'video');
    const skip = feedEventDelta('fast_scroll_skip', 'video');
    expect(finish.creator).toBeGreaterThan(0);
    expect(skip.creator).toBeLessThan(finish.creator);
  });

  it('treats a saved photo as a stronger post signal than a bare like', () => {
    const save = feedEventDelta('bookmark', 'image');
    const like = feedEventDelta('like', 'image');
    expect(save.creator).toBeGreaterThan(like.creator);
  });

  it('lifts a creator the listener already enjoys in Discover', () => {
    const known = scoreFeedCandidate(
      post({ id: 'known', authorId: 'discover-artist', genreIds: ['jazz'] }),
      taste,
      'all',
    );
    const stranger = scoreFeedCandidate(
      post({ id: 'stranger', authorId: 'someone', genreIds: ['metal'] }),
      taste,
      'all',
    );
    expect(known).toBeGreaterThan(stranger);
  });

  it('demotes a post the viewer already saw', () => {
    const fresh = scoreFeedCandidate(post({ id: 'fresh' }), taste, 'all');
    const seen = scoreFeedCandidate(
      post({ id: 'seen', seenRecently: true }),
      taste,
      'all',
    );
    expect(seen).toBeLessThan(fresh * 0.2);
  });

  it('spreads authors and still inserts an exploration slot', () => {
    const rows = [0, 1, 2, 3, 4, 5].map((i) => ({
      ...post({ id: `hot-${i}`, authorId: 'hot', impressions: 100 }),
      score: 20 - i,
    }));
    rows.push({
      ...post({ id: 'new', authorId: 'new', impressions: 1 }),
      score: 4,
    });
    const ordered = rerankFeed(rows, 'seed-a');
    const authors = ordered.slice(0, 3).map((row) => row.authorId);
    expect(new Set(authors).size).toBeGreaterThan(1);
  });

  it('puts the viewer’s own post from the last hour first', () => {
    const now = Date.parse('2026-06-01T12:00:00.000Z');
    const ordered = pinFreshOwnPosts(
      [
        { id: 'old-hit', authorUserId: 'other', createdAt: '2026-06-01T11:50:00.000Z' },
        { id: 'mine', authorUserId: 'me', createdAt: '2026-06-01T11:30:00.000Z' },
        { id: 'older-mine', authorUserId: 'me', createdAt: '2026-05-01T11:30:00.000Z' },
      ],
      'me',
      now,
    );
    expect(ordered.map((row) => row.id)).toEqual(['mine', 'old-hit', 'older-mine']);
  });

  it('buries a reported post', () => {
    const clean = scoreFeedCandidate(post({ id: 'ok' }), taste, 'all');
    const reported = scoreFeedCandidate(
      post({ id: 'bad', reported: true }),
      taste,
      'all',
    );
    expect(reported).toBeLessThan(clean * 0.1);
  });
});
