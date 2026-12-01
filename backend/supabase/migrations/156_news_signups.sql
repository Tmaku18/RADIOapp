-- Emails people leave when they want news later.
-- Nothing is sent from this table. Only the backend service role can read or write it.

CREATE TABLE IF NOT EXISTS public.news_signups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  source text NOT NULL DEFAULT 'beta_popup',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT news_signups_email_key UNIQUE (email)
);

COMMENT ON TABLE public.news_signups IS
  'Optional emails collected for later news. No messages are sent from this table.';

ALTER TABLE public.news_signups ENABLE ROW LEVEL SECURITY;
