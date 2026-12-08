import { Router } from 'express';
import { z } from 'zod';
import { getPool, type DbClient } from '../db/pool.js';
import { getOrderBotConfig, sendTelegramMessage } from '../services/telegramBotService.js';
import { asyncHandler, requireAdminKey } from './middleware.js';

const customerSendSchema = z.object({
  sessionId: z.string().trim().min(4).max(100),
  userId: z.coerce.number().int().positive().nullable().optional(),
  senderName: z.string().trim().max(120).optional(),
  senderContact: z.string().trim().max(120).optional(),
  message: z.string().trim().min(1, 'Vui lòng nhập nội dung tin nhắn.').max(1500),
});

const staffReplySchema = z.object({
  message: z.string().trim().min(1, 'Vui lòng nhập nội dung trả lời.').max(1500),
});

function escapeHtml(text: unknown): string {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export function createSupportRoutes(deps: { db?: DbClient } = {}): Router {
  const router = Router();
  const db = deps.db ?? getPool();
  let schemaEnsured = false;

  async function ensureTable(): Promise<void> {
    if (schemaEnsured) return;
    await db.query(`
      CREATE TABLE IF NOT EXISTS support_messages (
        id SERIAL PRIMARY KEY,
        session_id TEXT NOT NULL,
        user_id INTEGER NULL,
        sender_name TEXT NOT NULL DEFAULT 'Khách hàng',
        sender_contact TEXT NULL,
        sender_role TEXT NOT NULL CHECK (sender_role IN ('customer', 'staff')),
        message TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_support_messages_session_id
        ON support_messages (session_id, id);
    `);
    schemaEnsured = true;
  }

  // Customer: load messages for their session
  router.get(
    '/api/support/messages',
    asyncHandler(async (req, res) => {
      const sessionId = String(req.query.sessionId ?? '').trim();
      if (!sessionId || sessionId.length < 4) {
        res.status(400).json({ error: 'Thiếu sessionId hợp lệ.' });
        return;
      }
      await ensureTable();
      const result = await db.query<{
        id: number;
        session_id: string;
        sender_name: string;
        sender_role: 'customer' | 'staff';
        message: string;
        created_at: Date;
      }>(
        `SELECT id, session_id, sender_name, sender_role, message, created_at
         FROM support_messages
         WHERE session_id = $1
         ORDER BY id ASC
         LIMIT 200`,
        [sessionId]
      );
      res.json({
        items: result.rows.map((r) => ({
          id: r.id,
          sessionId: r.session_id,
          senderName: r.sender_name,
          senderRole: r.sender_role,
          message: r.message,
          createdAt: r.created_at,
        })),
      });
    })
  );

  // Customer: send message to CSKH 24/7
  router.post(
    '/api/support/messages',
    asyncHandler(async (req, res) => {
      const payload = customerSendSchema.parse(req.body);
      await ensureTable();

      const senderName = payload.senderName?.trim() || 'Khách hàng';
      const senderContact = payload.senderContact?.trim() || null;

      const inserted = await db.query<{
        id: number;
        session_id: string;
        sender_name: string;
        sender_role: 'customer' | 'staff';
        message: string;
        created_at: Date;
      }>(
        `INSERT INTO support_messages (session_id, user_id, sender_name, sender_contact, sender_role, message)
         VALUES ($1, $2, $3, $4, 'customer', $5)
         RETURNING id, session_id, sender_name, sender_role, message, created_at`,
        [payload.sessionId, payload.userId ?? null, senderName, senderContact, payload.message]
      );

      const row = inserted.rows[0]!;
      const { token, chatId } = getOrderBotConfig();
      if (token && chatId) {
        const contactText = senderContact ? ` (${escapeHtml(senderContact)})` : '';
        await sendTelegramMessage(
          token,
          chatId,
          [
            `💬 <b>TIN NHẮN CSKH 24/7 MỚI</b>`,
            ``,
            `👤 Khách: <b>${escapeHtml(senderName)}</b>${contactText}`,
            `💭 Nội dung: ${escapeHtml(payload.message)}`,
            ``,
            `👉 Trả lời khách tại trang Admin: https://zuvio-cashback.vercel.app/admin`,
          ].join('\n')
        ).catch(() => {});
      }

      res.status(201).json({
        id: row.id,
        sessionId: row.session_id,
        senderName: row.sender_name,
        senderRole: row.sender_role,
        message: row.message,
        createdAt: row.created_at,
      });
    })
  );

  // Admin/Staff: list chat sessions
  router.get(
    '/api/admin/support/sessions',
    requireAdminKey,
    asyncHandler(async (_req, res) => {
      await ensureTable();
      const result = await db.query<{
        session_id: string;
        sender_name: string;
        sender_contact: string | null;
        user_id: number | null;
        last_message: string;
        last_role: string;
        last_at: Date;
        total_messages: string;
      }>(`
        WITH ranked AS (
          SELECT
            session_id,
            sender_name,
            sender_contact,
            user_id,
            sender_role,
            message,
            created_at,
            ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY id DESC) AS rn,
            COUNT(*) OVER (PARTITION BY session_id) AS total_messages
          FROM support_messages
        )
        SELECT
          r.session_id,
          COALESCE(
            (SELECT s2.sender_name FROM support_messages s2 WHERE s2.session_id = r.session_id AND s2.sender_role = 'customer' ORDER BY s2.id DESC LIMIT 1),
            r.sender_name
          ) AS sender_name,
          (SELECT s3.sender_contact FROM support_messages s3 WHERE s3.session_id = r.session_id AND s3.sender_contact IS NOT NULL ORDER BY s3.id DESC LIMIT 1) AS sender_contact,
          r.user_id,
          r.message AS last_message,
          r.sender_role AS last_role,
          r.created_at AS last_at,
          r.total_messages
        FROM ranked r
        WHERE r.rn = 1
        ORDER BY r.created_at DESC
        LIMIT 100
      `);

      res.json({
        items: result.rows.map((r) => ({
          sessionId: r.session_id,
          senderName: r.sender_name,
          senderContact: r.sender_contact,
          userId: r.user_id,
          lastMessage: r.last_message,
          lastRole: r.last_role,
          lastAt: r.last_at,
          totalMessages: Number(r.total_messages || 0),
        })),
      });
    })
  );

  // Admin/Staff: get messages of a session
  router.get(
    '/api/admin/support/sessions/:sessionId/messages',
    requireAdminKey,
    asyncHandler(async (req, res) => {
      const sessionId = String(req.params.sessionId ?? '').trim();
      await ensureTable();
      const result = await db.query<{
        id: number;
        session_id: string;
        sender_name: string;
        sender_role: 'customer' | 'staff';
        message: string;
        created_at: Date;
      }>(
        `SELECT id, session_id, sender_name, sender_role, message, created_at
         FROM support_messages
         WHERE session_id = $1
         ORDER BY id ASC
         LIMIT 200`,
        [sessionId]
      );
      res.json({
        items: result.rows.map((r) => ({
          id: r.id,
          sessionId: r.session_id,
          senderName: r.sender_name,
          senderRole: r.sender_role,
          message: r.message,
          createdAt: r.created_at,
        })),
      });
    })
  );

  // Admin/Staff: reply to a session
  router.post(
    '/api/admin/support/sessions/:sessionId/reply',
    requireAdminKey,
    asyncHandler(async (req, res) => {
      const sessionId = String(req.params.sessionId ?? '').trim();
      const payload = staffReplySchema.parse(req.body);
      await ensureTable();

      const inserted = await db.query<{
        id: number;
        session_id: string;
        sender_name: string;
        sender_role: 'customer' | 'staff';
        message: string;
        created_at: Date;
      }>(
        `INSERT INTO support_messages (session_id, sender_name, sender_role, message)
         VALUES ($1, 'Nhân viên CSKH ZUVIO', 'staff', $2)
         RETURNING id, session_id, sender_name, sender_role, message, created_at`,
        [sessionId, payload.message]
      );

      const row = inserted.rows[0]!;
      res.status(201).json({
        id: row.id,
        sessionId: row.session_id,
        senderName: row.sender_name,
        senderRole: row.sender_role,
        message: row.message,
        createdAt: row.created_at,
      });
    })
  );

  return router;
}
