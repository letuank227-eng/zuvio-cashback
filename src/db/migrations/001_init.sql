-- Initial schema for Shopee SubID Cashback Backend

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE,
  sub_id_code VARCHAR(64) NOT NULL UNIQUE,
  pending_balance NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (pending_balance >= 0),
  available_balance NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (available_balance >= 0),
  bank_info JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS affiliate_links (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  original_url TEXT NOT NULL,
  short_aff_url TEXT NOT NULL,
  sub_id_used VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_affiliate_links_user_original
  ON affiliate_links (user_id, original_url);

CREATE INDEX IF NOT EXISTS idx_affiliate_links_user_created
  ON affiliate_links (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS orders (
  id SERIAL PRIMARY KEY,
  shopee_order_id VARCHAR(128) NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  sub_id VARCHAR(64) NOT NULL,
  order_amount NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (order_amount >= 0),
  total_commission NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (total_commission >= 0),
  user_cashback NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (user_cashback >= 0),
  status VARCHAR(16) NOT NULL CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  raw_status VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_orders_user_status
  ON orders (user_id, status);

CREATE INDEX IF NOT EXISTS idx_orders_sub_id
  ON orders (sub_id);

CREATE INDEX IF NOT EXISTS idx_orders_updated_at
  ON orders (updated_at DESC);

CREATE TABLE IF NOT EXISTS withdrawals (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  status VARCHAR(16) NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED', 'PAID', 'CANCELLED')),
  bank_info_snapshot JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_withdrawals_user_created
  ON withdrawals (user_id, created_at DESC);
