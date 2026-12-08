import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

export type AlertType =
  | 'SESSION_EXPIRED'
  | 'CAPTCHA_DETECTED'
  | 'SYNC_FAILED'
  | 'LINK_GEN_FAILED'
  | 'INFO';

export interface AlertPayload {
  type: AlertType;
  title: string;
  message: string;
  dedupKey?: string;
  force?: boolean;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export class TelegramNotifier {
  private readonly lastSentAt = new Map<string, number>();

  constructor(
    private readonly botToken: string = env.TELEGRAM_BOT_TOKEN,
    private readonly chatId: string = env.TELEGRAM_CHAT_ID,
    private readonly cooldownSeconds: number = env.TELEGRAM_ALERT_COOLDOWN_SECONDS,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  isConfigured(): boolean {
    return Boolean(this.botToken.trim() && this.chatId.trim());
  }

  async sendAlert(payload: AlertPayload): Promise<boolean> {
    if (!this.isConfigured()) {
      logger.warn(
        { type: payload.type, title: payload.title },
        'Telegram Bot API not configured; skipping alert dispatch'
      );
      return false;
    }

    const dedupKey = payload.dedupKey ?? payload.type;
    const now = Date.now();
    const lastSent = this.lastSentAt.get(dedupKey);
    if (
      !payload.force &&
      this.cooldownSeconds > 0 &&
      lastSent !== undefined &&
      now - lastSent < this.cooldownSeconds * 1000
    ) {
      logger.debug({ dedupKey }, 'Skipping Telegram alert due to cooldown');
      return false;
    }

    const iconMap: Record<AlertType, string> = {
      SESSION_EXPIRED: '🚨',
      CAPTCHA_DETECTED: '🛑',
      SYNC_FAILED: '⚠️',
      LINK_GEN_FAILED: '⚠️',
      INFO: 'ℹ️',
    };

    const text = [
      `${iconMap[payload.type]} <b>[${escapeHtml(payload.type)}] ${escapeHtml(payload.title)}</b>`,
      '',
      escapeHtml(payload.message),
      '',
      `<i>Time: ${new Date(now).toISOString()}</i>`,
    ].join('\n');

    const endpoint = `https://api.telegram.org/bot${this.botToken}/sendMessage`;
    const response = await this.fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: this.chatId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      logger.error(
        { status: response.status, body, type: payload.type },
        'Failed to send Telegram alert'
      );
      return false;
    }

    this.lastSentAt.set(dedupKey, now);
    logger.info({ type: payload.type, title: payload.title }, 'Telegram alert sent');
    return true;
  }
}

export const telegramNotifier = new TelegramNotifier();
