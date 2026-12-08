-- Add full_name and password_hash to users for registration & login

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS full_name VARCHAR(120),
  ADD COLUMN IF NOT EXISTS password_hash VARCHAR(255);
