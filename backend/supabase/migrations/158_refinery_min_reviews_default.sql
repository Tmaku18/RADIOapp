-- New Refinery submissions target 25 reviews. Existing songs keep the
-- refinery_min_reviews value they were submitted with.
ALTER TABLE songs
  ALTER COLUMN refinery_min_reviews SET DEFAULT 25;

COMMENT ON COLUMN songs.refinery_min_reviews IS
  'Minimum number of reviews before the song leaves the queue. New submissions default to 25; older rows keep the value stored at submit time.';
