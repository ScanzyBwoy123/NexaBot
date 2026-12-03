-- Allow one authenticated dashboard user to own multiple WhatsApp accounts.
-- Keep phone_e164 globally unique so a WhatsApp number cannot be claimed twice.
ALTER TABLE nexabot.accounts
  DROP CONSTRAINT IF EXISTS accounts_auth_user_id_key;

CREATE INDEX IF NOT EXISTS accounts_auth_user_id_created_at_idx
  ON nexabot.accounts (auth_user_id, created_at);
