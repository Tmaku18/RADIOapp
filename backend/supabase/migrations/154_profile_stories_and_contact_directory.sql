-- 24-hour profile stories. Separate from song_stories so radio clips stay
-- attached to a song. The API uses the service role; RLS blocks the Data API.

CREATE TABLE IF NOT EXISTS public.profile_stories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  media_url text NOT NULL,
  media_mime text,
  caption text,
  visibility text NOT NULL DEFAULT 'public',
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  CONSTRAINT profile_stories_visibility_check CHECK (visibility IN ('public', 'private', 'hidden')),
  CONSTRAINT profile_stories_caption_len CHECK (caption IS NULL OR char_length(caption) <= 280)
);

CREATE INDEX IF NOT EXISTS idx_profile_stories_user_live
  ON public.profile_stories (user_id, expires_at DESC);

ALTER TABLE public.profile_stories ENABLE ROW LEVEL SECURITY;

-- Opt-in phone matching. Stores a peppered hash of the account's own verified
-- number, never the numbers a user uploaded from their address book.
CREATE TABLE IF NOT EXISTS public.user_contact_directory (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  phone_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_contact_directory_phone_hash
  ON public.user_contact_directory (phone_hash);

ALTER TABLE public.user_contact_directory ENABLE ROW LEVEL SECURITY;
