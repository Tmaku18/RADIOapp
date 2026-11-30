-- Pull a feed post out of public view when it is reported enough times,
-- without deleting it, so an admin can restore or remove it.
ALTER TABLE public.discover_feed_posts
  ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'visible',
  ADD COLUMN IF NOT EXISTS hidden_at timestamptz;

ALTER TABLE public.discover_feed_posts
  DROP CONSTRAINT IF EXISTS discover_feed_posts_moderation_status_check;

ALTER TABLE public.discover_feed_posts
  ADD CONSTRAINT discover_feed_posts_moderation_status_check
  CHECK (moderation_status IN ('visible', 'hidden_review', 'removed'));

COMMENT ON COLUMN public.discover_feed_posts.moderation_status IS
  'visible = public. hidden_review = pulled after reports, pending admin. removed = admin rejected.';
COMMENT ON COLUMN public.discover_feed_posts.hidden_at IS
  'When the post was pulled from the public feed for review.';

CREATE INDEX IF NOT EXISTS idx_discover_feed_posts_visible_created
  ON public.discover_feed_posts (created_at DESC)
  WHERE moderation_status = 'visible';

CREATE INDEX IF NOT EXISTS idx_discover_feed_posts_moderation_hidden
  ON public.discover_feed_posts (hidden_at DESC)
  WHERE moderation_status <> 'visible';

-- Clients talk to this table through the Data API. They must not be able to
-- un-hide a post by updating moderation_status. The service role bypasses this.
CREATE OR REPLACE FUNCTION public.protect_feed_moderation_status()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_user IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.moderation_status := 'visible';
    NEW.hidden_at := NULL;
    RETURN NEW;
  END IF;
  NEW.moderation_status := OLD.moderation_status;
  NEW.hidden_at := OLD.hidden_at;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_feed_moderation_status ON public.discover_feed_posts;
CREATE TRIGGER trg_protect_feed_moderation_status
  BEFORE INSERT OR UPDATE ON public.discover_feed_posts
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_feed_moderation_status();

DROP POLICY IF EXISTS "Discover feed posts are viewable by authenticated users"
  ON public.discover_feed_posts;
CREATE POLICY "Discover feed posts are viewable by authenticated users"
  ON public.discover_feed_posts FOR SELECT
  TO authenticated
  USING (
    moderation_status = 'visible'
    OR author_user_id IN (
      SELECT id FROM public.users WHERE firebase_uid = (SELECT auth.uid())::text
    )
  );
