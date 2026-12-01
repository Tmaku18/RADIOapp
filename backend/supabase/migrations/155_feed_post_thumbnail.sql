-- Still frame for video posts so portfolio grids can show a picture
-- without loading the video file.
ALTER TABLE public.discover_feed_posts
  ADD COLUMN IF NOT EXISTS thumbnail_url text;

COMMENT ON COLUMN public.discover_feed_posts.thumbnail_url IS
  'JPEG poster for a video post. Null on older clips and on photo or audio posts.';
