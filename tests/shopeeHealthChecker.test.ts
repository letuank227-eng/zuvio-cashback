import { describe, expect, it, vi } from 'vitest';
import { CaptchaDetectedError, SessionExpiredError } from '../src/playwright/shopeeErrors.js';
import { ShopeeHealthChecker } from '../src/playwright/shopeeHealthChecker.js';
import type { ShopeeSessionManager } from '../src/playwright/shopeeSessionManager.js';
import { TelegramNotifier } from '../src/services/telegramNotifier.js';

describe('TelegramNotifier & ShopeeHealthChecker', () => {
  it('sends escaped HTML messages to Telegram Bot API and respects cooldown unless forced', async () => {
    const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
    const notifier = new TelegramNotifier('bot-token-123', '999999', 300, fetchMock);

    const first = await notifier.sendAlert({
      type: 'CAPTCHA_DETECTED',
      title: 'Alert <test>',
      message: 'Hit captcha & verify',
      dedupKey: 'CAPTCHA',
    });
    expect(first).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const call = fetchMock.mock.calls[0]!;
    expect(call[0]).toBe('https://api.telegram.org/botbot-token-123/sendMessage');
    const body = JSON.parse(String((call[1] as RequestInit).body)) as { text: string };
    expect(body.text).toContain('&lt;test&gt;');
    expect(body.text).toContain('Hit captcha &amp; verify');

    // Within cooldown -> suppressed
    const suppressed = await notifier.sendAlert({
      type: 'CAPTCHA_DETECTED',
      title: 'Alert <test>',
      message: 'Second attempt',
      dedupKey: 'CAPTCHA',
    });
    expect(suppressed).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Forced alert bypasses cooldown
    const forced = await notifier.sendAlert({
      type: 'CAPTCHA_DETECTED',
      title: 'Alert <test>',
      message: 'Forced alert',
      dedupKey: 'CAPTCHA',
      force: true,
    });
    expect(forced).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('alerts Telegram when storageState.json is missing', async () => {
    const sendAlert = vi.fn(async () => true);
    const notifier = { sendAlert } as unknown as TelegramNotifier;

    const sessionManager = {
      inspectStorageState: vi.fn(async () => ({
        exists: false,
        cookieCount: 0,
        shopeeCookieCount: 0,
        hasAuthCookie: false,
        earliestAuthExpiryMs: null,
        expiredAuthCookieNames: [],
      })),
    } as unknown as ShopeeSessionManager;

    const checker = new ShopeeHealthChecker(sessionManager, notifier, null);
    const result = await checker.checkSession({ forceAlert: true });

    expect(result.status).toBe('EXPIRED');
    expect(result.alertSent).toBe(true);
    expect(sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'SESSION_EXPIRED', force: true })
    );
  });

  it('reports CAPTCHA status when Playwright detects Captcha', async () => {
    const notifier = { sendAlert: vi.fn(async () => true) } as unknown as TelegramNotifier;
    const sessionManager = {
      inspectStorageState: vi.fn(async () => ({
        exists: true,
        cookieCount: 5,
        shopeeCookieCount: 5,
        hasAuthCookie: true,
        earliestAuthExpiryMs: Date.now() + 3600_000,
        expiredAuthCookieNames: [],
      })),
      withAuthenticatedPage: vi.fn(async () => {
        throw new CaptchaDetectedError('Captcha slide detected', true);
      }),
    } as unknown as ShopeeSessionManager;

    const checker = new ShopeeHealthChecker(sessionManager, notifier, null);
    const result = await checker.checkSession();
    expect(result.status).toBe('CAPTCHA');
    expect(result.alertSent).toBe(true);
  });

  it('reports EXPIRED when live session check throws SessionExpiredError', async () => {
    const notifier = { sendAlert: vi.fn(async () => true) } as unknown as TelegramNotifier;
    const sessionManager = {
      inspectStorageState: vi.fn(async () => ({
        exists: true,
        cookieCount: 5,
        shopeeCookieCount: 5,
        hasAuthCookie: true,
        earliestAuthExpiryMs: Date.now() + 3600_000,
        expiredAuthCookieNames: [],
      })),
      withAuthenticatedPage: vi.fn(async () => {
        throw new SessionExpiredError('Redirected to login', true);
      }),
    } as unknown as ShopeeSessionManager;

    const checker = new ShopeeHealthChecker(sessionManager, notifier, null);
    const result = await checker.checkSession();
    expect(result.status).toBe('EXPIRED');
    expect(result.alertSent).toBe(true);
  });

  it('reports ALIVE when authenticated page check succeeds', async () => {
    const notifier = { sendAlert: vi.fn(async () => true) } as unknown as TelegramNotifier;
    const sessionManager = {
      inspectStorageState: vi.fn(async () => ({
        exists: true,
        cookieCount: 8,
        shopeeCookieCount: 8,
        hasAuthCookie: true,
        earliestAuthExpiryMs: Date.now() + 86400_000,
        expiredAuthCookieNames: [],
      })),
      withAuthenticatedPage: vi.fn(async () => undefined),
    } as unknown as ShopeeSessionManager;

    const checker = new ShopeeHealthChecker(sessionManager, notifier, null);
    const result = await checker.checkSession();
    expect(result.status).toBe('ALIVE');
    expect(result.alertSent).toBe(false);
  });
});
