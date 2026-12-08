import { Router } from 'express';
import { getPool, type DbClient } from '../db/pool.js';
import {
  formatVnd,
  getOrderBotConfig,
  sendTelegramMessage,
} from '../services/telegramBotService.js';
import { asyncHandler } from './middleware.js';

function escapeHtml(text: unknown): string {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export function createTelegramRoutes(deps: { db?: DbClient } = {}): Router {
  const router = Router();
  const db = deps.db ?? getPool();

  router.post(
    '/api/telegram/orders-webhook',
    asyncHandler(async (req, res) => {
      const { token, chatId: allowedChatId } = getOrderBotConfig();
      const message = req.body?.message;
      const incomingChatId = message?.chat?.id ? String(message.chat.id) : '';
      const rawText = String(message?.text ?? '').trim();

      if (!token || !incomingChatId || !rawText) {
        res.json({ ok: true });
        return;
      }

      if (allowedChatId && incomingChatId !== allowedChatId) {
        await sendTelegramMessage(
          token,
          incomingChatId,
          '⛔ Bạn không có quyền truy cập bot quản trị ZUVIO.'
        );
        res.json({ ok: true });
        return;
      }

      const cmd = (rawText.split(/\s+/)[0] ?? '').toLowerCase().split('@')[0] ?? '';

      if (cmd === '/start' || cmd === '/help') {
        await sendTelegramMessage(
          token,
          incomingChatId,
          [
            '🤖 <b>ZUVIO Bot — Theo dõi mua hàng &amp; đi đơn</b>',
            '',
            'Các lệnh hỗ trợ:',
            '• /homnay — Tình hình đi đơn &amp; tạo link hôm nay',
            '• /donhang — 10 đơn hàng gần nhất',
            '• /khach — Tổng quan thành viên &amp; số dư',
          ].join('\n')
        );
        res.json({ ok: true });
        return;
      }

      if (cmd === '/homnay' || cmd === '/today') {
        const [linksRes, ordersRes, wdRes] = await Promise.all([
          db.query<{ cnt: string }>(
            `SELECT COUNT(*) AS cnt FROM affiliate_links WHERE created_at >= CURRENT_DATE`
          ),
          db.query<{
            cnt: string;
            order_amount: string;
            commission: string;
            cashback: string;
          }>(
            `SELECT
              COUNT(*) AS cnt,
              COALESCE(SUM(order_amount), 0) AS order_amount,
              COALESCE(SUM(total_commission), 0) AS commission,
              COALESCE(SUM(user_cashback), 0) AS cashback
             FROM orders
             WHERE created_at >= CURRENT_DATE`
          ),
          db.query<{ cnt: string; total: string }>(
            `SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total
             FROM withdrawals
             WHERE status = 'REQUESTED'`
          ),
        ]);

        const l = linksRes.rows[0];
        const o = ordersRes.rows[0];
        const w = wdRes.rows[0];

        await sendTelegramMessage(
          token,
          incomingChatId,
          [
            `📊 <b>BÁO CÁO HÔM NAY</b>`,
            ``,
            `🔗 Link khách đã tạo hôm nay: <b>${Number(l?.cnt || 0)}</b>`,
            `🛍️ Đơn hàng mới hôm nay: <b>${Number(o?.cnt || 0)}</b>`,
            `💵 Tổng giá trị đơn: <b>${formatVnd(Number(o?.order_amount || 0))}</b>`,
            `💰 Hoa hồng tổng: <b>${formatVnd(Number(o?.commission || 0))}</b>`,
            `🎁 Hoàn tiền khách: <b>${formatVnd(Number(o?.cashback || 0))}</b>`,
            ``,
            `💸 Lệnh rút đang chờ duyệt: <b>${Number(w?.cnt || 0)}</b> (${formatVnd(Number(w?.total || 0))})`,
          ].join('\n')
        );
        res.json({ ok: true });
        return;
      }

      if (cmd === '/donhang' || cmd === '/orders') {
        const ordersRes = await db.query<{
          shopee_order_id: string;
          order_amount: string;
          user_cashback: string;
          status: string;
          full_name: string | null;
          email: string;
        }>(
          `SELECT o.shopee_order_id, o.order_amount, o.user_cashback, o.status, u.full_name, u.email
           FROM orders o
           JOIN users u ON u.id = o.user_id
           ORDER BY o.updated_at DESC
           LIMIT 10`
        );

        if (ordersRes.rows.length === 0) {
          await sendTelegramMessage(token, incomingChatId, 'Chưa có đơn hàng nào trong hệ thống.');
          res.json({ ok: true });
          return;
        }

        const icon: Record<string, string> = {
          PENDING: '⏳',
          APPROVED: '✅',
          REJECTED: '❌',
        };
        const lines = ordersRes.rows.map((r) => {
          const name = escapeHtml(r.full_name || r.email);
          return `${icon[r.status] || '•'} <code>#${escapeHtml(r.shopee_order_id)}</code> · ${name} · Đơn ${formatVnd(Number(r.order_amount))} · Hoàn ${formatVnd(Number(r.user_cashback))}`;
        });

        await sendTelegramMessage(
          token,
          incomingChatId,
          [`🧾 <b>10 ĐƠN HÀNG GẦN NHẤT</b>`, ``, ...lines].join('\n')
        );
        res.json({ ok: true });
        return;
      }

      if (cmd === '/khach' || cmd === '/users') {
        const usersRes = await db.query<{
          total_users: string;
          total_pending: string;
          total_available: string;
        }>(
          `SELECT
             COUNT(*) AS total_users,
             COALESCE(SUM(pending_balance), 0) AS total_pending,
             COALESCE(SUM(available_balance), 0) AS total_available
           FROM users`
        );
        const u = usersRes.rows[0];
        await sendTelegramMessage(
          token,
          incomingChatId,
          [
            `👥 <b>TỔNG QUAN THÀNH VIÊN</b>`,
            ``,
            `• Tổng tài khoản: <b>${Number(u?.total_users || 0)}</b>`,
            `• Tổng tiền chờ duyệt: <b>${formatVnd(Number(u?.total_pending || 0))}</b>`,
            `• Tổng số dư khả dụng: <b>${formatVnd(Number(u?.total_available || 0))}</b>`,
          ].join('\n')
        );
        res.json({ ok: true });
        return;
      }

      await sendTelegramMessage(
        token,
        incomingChatId,
        'Gõ /homnay, /donhang hoặc /khach để kiểm tra tình hình đi đơn nhé.'
      );
      res.json({ ok: true });
    })
  );

  return router;
}
