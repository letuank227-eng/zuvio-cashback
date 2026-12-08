import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import type { BankInfo, OrderStatus } from '../db/types.js';

function escapeHtml(text: unknown): string {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export function formatVnd(amount: number): string {
  return `${Math.round(Number(amount) || 0).toLocaleString('vi-VN')} ₫`;
}

function formatVnTime(date: Date = new Date()): string {
  return date.toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
}

export async function sendTelegramMessage(
  botToken: string,
  chatId: string,
  htmlText: string
): Promise<boolean> {
  const token = botToken.trim();
  const targetChatId = chatId.trim();
  if (!token || !targetChatId) return false;

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: targetChatId,
        text: htmlText,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      logger.warn({ status: res.status, body }, 'Telegram sendMessage failed');
      return false;
    }
    return true;
  } catch (err) {
    logger.warn({ err }, 'Telegram sendMessage error');
    return false;
  }
}

export function getOrderBotConfig(): { token: string; chatId: string } {
  return {
    token: env.TELEGRAM_ORDER_BOT_TOKEN || env.TELEGRAM_BOT_TOKEN,
    chatId: env.TELEGRAM_ORDER_CHAT_ID || env.TELEGRAM_CHAT_ID,
  };
}

export function getWithdrawBotConfig(): { token: string; chatId: string } {
  return {
    token: env.TELEGRAM_WITHDRAW_BOT_TOKEN || env.TELEGRAM_BOT_TOKEN,
    chatId: env.TELEGRAM_WITHDRAW_CHAT_ID || env.TELEGRAM_CHAT_ID,
  };
}

export async function notifyOrderBotLinkCreated(input: {
  userId: number;
  fullName?: string | null;
  email: string;
  phone?: string | null;
  subIdCode: string;
  platform: string;
  originalUrl: string;
  cached: boolean;
}): Promise<boolean> {
  const { token, chatId } = getOrderBotConfig();
  if (!token || !chatId) return false;

  const customerName = input.fullName?.trim() || input.email;
  const contact = input.phone?.trim() ? `${input.phone.trim()} · ${input.email}` : input.email;
  const text = [
    `🔗 <b>KHÁCH VỪA TẠO LINK MUA HÀNG</b>`,
    ``,
    `👤 Khách: <b>${escapeHtml(customerName)}</b> (#${input.userId})`,
    `📞 Liên hệ: ${escapeHtml(contact)}`,
    `🏷 Sub_id: <code>${escapeHtml(input.subIdCode)}</code>`,
    `🛒 Sàn: <b>${escapeHtml(input.platform.toUpperCase())}</b>${input.cached ? ' (Link đã lưu)' : ''}`,
    `🌐 Link gốc: ${escapeHtml(input.originalUrl)}`,
    `🕒 Thời gian: ${escapeHtml(formatVnTime())}`,
  ].join('\n');

  return sendTelegramMessage(token, chatId, text);
}

export async function notifyOrderBotOrderEvent(input: {
  eventType: 'NEW_ORDER' | 'STATUS_CHANGED';
  shopeeOrderId: string;
  status: OrderStatus;
  userId: number;
  fullName?: string | null;
  email: string;
  subId: string;
  orderAmount: number;
  totalCommission: number;
  userCashback: number;
}): Promise<boolean> {
  const { token, chatId } = getOrderBotConfig();
  if (!token || !chatId) return false;

  const statusLabel: Record<OrderStatus, string> = {
    PENDING: '⏳ Chờ duyệt',
    APPROVED: '✅ Đã duyệt',
    REJECTED: '❌ Đã hủy',
  };
  const header =
    input.eventType === 'NEW_ORDER'
      ? '🛍️ <b>CÓ ĐƠN HÀNG MỚI</b>'
      : '🔄 <b>CẬP NHẬT TRẠNG THÁI ĐƠN HÀNG</b>';
  const customerName = input.fullName?.trim() || input.email;

  const text = [
    header,
    ``,
    `🧾 Mã đơn: <code>#${escapeHtml(input.shopeeOrderId)}</code>`,
    `📌 Trạng thái: <b>${statusLabel[input.status]}</b>`,
    `👤 Khách: <b>${escapeHtml(customerName)}</b> (#${input.userId})`,
    `🏷 Sub_id: <code>${escapeHtml(input.subId)}</code>`,
    `💵 Giá trị đơn: <b>${escapeHtml(formatVnd(input.orderAmount))}</b>`,
    `💰 Hoa hồng tổng: <b>${escapeHtml(formatVnd(input.totalCommission))}</b>`,
    `🎁 Hoàn tiền khách: <b>${escapeHtml(formatVnd(input.userCashback))}</b>`,
    `🕒 Thời gian: ${escapeHtml(formatVnTime())}`,
  ].join('\n');

  return sendTelegramMessage(token, chatId, text);
}

export async function notifyWithdrawBotRequested(input: {
  withdrawalId: number;
  amount: number;
  userId: number;
  fullName?: string | null;
  email: string;
  phone?: string | null;
  bankInfo?: BankInfo | null;
}): Promise<boolean> {
  const { token, chatId } = getWithdrawBotConfig();
  if (!token || !chatId) return false;

  const customerName = input.fullName?.trim() || input.email;
  const contact = input.phone?.trim() ? `${input.phone.trim()} · ${input.email}` : input.email;
  const bankLine = input.bankInfo?.accountNumber
    ? `${input.bankInfo.bankName} · STK <code>${escapeHtml(input.bankInfo.accountNumber)}</code> · ${escapeHtml(input.bankInfo.accountHolder)}`
    : 'Chưa có thông tin ngân hàng';

  const text = [
    `💸 <b>YÊU CẦU RÚT TIỀN MỚI (#${input.withdrawalId})</b>`,
    ``,
    `💰 Số tiền rút: <b>${escapeHtml(formatVnd(input.amount))}</b>`,
    `👤 Khách: <b>${escapeHtml(customerName)}</b> (#${input.userId})`,
    `📞 Liên hệ: ${escapeHtml(contact)}`,
    `🏦 Ngân hàng: ${bankLine}`,
    `🕒 Thời gian: ${escapeHtml(formatVnTime())}`,
    ``,
    `👉 Mở trang Admin để duyệt &amp; chuyển khoản: https://zuvio-cashback.vercel.app/admin`,
  ].join('\n');

  return sendTelegramMessage(token, chatId, text);
}
