-- Discover song deck + social feed (Reels and Posts) personalization.
-- The API uses the service role, which bypasses RLS. Enabling RLS with no
-- client policies keeps the anon key from reading or writing these tables.

CREATE TABLE IF NOT EXISTS discover_interaction_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  song_id UUID NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  artist_id UUID REFERENCES users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'impression', 'swipe_right_like', 'swipe_left_skip', 'clip_complete',
    'clip_replay', 'playlist_add', 'artist_profile_open', 'song_favorite',
    'share', 'follow_artist'
  )),
  decision_ms INTEGER,
  listen_ms INTEGER,
  clip_duration_ms INTEGER,
  completion_ratio DOUBLE PRECISION,
  muted BOOLEAN,
  genre_ids TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_discover_events_user_created
  ON discover_interaction_events(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_discover_events_song_type
  ON discover_interaction_events(song_id, event_type, created_at DESC);

CREATE TABLE IF NOT EXISTS user_discover_preferences (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  genre_scores JSONB NOT NULL DEFAULT '{}'::jsonb,
  artist_scores JSONB NOT NULL DEFAULT '{}'::jsonb,
  selected_genres TEXT[] NOT NULL DEFAULT '{}',
  deck_reset_at TIMESTAMPTZ,
  full_reset_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS song_discover_stats (
  song_id UUID PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE,
  impressions INTEGER NOT NULL DEFAULT 0,
  right_likes INTEGER NOT NULL DEFAULT 0,
  left_skips INTEGER NOT NULL DEFAULT 0,
  fast_skips INTEGER NOT NULL DEFAULT 0,
  completions INTEGER NOT NULL DEFAULT 0,
  replays INTEGER NOT NULL DEFAULT 0,
  playlist_adds INTEGER NOT NULL DEFAULT 0,
  profile_opens INTEGER NOT NULL DEFAULT 0,
  recent_likes_7d INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS feed_interaction_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id UUID NOT NULL REFERENCES discover_feed_posts(id) ON DELETE CASCADE,
  author_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  media_type TEXT NOT NULL CHECK (media_type IN ('video', 'image', 'audio')),
  event_type TEXT NOT NULL CHECK (event_type IN (
    'impression', 'view_dwell', 'video_complete', 'video_loop', 'audio_complete',
    'fast_scroll_skip', 'like', 'comment', 'bookmark', 'share', 'profile_open'
  )),
  dwell_ms INTEGER,
  media_duration_ms INTEGER,
  completion_ratio DOUBLE PRECISION,
  loop_count INTEGER,
  muted BOOLEAN,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_feed_events_user_created
  ON feed_interaction_events(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_feed_events_post_type
  ON feed_interaction_events(post_id, event_type, created_at DESC);

CREATE TABLE IF NOT EXISTS user_feed_preferences (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  creator_scores JSONB NOT NULL DEFAULT '{}'::jsonb,
  format_scores JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS post_feed_stats (
  post_id UUID PRIMARY KEY REFERENCES discover_feed_posts(id) ON DELETE CASCADE,
  impressions INTEGER NOT NULL DEFAULT 0,
  total_dwell_ms BIGINT NOT NULL DEFAULT 0,
  completions INTEGER NOT NULL DEFAULT 0,
  loops INTEGER NOT NULL DEFAULT 0,
  fast_skips INTEGER NOT NULL DEFAULT 0,
  shares INTEGER NOT NULL DEFAULT 0,
  bookmarks INTEGER NOT NULL DEFAULT 0,
  profile_opens INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE discover_interaction_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_discover_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE song_discover_stats ENABLE ROW LEVEL SECURITY;
ALTER TABLE feed_interaction_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_feed_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE post_feed_stats ENABLE ROW LEVEL SECURITY;
