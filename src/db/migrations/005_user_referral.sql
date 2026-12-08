-- Add unique referral_code and referred_by_user_id for user referral tracking

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS referral_code VARCHAR(32) UNIQUE,
  ADD COLUMN IF NOT EXISTS referred_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;

UPDATE users
SET referral_code = 'ZV' || UPPER(sub_id_code)
WHERE referral_code IS NULL;

CREATE INDEX IF NOT EXISTS idx_users_referred_by
  ON users (referred_by_user_id);
