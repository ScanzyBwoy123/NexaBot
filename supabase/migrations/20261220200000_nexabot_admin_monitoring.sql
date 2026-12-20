-- Developer monitoring and customer usage visibility for NexaBot.
-- This migration does not touch WhatsApp session files or credentials.
ALTER TABLE nexabot.accounts
  ADD COLUMN IF NOT EXISTS customer_email text;

CREATE TABLE IF NOT EXISTS nexabot.admin_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid REFERENCES nexabot.accounts(id) ON DELETE SET NULL,
  event_type text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS nexabot_admin_events_created_at_idx
  ON nexabot.admin_events (created_at DESC);
CREATE INDEX IF NOT EXISTS nexabot_admin_events_account_id_idx
  ON nexabot.admin_events (account_id);

ALTER TABLE nexabot.admin_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE nexabot.admin_events FROM anon, authenticated;
GRANT SELECT, INSERT ON TABLE nexabot.admin_events TO service_role;
GRANT USAGE, SELECT ON SEQUENCE nexabot.admin_events_id_seq TO service_role;
