import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Redis } from 'ioredis';
import { chromium, type BrowserContext, type Cookie, type Page } from 'playwright';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { telegramNotifier, type TelegramNotifier } from '../services/telegramNotifier.js';
import { CaptchaDetectedError, SessionExpiredError } from './shopeeErrors.js';

export interface StorageStateInspection {
  exists: boolean;
  cookieCount: number;
  shopeeCookieCount: number;
  hasAuthCookie: boolean;
  earliestAuthExpiryMs: number | null;
  expiredAuthCookieNames: string[];
}

interface StoredStateFile {
  cookies?: Cookie[];
  origins?: unknown[];
}

const AUTH_COOKIE_NAMES = new Set(['SPC_EC', 'SPC_U', 'SPC_ST', 'SPC_T_ID', 'SPC_R_T_ID']);

export function randomDelayMs(
  minMs: number = env.PLAYWRIGHT_ACTION_DELAY_MIN_MS,
  maxMs: number = env.PLAYWRIGHT_ACTION_DELAY_MAX_MS
): number {
  return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
}

export async function humanDelay(
  minMs: number = env.PLAYWRIGHT_ACTION_DELAY_MIN_MS,
  maxMs: number = env.PLAYWRIGHT_ACTION_DELAY_MAX_MS
): Promise<void> {
  const ms = randomDelayMs(minMs, maxMs);
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export class ShopeeSessionManager {
  private inProcessQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly options: {
      userDataDir?: string;
      storageStatePath?: string;
      downloadsDir?: string;
      headless?: boolean;
      navTimeoutMs?: number;
      redis?: Redis | null;
      notifier?: TelegramNotifier;
    } = {}
  ) {}

  private get userDataDir(): string {
    return this.options.userDataDir ?? env.RESOLVED_USER_DATA_DIR;
  }

  private get storageStatePath(): string {
    return this.options.storageStatePath ?? env.RESOLVED_STORAGE_STATE_PATH;
  }

  private get downloadsDir(): string {
    return this.options.downloadsDir ?? env.RESOLVED_DOWNLOADS_DIR;
  }

  private get headless(): boolean {
    return this.options.headless ?? env.PLAYWRIGHT_HEADLESS;
  }

  private get navTimeoutMs(): number {
    return this.options.navTimeoutMs ?? env.PLAYWRIGHT_NAV_TIMEOUT_MS;
  }

  private get notifier(): TelegramNotifier {
    return this.options.notifier ?? telegramNotifier;
  }

  async ensureDirectories(): Promise<void> {
    await fs.mkdir(this.userDataDir, { recursive: true });
    await fs.mkdir(path.dirname(this.storageStatePath), { recursive: true });
    await fs.mkdir(this.downloadsDir, { recursive: true });
  }

  async inspectStorageState(): Promise<StorageStateInspection> {
    try {
      const raw = await fs.readFile(this.storageStatePath, 'utf-8');
      const parsed = JSON.parse(raw) as StoredStateFile;
      const cookies = Array.isArray(parsed.cookies) ? parsed.cookies : [];
      const shopeeCookies = cookies.filter((c) => c.domain.includes('shopee'));
      const nowSec = Date.now() / 1000;

      const authCookies = shopeeCookies.filter((c) => AUTH_COOKIE_NAMES.has(c.name));
      const expiredAuthCookieNames = authCookies
        .filter((c) => typeof c.expires === 'number' && c.expires > 0 && c.expires <= nowSec)
        .map((c) => c.name);

      const futureExpiries = authCookies
        .map((c) => c.expires)
        .filter((exp): exp is number => typeof exp === 'number' && exp > 0);

      return {
        exists: true,
        cookieCount: cookies.length,
        shopeeCookieCount: shopeeCookies.length,
        hasAuthCookie: authCookies.length > 0,
        earliestAuthExpiryMs:
          futureExpiries.length > 0 ? Math.min(...futureExpiries) * 1000 : null,
        expiredAuthCookieNames,
      };
    } catch {
      return {
        exists: false,
        cookieCount: 0,
        shopeeCookieCount: 0,
        hasAuthCookie: false,
        earliestAuthExpiryMs: null,
        expiredAuthCookieNames: [],
      };
    }
  }

  async runExclusive<T>(taskName: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.inProcessQueue;
    let releaseLocal!: () => void;
    this.inProcessQueue = new Promise<void>((resolve) => {
      releaseLocal = resolve;
    });

    await previous;

    const redisLock = await this.acquireRedisLock(taskName);
    try {
      return await fn();
    } finally {
      await this.releaseRedisLock(redisLock);
      releaseLocal();
    }
  }

  private async acquireRedisLock(
    taskName: string
  ): Promise<{ key: string; token: string } | null> {
    const redis = this.options.redis;
    if (!redis) return null;

    const key = 'shopee:playwright:session:lock';
    const token = `${taskName}:${crypto.randomUUID()}`;
    const ttlMs = 180_000;
    const deadline = Date.now() + 120_000;

    while (Date.now() < deadline) {
      const acquired = await redis.set(key, token, 'PX', ttlMs, 'NX');
      if (acquired === 'OK') {
        return { key, token };
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }

    throw new Error(`Timed out waiting for Playwright session lock for task "${taskName}"`);
  }

  private async releaseRedisLock(lock: { key: string; token: string } | null): Promise<void> {
    if (!lock || !this.options.redis) return;
    const lua = `
      if redis.call("get", KEYS[1]) == ARGV[1] then
        return redis.call("del", KEYS[1])
      else
        return 0
      end
    `;
    try {
      await this.options.redis.eval(lua, 1, lock.key, lock.token);
    } catch (err) {
      logger.warn({ err }, 'Failed to release Redis Playwright lock cleanly');
    }
  }

  async launchContext(overrideHeadless?: boolean): Promise<BrowserContext> {
    await this.ensureDirectories();
    const headless = overrideHeadless ?? this.headless;

    const context = await chromium.launchPersistentContext(this.userDataDir, {
      headless,
      acceptDownloads: true,
      downloadsPath: this.downloadsDir,
      viewport: { width: 1366, height: 860 },
      locale: 'vi-VN',
      timezoneId: 'Asia/Ho_Chi_Minh',
      args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
    });

    context.setDefaultTimeout(this.navTimeoutMs);
    context.setDefaultNavigationTimeout(this.navTimeoutMs);

    await this.seedCookiesFromStorageState(context);
    return context;
  }

  async seedCookiesFromStorageState(context: BrowserContext): Promise<void> {
    try {
      const raw = await fs.readFile(this.storageStatePath, 'utf-8');
      const parsed = JSON.parse(raw) as StoredStateFile;
      if (Array.isArray(parsed.cookies) && parsed.cookies.length > 0) {
        const nowSec = Date.now() / 1000;
        const validCookies = parsed.cookies.filter(
          (c) => c.expires === undefined || c.expires <= 0 || c.expires > nowSec
        );
        if (validCookies.length > 0) {
          await context.addCookies(validCookies);
        }
      }
    } catch {
      // storageState.json does not exist yet on first run
    }
  }

  async saveStorageState(context: BrowserContext): Promise<void> {
    await this.ensureDirectories();
    await context.storageState({ path: this.storageStatePath });
    logger.debug({ path: this.storageStatePath }, 'Saved Playwright storageState.json');
  }

  async withAuthenticatedPage<T>(
    taskName: string,
    fn: (page: Page, context: BrowserContext) => Promise<T>
  ): Promise<T> {
    return this.runExclusive(taskName, async () => {
      const context = await this.launchContext();
      try {
        const page = context.pages()[0] ?? (await context.newPage());
        const result = await fn(page, context);
        await this.saveStorageState(context);
        return result;
      } finally {
        await context.close();
      }
    });
  }

  async assertAuthenticatedAndNoCaptcha(
    page: Page,
    contextName: string,
    forceAlert = false
  ): Promise<void> {
    const currentUrl = page.url().toLowerCase();

    const captchaUrlPatterns = ['captcha', 'verify', 'antibot', 'slider', 'traffic'];
    if (captchaUrlPatterns.some((pattern) => currentUrl.includes(pattern))) {
      const alertSent = await this.notifier.sendAlert({
        type: 'CAPTCHA_DETECTED',
        title: 'Shopee Affiliate Captcha Triggered',
        message: `Task "${contextName}" encountered a verification URL (${page.url()}). Please run "npm run auth:login" manually to refresh the session.`,
        dedupKey: 'CAPTCHA_DETECTED',
        force: forceAlert,
      });
      throw new CaptchaDetectedError(
        `Captcha URL detected during ${contextName}: ${page.url()}`,
        alertSent
      );
    }

    const captchaSelectors = [
      'iframe[src*="captcha"]',
      'iframe[src*="recaptcha"]',
      'iframe[src*="hcaptcha"]',
      '#captcha',
      '[class*="captcha"]',
      '[id*="captcha"]',
      'text=/Kéo để xác minh|Verify you are human|Xác minh bảo mật|Slide to verify/i',
    ];

    for (const selector of captchaSelectors) {
      const visible = await page
        .locator(selector)
        .first()
        .isVisible({ timeout: 500 })
        .catch(() => false);
      if (visible) {
        const alertSent = await this.notifier.sendAlert({
          type: 'CAPTCHA_DETECTED',
          title: 'Shopee Affiliate Captcha Detected',
          message: `Task "${contextName}" hit a Captcha element (${selector}) at ${page.url()}. Manual operator login is required.`,
          dedupKey: 'CAPTCHA_DETECTED',
          force: forceAlert,
        });
        throw new CaptchaDetectedError(
          `Captcha element detected during ${contextName}`,
          alertSent
        );
      }
    }

    const loginUrlPatterns = ['/login', '/signin', 'passport.shopee', 'accounts.shopee', 'buyer/login'];
    if (loginUrlPatterns.some((pattern) => currentUrl.includes(pattern))) {
      const alertSent = await this.notifier.sendAlert({
        type: 'SESSION_EXPIRED',
        title: 'Shopee Affiliate Session Expired',
        message: `Task "${contextName}" was redirected to login (${page.url()}). Please run "npm run auth:login" to renew storageState.json.`,
        dedupKey: 'SESSION_EXPIRED',
        force: forceAlert,
      });
      throw new SessionExpiredError(
        `Redirected to login page: ${page.url()}`,
        alertSent
      );
    }

    const loginDomSelectors = [
      'input[name="loginKey"]',
      'input[type="password"]',
      'button:has-text("Đăng nhập với Shopee")',
      'button:has-text("Log in with Shopee")',
    ];

    for (const selector of loginDomSelectors) {
      const visible = await page
        .locator(selector)
        .first()
        .isVisible({ timeout: 500 })
        .catch(() => false);
      if (visible) {
        const alertSent = await this.notifier.sendAlert({
          type: 'SESSION_EXPIRED',
          title: 'Shopee Affiliate Login Required',
          message: `Task "${contextName}" detected a login prompt at ${page.url()}. Please refresh cookies via "npm run auth:login".`,
          dedupKey: 'SESSION_EXPIRED',
          force: forceAlert,
        });
        throw new SessionExpiredError(`Login prompt visible at ${page.url()}`, alertSent);
      }
    }
  }
}
