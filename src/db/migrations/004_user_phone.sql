-- Add unique phone number to users to prevent duplicate account creation

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS phone VARCHAR(20) UNIQUE;
