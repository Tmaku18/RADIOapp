import {
  discoverEventDelta,
  foldTaste,
  rerankDiscover,
  scoreDiscoverCandidate,
  type DiscoverRankInput,
  type DiscoverTaste,
} from './discover-ranking';
import { DiscoverRankingService } from './discover-ranking.service';

function row(partial: Partial<DiscoverRankInput>): DiscoverRankInput {
  return {
    id: 'song',
    artistId: 'artist',
    genreIds: ['pop'],
    createdAt: new Date().toISOString(),
    likeCount: 0,
    playCount: 0,
    rightLikes: 0,
    leftSkips: 0,
    fastSkips: 0,
    completions: 0,
    impressions: 0,
    recentLikes7d: 0,
    collaborative: 0,
    ...partial,
  };
}

const emptyTaste: DiscoverTaste = {
  genreScores: {},
  artistScores: {},
  favoriteGenres: [],
  followedArtistIds: [],
};

describe('discover ranking', () => {
  it('penalizes a fast skip more than a normal skip', () => {
    expect(discoverEventDelta({ eventType: 'swipe_left_skip', decisionMs: 400 })).toBe(
      -2.2,
    );
    expect(discoverEventDelta({ eventType: 'swipe_left_skip', decisionMs: 5000 })).toBe(
      -1,
    );
  });

  it('ranks a favorite genre above an unfamiliar one for a cold start', () => {
    const taste: DiscoverTaste = {
      ...emptyTaste,
      favoriteGenres: ['jazz'],
    };
    const jazz = scoreDiscoverCandidate(row({ id: 'j', genreIds: ['jazz'] }), taste);
    const metal = scoreDiscoverCandidate(row({ id: 'm', genreIds: ['metal'] }), taste);
    expect(jazz).toBeGreaterThan(metal);
  });

  it('decays older taste before adding a new signal', () => {
    const old = new Date(Date.now() - 21 * 24 * 60 * 60 * 1000).toISOString();
    const next = foldTaste({ pop: 4 }, ['rock'], 2, Date.now(), old);
    expect(next.pop).toBeCloseTo(2, 5);
    expect(next.rock).toBe(2);
  });

  it('does not let one artist take the whole deck', () => {
    const taste = emptyTaste;
    const rows = [0, 1, 2, 3].map((i) => ({
      ...row({ id: `a-${i}`, artistId: 'same' }),
      score: 10 - i,
    }));
    rows.push({ ...row({ id: 'other', artistId: 'other' }), score: 6 });
    const ordered = rerankDiscover(rows, 'seed');
    expect(ordered[0].artistId).toBe('same');
    expect(ordered[1].artistId).not.toBe('same');
  });

  it('keeps a left skip hidden until a full reset and replays a like after a soft reset', () => {
    const swipes = [
      { song_id: 'skip', direction: 'left_skip', updated_at: '2026-01-02T00:00:00.000Z' },
      { song_id: 'like', direction: 'right_like', updated_at: '2026-01-02T00:00:00.000Z' },
    ];
    const rows = [{ id: 'skip' }, { id: 'like' }, { id: 'new' }];
    const service = new DiscoverRankingService();
    const soft = service.excludeSwiped(rows, swipes, {
      deckResetAt: '2026-02-01T00:00:00.000Z',
      fullResetAt: null,
    });
    expect(soft.map((row) => row.id).sort()).toEqual(['like', 'new']);
    const full = service.excludeSwiped(rows, swipes, {
      deckResetAt: '2026-03-01T00:00:00.000Z',
      fullResetAt: '2026-03-01T00:00:00.000Z',
    });
    expect(full.map((row) => row.id).sort()).toEqual(['like', 'new', 'skip']);
  });
});
