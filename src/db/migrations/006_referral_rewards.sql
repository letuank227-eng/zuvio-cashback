-- Migration: 006_referral_rewards.sql
-- Tracks 5,000 VND referral bonuses: 'pending' (held in referrer.pending_balance on signup)
-- and 'approved' (moved to referrer.available_balance once referee completes an approved order).

CREATE TABLE IF NOT EXISTS referral_rewards (
  id SERIAL PRIMARY KEY,
  referrer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  referee_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  amount NUMERIC(14, 2) NOT NULL DEFAULT 5000.00 CHECK (amount >= 0),
  status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'cancelled')),
  trigger_order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_referral_rewards_referrer
  ON referral_rewards(referrer_id, status);
