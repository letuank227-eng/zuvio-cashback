import 'dotenv/config';
import { z } from 'zod';
import path from 'node:path';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  API_ADMIN_KEY: z.string().default(''),

  DATABASE_URL: z.string().min(1).default('postgresql://postgres:postgres@localhost:5432/shopee_cashback'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),

  SHOPEE_AFFILIATE_BASE_URL: z.string().url().default('https://affiliate.shopee.vn'),
  PLAYWRIGHT_HEADLESS: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? true : v.toLowerCase() !== 'false')),
  PLAYWRIGHT_USER_DATA_DIR: z.string().default('./data/playwright-profile'),
  PLAYWRIGHT_STORAGE_STATE_PATH: z.string().default('./data/storageState.json'),
  PLAYWRIGHT_DOWNLOADS_DIR: z.string().default('./data/downloads'),
  PLAYWRIGHT_ACTION_DELAY_MIN_MS: z.coerce.number().int().min(500).default(1000),
  PLAYWRIGHT_ACTION_DELAY_MAX_MS: z.coerce.number().int().min(500).default(2000),
  PLAYWRIGHT_NAV_TIMEOUT_MS: z.coerce.number().int().positive().default(30000),

  CASHBACK_RATE: z.coerce.number().min(0).max(1).default(0.8),
  CONVERSION_SYNC_CRON: z.string().default('0 */2 * * *'),
  CONVERSION_SYNC_LOOKBACK_DAYS: z.coerce.number().int().min(1).max(90).default(30),
  HEALTH_CHECK_CRON: z.string().default('*/30 * * * *'),

  AFFILIATE_PROVIDER: z.enum(['accesstrade', 'shopee_playwright']).default('accesstrade'),
  ACCESSTRADE_API_BASE_URL: z.string().url().default('https://api.accesstrade.vn'),
  ACCESSTRADE_API_TOKEN: z.string().default(''),
  ACCESSTRADE_SHORT_DOMAIN: z.string().default(''),
  ACCESSTRADE_DEFAULT_CAMPAIGN_ID: z.string().default(''),
  ACCESSTRADE_SYNC_MODE: z.enum(['transactions', 'order-list']).default('order-list'),
  ACCESSTRADE_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).max(60).default(10),

  TELEGRAM_BOT_TOKEN: z.string().default(''),
  TELEGRAM_CHAT_ID: z.string().default(''),
  TELEGRAM_ORDER_BOT_TOKEN: z.string().default(''),
  TELEGRAM_ORDER_CHAT_ID: z.string().default(''),
  TELEGRAM_WITHDRAW_BOT_TOKEN: z.string().default(''),
  TELEGRAM_WITHDRAW_CHAT_ID: z.string().default(''),
  TELEGRAM_ALERT_COOLDOWN_SECONDS: z.coerce.number().int().min(0).default(300),
});

export type EnvConfig = z.infer<typeof envSchema> & {
  RESOLVED_USER_DATA_DIR: string;
  RESOLVED_STORAGE_STATE_PATH: string;
  RESOLVED_DOWNLOADS_DIR: string;
};

export function loadEnv(overrides: Partial<NodeJS.ProcessEnv> = {}): EnvConfig {
  const parsed = envSchema.parse({ ...process.env, ...overrides });

  if (parsed.PLAYWRIGHT_ACTION_DELAY_MAX_MS < parsed.PLAYWRIGHT_ACTION_DELAY_MIN_MS) {
    throw new Error('PLAYWRIGHT_ACTION_DELAY_MAX_MS must be >= PLAYWRIGHT_ACTION_DELAY_MIN_MS');
  }

  return {
    ...parsed,
    RESOLVED_USER_DATA_DIR: path.resolve(parsed.PLAYWRIGHT_USER_DATA_DIR),
    RESOLVED_STORAGE_STATE_PATH: path.resolve(parsed.PLAYWRIGHT_STORAGE_STATE_PATH),
    RESOLVED_DOWNLOADS_DIR: path.resolve(parsed.PLAYWRIGHT_DOWNLOADS_DIR),
  };
}

export const env = loadEnv();
