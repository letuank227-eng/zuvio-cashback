-- Add 6-digit security PIN hash to users table

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS pin_hash VARCHAR(255);
