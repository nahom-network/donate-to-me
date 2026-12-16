-- Payer phone captured when the bot starts a checkout, normalized to
-- 251XXXXXXXXX. Shown in the admin dashboard so donations can be matched to
-- the mobile money number that paid them.
ALTER TABLE donations ADD COLUMN phone TEXT;

CREATE INDEX IF NOT EXISTS idx_donations_phone ON donations (phone);
