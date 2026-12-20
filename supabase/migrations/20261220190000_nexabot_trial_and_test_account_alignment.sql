-- Align the existing NexaBot test account with its protected local account ID.
-- No WhatsApp credentials or session files are changed by this migration.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM nexabot.accounts
    WHERE id = '36af0ab3-8015-447d-9025-afd2876292e8'
  ) THEN
    RAISE EXCEPTION 'Protected test account ID already exists; refusing to remap.';
  END IF;

  UPDATE nexabot.accounts
  SET id = '36af0ab3-8015-447d-9025-afd2876292e8'
  WHERE id = 'bf9e73d8-cb10-4903-bdde-601d84191231'
    AND phone_e164 = '233597650556';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Expected test account row was not found; refusing to continue.';
  END IF;
END $$;

ALTER TABLE nexabot.accounts
  ADD COLUMN IF NOT EXISTS is_lifetime_free boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS subscription_status text NOT NULL DEFAULT 'trialing',
  ADD COLUMN IF NOT EXISTS subscription_expires_at timestamptz;

ALTER TABLE nexabot.accounts
  ADD CONSTRAINT nexabot_subscription_status_check
  CHECK (subscription_status IN ('trialing', 'active', 'past_due', 'expired', 'free'));

UPDATE nexabot.accounts
SET is_lifetime_free = true,
    subscription_status = 'free',
    trial_started_at = NULL,
    trial_expires_at = NULL
WHERE phone_e164 IN ('233554279349', '233597650556');
