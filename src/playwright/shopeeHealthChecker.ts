import type { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { telegramNotifier, type TelegramNotifier } from '../services/telegramNotifier.js';
import { CaptchaDetectedError, SessionExpiredError } from './shopeeErrors.js';
import {
  ShopeeSessionManager,
  type StorageStateInspection,
} from './shopeeSessionManager.js';

export type ShopeeSessionStatus = 'ALIVE' | 'EXPIRED' | 'CAPTCHA' | 'ERROR';

export interface ShopeeHealthSnapshot {
  status: ShopeeSessionStatus;
  checkedAt: string;
  reason: string;
  targetUrl: string;
  storageState: StorageStateInspection;
  alertSent: boolean;
}

const HEALTH_REDIS_KEY = 'shopee:health:latest';

export class ShopeeHealthChecker {
  private lastSnapshot: ShopeeHealthSnapshot | null = null;

  constructor(
    private readonly sessionManager: ShopeeSessionManager,
    private readonly notifier: TelegramNotifier = telegramNotifier,
    private readonly redis: Redis | null = null,
    private readonly baseUrl: string = env.SHOPEE_AFFILIATE_BASE_URL
  ) {}

  async getLastSnapshot(): Promise<ShopeeHealthSnapshot | null> {
    if (this.lastSnapshot) return this.lastSnapshot;
    if (this.redis) {
      try {
        const raw = await this.redis.get(HEALTH_REDIS_KEY);
        if (raw) {
          this.lastSnapshot = JSON.parse(raw) as ShopeeHealthSnapshot;
          return this.lastSnapshot;
        }
      } catch (err) {
        logger.warn({ err }, 'Failed to load cached Shopee health snapshot from Redis');
      }
    }
    return null;
  }

  private async saveSnapshot(snapshot: ShopeeHealthSnapshot): Promise<void> {
    this.lastSnapshot = snapshot;
    if (this.redis) {
      try {
        await this.redis.set(HEALTH_REDIS_KEY, JSON.stringify(snapshot), 'EX', 86400);
      } catch (err) {
        logger.warn({ err }, 'Failed to store Shopee health snapshot in Redis');
      }
    }
  }

  async checkSession(options: { forceAlert?: boolean } = {}): Promise<ShopeeHealthSnapshot> {
    const targetUrl = `${this.baseUrl.replace(/\/$/, '')}/offer/custom_link`;
    const storageState = await this.sessionManager.inspectStorageState();
    const forceAlert = options.forceAlert ?? false;

    if (!storageState.exists || storageState.shopeeCookieCount === 0) {
      const reason = !storageState.exists
        ? 'storageState.json does not exist yet'
        : 'No Shopee cookies present in storageState.json';
      const alertSent = await this.notifier.sendAlert({
        type: 'SESSION_EXPIRED',
        title: 'Shopee Session Missing',
        message: `${reason}. Please run "npm run auth:login" to log into affiliate.shopee.vn.`,
        dedupKey: 'SESSION_EXPIRED',
        force: forceAlert,
      });

      const snapshot: ShopeeHealthSnapshot = {
        status: 'EXPIRED',
        checkedAt: new Date().toISOString(),
        reason,
        targetUrl,
        storageState,
        alertSent,
      };
      await this.saveSnapshot(snapshot);
      return snapshot;
    }

    if (storageState.expiredAuthCookieNames.length > 0) {
      const reason = `Expired auth cookies in storageState.json: ${storageState.expiredAuthCookieNames.join(', ')}`;
      const alertSent = await this.notifier.sendAlert({
        type: 'SESSION_EXPIRED',
        title: 'Shopee Session Cookie Expired',
        message: `${reason}. Please run "npm run auth:login" to renew cookies.`,
        dedupKey: 'SESSION_EXPIRED',
        force: forceAlert,
      });

      const snapshot: ShopeeHealthSnapshot = {
        status: 'EXPIRED',
        checkedAt: new Date().toISOString(),
        reason,
        targetUrl,
        storageState,
        alertSent,
      };
      await this.saveSnapshot(snapshot);
      return snapshot;
    }

    try {
      await this.sessionManager.withAuthenticatedPage('health-check', async (page) => {
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded' });
        await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => undefined);
        await this.sessionManager.assertAuthenticatedAndNoCaptcha(
          page,
          'health-check',
          forceAlert
        );
      });

      const freshInspection = await this.sessionManager.inspectStorageState();
      const snapshot: ShopeeHealthSnapshot = {
        status: 'ALIVE',
        checkedAt: new Date().toISOString(),
        reason: 'Authenticated session verified on affiliate.shopee.vn',
        targetUrl,
        storageState: freshInspection,
        alertSent: false,
      };
      await this.saveSnapshot(snapshot);
      logger.info({ status: snapshot.status }, 'Shopee session health check passed');
      return snapshot;
    } catch (err) {
      if (err instanceof CaptchaDetectedError) {
        const snapshot: ShopeeHealthSnapshot = {
          status: 'CAPTCHA',
          checkedAt: new Date().toISOString(),
          reason: err.message,
          targetUrl,
          storageState,
          alertSent: err.alertSent,
        };
        await this.saveSnapshot(snapshot);
        return snapshot;
      }

      if (err instanceof SessionExpiredError) {
        const snapshot: ShopeeHealthSnapshot = {
          status: 'EXPIRED',
          checkedAt: new Date().toISOString(),
          reason: err.message,
          targetUrl,
          storageState,
          alertSent: err.alertSent,
        };
        await this.saveSnapshot(snapshot);
        return snapshot;
      }

      const reason = err instanceof Error ? err.message : String(err);
      const alertSent = await this.notifier.sendAlert({
        type: 'SYNC_FAILED',
        title: 'Shopee Health Check Error',
        message: `Health check failed unexpectedly: ${reason}`,
        dedupKey: 'HEALTH_CHECK_ERROR',
        force: forceAlert,
      });

      const snapshot: ShopeeHealthSnapshot = {
        status: 'ERROR',
        checkedAt: new Date().toISOString(),
        reason,
        targetUrl,
        storageState,
        alertSent,
      };
      await this.saveSnapshot(snapshot);
      return snapshot;
    }
  }
}
