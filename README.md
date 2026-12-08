# Shopee Cashback Backend (SubID)

Backend service for a Shopee Affiliate Cashback App using **Node.js**, **TypeScript**, **Playwright**, **PostgreSQL**, and **BullMQ**.

## Architecture

1. **PostgreSQL Schema (`src/db/migrations/001_init.sql`)**
   - `users`: `id`, `email`, `sub_id_code` (unique, e.g. `u1001`), `pending_balance`, `available_balance`, `bank_info` (JSONB)
   - `affiliate_links`: `id`, `user_id`, `original_url`, `short_aff_url`, `sub_id_used`, `created_at`
   - `orders`: `id`, `shopee_order_id` (unique), `user_id`, `sub_id`, `order_amount`, `total_commission`, `user_cashback`, `status` (`PENDING | APPROVED | REJECTED`), `updated_at`
   - `withdrawals`: `id`, `user_id`, `amount`, `status` (`REQUESTED | PAID | CANCELLED`), `created_at`

2. **Playwright Link Generator Worker (`src/queues/linkGeneratorQueue.ts`, `src/playwright/shopeeLinkGenerator.ts`)**
   - Uses Playwright Persistent Context (`PLAYWRIGHT_USER_DATA_DIR`) synchronized with `storageState.json` (`PLAYWRIGHT_STORAGE_STATE_PATH`).
   - Normalizes Shopee URLs via `normalizeShopeeUrl` (strips tracking query parameters such as `utm_*`, `sp_atk`, `xptdk`, `fbclid`, etc.).
   - Navigates to `https://affiliate.shopee.vn/offer/custom_link`, fills URL and `user.sub_id_code` into `Sub_id1`, clicks Generate Link, and extracts `https://s.shopee.vn/...`.
   - Strictly sequential execution (`concurrency: 1` + exclusive Redis/in-process browser lock) with randomized 1–2s human-like delays between actions.

3. **Conversion Sync Cronjob (`src/queues/conversionSyncQueue.ts`, `src/services/conversionSyncService.ts`)**
   - Scheduled every 2 hours (`0 */2 * * *`) via BullMQ Job Scheduler.
   - Scrapes conversion reports on `https://affiliate.shopee.vn/report/conversion` via CSV export download (with intercepted JSON fallback).
   - Matches `Sub_id1` against `users.sub_id_code` and computes `user_cashback = total_commission * 0.7`.
   - Uses PostgreSQL transactions (`FOR UPDATE` row locking + `UNIQUE(shopee_order_id)` idempotency):
     - New `PENDING` order -> adds `user_cashback` to `pending_balance`
     - `PENDING` -> `APPROVED` -> subtracts from `pending_balance` and adds to `available_balance`
     - `PENDING` -> `REJECTED` -> subtracts from `pending_balance`

4. **Session Health Check & Telegram Alerts (`src/playwright/shopeeHealthChecker.ts`, `src/services/telegramNotifier.ts`)**
   - Periodic BullMQ cronjob (`*/30 * * * *`) + HTTP endpoints (`GET /api/health/shopee-session`, `POST /api/health/shopee-session/check`).
   - Detects missing/expired session cookies, login redirects, or Captcha challenges (never attempts to bypass Captchas) and dispatches immediate alerts via the Telegram Bot API.

## Quick Start

```bash
cp .env.example .env
docker compose up -d
npm install
npx playwright install chromium
npm run migrate
npm run auth:login   # Manually log in once to save storageState.json
npm run dev          # Starts API + BullMQ Workers + Cronjobs
```

To run API and Workers as separate processes:

```bash
npm run dev:api
npm run dev:worker
```

## Key API Endpoints

- `GET /health` — PostgreSQL, Redis, and last Shopee session snapshot
- `GET /api/health/shopee-session` — Live check Shopee session cookie & Captcha status (alerts Telegram if expired/captcha)
- `POST /api/health/shopee-session/check` — Admin-triggered live session check
- `POST /api/users` — Create user (auto-assigns `u1001`, `u1002`, ... if `subIdCode` omitted)
- `GET /api/users/:id` — Get user profile and wallet balances
- `PATCH /api/users/:id/bank-info` — Update user bank details
- `POST /api/links/generate` — Enqueue BullMQ link generation (`wait: true` optional)
- `GET /api/links/jobs/:jobId` — Poll link generation job result
- `GET /api/users/:id/links` — List user's affiliate links
- `GET /api/users/:id/orders` — List user's cashback orders
- `POST /api/jobs/sync-conversions` — Trigger conversion sync manually
- `POST /api/withdrawals` — Request withdrawal from `available_balance`
- `PATCH /api/withdrawals/:id/status` — Mark withdrawal `PAID` or `CANCELLED` (refunds `available_balance`)
