-- Soundtrack credits and user tags on feed posts.
-- Service role writes these. RLS is on with no client policies (same as 129/151).

ALTER TABLE public.discover_feed_posts
  ADD COLUMN IF NOT EXISTS soundtrack_song_id UUID,
  ADD COLUMN IF NOT EXISTS soundtrack_artist_id UUID,
  ADD COLUMN IF NOT EXISTS soundtrack_title TEXT,
  ADD COLUMN IF NOT EXISTS soundtrack_artist_name TEXT,
  ADD COLUMN IF NOT EXISTS soundtrack_audio_url TEXT,
  ADD COLUMN IF NOT EXISTS soundtrack_play_start_seconds DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS soundtrack_play_end_seconds DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS video_muted BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_discover_feed_posts_soundtrack
  ON public.discover_feed_posts (soundtrack_song_id)
  WHERE soundtrack_song_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.discover_feed_post_tags (
  post_id UUID NOT NULL REFERENCES public.discover_feed_posts(id) ON DELETE CASCADE,
  tagged_user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, tagged_user_id)
);

CREATE INDEX IF NOT EXISTS idx_discover_feed_post_tags_user
  ON public.discover_feed_post_tags (tagged_user_id, created_at DESC);

ALTER TABLE public.discover_feed_post_tags ENABLE ROW LEVEL SECURITY;
