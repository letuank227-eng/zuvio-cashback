-- Migration: 008_link_click_count.sql
-- Track click count per generated affiliate link for order tracking stats.

ALTER TABLE affiliate_links
  ADD COLUMN IF NOT EXISTS click_count INTEGER NOT NULL DEFAULT 1;
