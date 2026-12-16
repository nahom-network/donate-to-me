-- Remember the phone numbers each Telegram user has paid with so the bot can
-- suggest them on the next checkout. `hidden_at` excludes a number from
-- suggestions without deleting it from the database.
CREATE TABLE IF NOT EXISTS user_phones (
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  phone TEXT NOT NULL, -- normalized 251XXXXXXXXX
  first_used_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  use_count INTEGER NOT NULL DEFAULT 1,
  hidden_at INTEGER, -- set when the user taps "Don't suggest"
  PRIMARY KEY (user_id, phone)
);

CREATE INDEX IF NOT EXISTS idx_user_phones_user_last
  ON user_phones (user_id, last_used_at DESC);

-- Backfill from donations that already carry the payer phone.
INSERT OR IGNORE INTO user_phones
  (user_id, phone, first_used_at, last_used_at, use_count)
SELECT user_id,
       phone,
       MIN(created_at),
       MAX(created_at),
       COUNT(*)
FROM donations
WHERE phone IS NOT NULL AND phone <> ''
GROUP BY user_id, phone;
