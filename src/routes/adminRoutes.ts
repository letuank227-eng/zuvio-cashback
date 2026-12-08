import { Router } from 'express';
import { z } from 'zod';
import { createTransactionRunner, getPool, type DbClient, type TransactionRunner } from '../db/pool.js';
import { AuditLogRepository } from '../db/repositories/auditLogRepository.js';
import { UserRepository } from '../db/repositories/userRepository.js';
import { parseDbMoney, type BankInfo, type OrderStatus, type WithdrawalStatus } from '../db/types.js';
import { normalizeVietnameseName } from '../services/nameNormalizer.js';
import { hashPin } from '../services/pinCrypto.js';
import { asyncHandler, parsePositiveIntParam, requireAdminKey } from './middleware.js';

const adjustBalanceSchema = z
  .object({
    pendingDelta: z.coerce.number().finite().default(0),
    availableDelta: z.coerce.number().finite().default(0),
    reason: z.string().trim().min(3, 'Vui lòng nhập lý do điều chỉnh số dư (tối thiểu 3 ký tự).').max(300),
  })
  .refine((v) => v.pendingDelta !== 0 || v.availableDelta !== 0, {
    message: 'Số tiền điều chỉnh phải khác 0.',
  });

export function createAdminRoutes(
  deps: {
    db?: DbClient;
    txRunner?: TransactionRunner;
    userRepo?: UserRepository;
    auditLogRepo?: AuditLogRepository;
  } = {}
): Router {
  const router = Router();
  const db = deps.db ?? getPool();
  const txRunner = deps.txRunner ?? createTransactionRunner();
  const userRepo = deps.userRepo ?? new UserRepository(db);
  const auditLogRepo = deps.auditLogRepo ?? new AuditLogRepository(db);

  router.use('/api/admin', requireAdminKey);

  router.get(
    '/api/admin/overview',
    asyncHandler(async (_req, res) => {
      const [usersRes, ordersRes, withdrawalsRes, referralsRes, stkDupRes, usersCheckRes] =
        await Promise.all([
          db.query<{
            total_users: string;
            users_with_bank: string;
            users_with_pin: string;
            total_pending: string;
            total_available: string;
          }>(`
            SELECT
              COUNT(*) AS total_users,
              COUNT(*) FILTER (WHERE bank_info IS NOT NULL AND COALESCE(bank_info->>'accountNumber', '') <> '') AS users_with_bank,
              COUNT(*) FILTER (WHERE pin_hash IS NOT NULL) AS users_with_pin,
              COALESCE(SUM(pending_balance), 0) AS total_pending,
              COALESCE(SUM(available_balance), 0) AS total_available
            FROM users
          `),
          db.query<{
            status: OrderStatus;
            cnt: string;
            total_order_amount: string;
            total_commission: string;
            total_cashback: string;
          }>(`
            SELECT
              status,
              COUNT(*) AS cnt,
              COALESCE(SUM(order_amount), 0) AS total_order_amount,
              COALESCE(SUM(total_commission), 0) AS total_commission,
              COALESCE(SUM(user_cashback), 0) AS total_cashback
            FROM orders
            GROUP BY status
          `),
          db.query<{
            status: WithdrawalStatus;
            cnt: string;
            total_amount: string;
          }>(`
            SELECT status, COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total_amount
            FROM withdrawals
            GROUP BY status
          `),
          db.query<{
            status: string;
            cnt: string;
            total_amount: string;
          }>(`
            SELECT status, COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total_amount
            FROM referral_rewards
            GROUP BY status
          `),
          db.query<{ stk: string; cnt: string }>(`
            SELECT REGEXP_REPLACE(TRIM(bank_info->>'accountNumber'), '\\s+', '', 'g') AS stk, COUNT(*) AS cnt
            FROM users
            WHERE bank_info IS NOT NULL AND COALESCE(bank_info->>'accountNumber', '') <> ''
            GROUP BY stk
            HAVING COUNT(*) > 1
          `),
          db.query<{ full_name: string | null; bank_info: BankInfo | null }>(`
            SELECT full_name, bank_info
            FROM users
            WHERE bank_info IS NOT NULL AND COALESCE(bank_info->>'accountNumber', '') <> ''
          `),
        ]);

      let nameMismatchCount = 0;
      for (const row of usersCheckRes.rows) {
        if (row.full_name && row.bank_info?.accountHolder) {
          if (
            normalizeVietnameseName(row.full_name) !==
            normalizeVietnameseName(row.bank_info.accountHolder)
          ) {
            nameMismatchCount += 1;
          }
        }
      }

      const u = usersRes.rows[0];
      const ordersSummary = {
        pendingCount: 0,
        pendingCashback: 0,
        approvedCount: 0,
        approvedCashback: 0,
        approvedCommission: 0,
        rejectedCount: 0,
        totalGrossCommission: 0,
        ownerProfit: 0,
      };
      for (const r of ordersRes.rows) {
        const cnt = Number(r.cnt) || 0;
        const comm = parseDbMoney(r.total_commission);
        const cb = parseDbMoney(r.total_cashback);
        ordersSummary.totalGrossCommission += comm;
        if (r.status === 'PENDING') {
          ordersSummary.pendingCount = cnt;
          ordersSummary.pendingCashback = cb;
        } else if (r.status === 'APPROVED') {
          ordersSummary.approvedCount = cnt;
          ordersSummary.approvedCashback = cb;
          ordersSummary.approvedCommission = comm;
          ordersSummary.ownerProfit = Math.max(0, Math.round((comm - cb) * 100) / 100);
        } else if (r.status === 'REJECTED') {
          ordersSummary.rejectedCount = cnt;
        }
      }

      const withdrawalsSummary = {
        requestedCount: 0,
        requestedAmount: 0,
        paidCount: 0,
        paidAmount: 0,
        cancelledCount: 0,
      };
      for (const r of withdrawalsRes.rows) {
        const cnt = Number(r.cnt) || 0;
        const amt = parseDbMoney(r.total_amount);
        if (r.status === 'REQUESTED') {
          withdrawalsSummary.requestedCount = cnt;
          withdrawalsSummary.requestedAmount = amt;
        } else if (r.status === 'PAID') {
          withdrawalsSummary.paidCount = cnt;
          withdrawalsSummary.paidAmount = amt;
        } else if (r.status === 'CANCELLED') {
          withdrawalsSummary.cancelledCount = cnt;
        }
      }

      const referralSummary = {
        pendingCount: 0,
        pendingAmount: 0,
        approvedCount: 0,
        approvedAmount: 0,
      };
      for (const r of referralsRes.rows) {
        const cnt = Number(r.cnt) || 0;
        const amt = parseDbMoney(r.total_amount);
        if (r.status === 'pending') {
          referralSummary.pendingCount = cnt;
          referralSummary.pendingAmount = amt;
        } else if (r.status === 'approved') {
          referralSummary.approvedCount = cnt;
          referralSummary.approvedAmount = amt;
        }
      }

      res.json({
        users: {
          totalUsers: Number(u?.total_users ?? 0),
          usersWithBank: Number(u?.users_with_bank ?? 0),
          usersWithPin: Number(u?.users_with_pin ?? 0),
          totalPendingBalance: parseDbMoney(u?.total_pending ?? 0),
          totalAvailableBalance: parseDbMoney(u?.total_available ?? 0),
          duplicateStkGroups: stkDupRes.rows.length,
          nameMismatchCount,
        },
        orders: ordersSummary,
        withdrawals: withdrawalsSummary,
        referrals: referralSummary,
      });
    })
  );

  router.get(
    '/api/admin/users',
    asyncHandler(async (req, res) => {
      const q = String(req.query.q ?? '').trim().toLowerCase();
      const result = await db.query<{
        id: number;
        email: string;
        phone: string | null;
        full_name: string | null;
        sub_id_code: string;
        referral_code: string | null;
        referred_by_user_id: number | null;
        pending_balance: string | number;
        available_balance: string | number;
        bank_info: BankInfo | null;
        pin_hash: string | null;
        created_at: Date;
        updated_at: Date;
      }>(`
        SELECT id, email, phone, full_name, sub_id_code, referral_code, referred_by_user_id,
               pending_balance, available_balance, bank_info, pin_hash, created_at, updated_at
        FROM users
        ORDER BY id DESC
      `);

      // Count STK occurrences across all users to flag duplicate bank accounts
      const stkCounts = new Map<string, number>();
      for (const row of result.rows) {
        const stk = String(row.bank_info?.accountNumber ?? '').replace(/\s+/g, '');
        if (stk) {
          stkCounts.set(stk, (stkCounts.get(stk) ?? 0) + 1);
        }
      }

      let items = result.rows.map((row) => {
        const stk = String(row.bank_info?.accountNumber ?? '').replace(/\s+/g, '');
        const stkCount = stk ? (stkCounts.get(stk) ?? 0) : 0;
        const nameMismatch =
          Boolean(row.full_name && row.bank_info?.accountHolder) &&
          normalizeVietnameseName(row.full_name!) !==
            normalizeVietnameseName(row.bank_info!.accountHolder);

        return {
          id: row.id,
          email: row.email,
          phone: row.phone ?? null,
          fullName: row.full_name ?? null,
          subIdCode: row.sub_id_code,
          referralCode: row.referral_code ?? null,
          referredByUserId: row.referred_by_user_id ?? null,
          pendingBalance: parseDbMoney(row.pending_balance),
          availableBalance: parseDbMoney(row.available_balance),
          bankInfo: row.bank_info ?? null,
          hasPin: Boolean(row.pin_hash),
          isDuplicateStk: stkCount > 1,
          stkDuplicateCount: stkCount,
          nameMismatch,
          createdAt: new Date(row.created_at),
          updatedAt: new Date(row.updated_at),
        };
      });

      if (q) {
        items = items.filter((u) => {
          const haystack = [
            String(u.id),
            u.fullName ?? '',
            u.email,
            u.phone ?? '',
            u.subIdCode,
            u.referralCode ?? '',
            u.bankInfo?.bankName ?? '',
            u.bankInfo?.accountNumber ?? '',
            u.bankInfo?.accountHolder ?? '',
          ]
            .join(' ')
            .toLowerCase();
          return haystack.includes(q);
        });
      }

      res.json({ items, total: items.length });
    })
  );

  router.post(
    '/api/admin/users/:id/adjust-balance',
    asyncHandler(async (req, res) => {
      const userId = parsePositiveIntParam(req.params.id, 'user id');
      const payload = adjustBalanceSchema.parse(req.body);

      const updated = await txRunner.withTransaction(async (client) => {
        const user = await userRepo.findByIdForUpdate(userId, client);
        if (!user) {
          const err = new Error('Không tìm thấy tài khoản người dùng.') as Error & {
            statusCode?: number;
          };
          err.statusCode = 404;
          throw err;
        }

        const nextPending = Math.round((user.pendingBalance + payload.pendingDelta) * 100) / 100;
        const nextAvailable =
          Math.round((user.availableBalance + payload.availableDelta) * 100) / 100;
        if (nextPending < 0 || nextAvailable < 0) {
          const err = new Error('Số dư sau điều chỉnh không được âm.') as Error & {
            statusCode?: number;
          };
          err.statusCode = 400;
          throw err;
        }

        const nextUser = await userRepo.adjustBalances(
          userId,
          { pendingDelta: payload.pendingDelta, availableDelta: payload.availableDelta },
          client
        );

        await auditLogRepo.log(
          {
            userId,
            action: 'BALANCE_ADJUSTED',
            actor: 'admin',
            details: {
              reason: payload.reason,
              pendingDelta: payload.pendingDelta,
              availableDelta: payload.availableDelta,
              before: {
                pendingBalance: user.pendingBalance,
                availableBalance: user.availableBalance,
              },
              after: {
                pendingBalance: nextUser.pendingBalance,
                availableBalance: nextUser.availableBalance,
              },
            },
          },
          client
        );

        return nextUser;
      });

      res.json(updated);
    })
  );

  router.get(
    '/api/admin/withdrawals',
    asyncHandler(async (req, res) => {
      const statusFilter = String(req.query.status ?? '').trim().toUpperCase();
      const params: unknown[] = [];
      let whereClause = '';
      if (['REQUESTED', 'PAID', 'CANCELLED'].includes(statusFilter)) {
        params.push(statusFilter);
        whereClause = 'WHERE w.status = $1';
      }

      const result = await db.query<{
        id: number;
        user_id: number;
        user_full_name: string | null;
        user_email: string;
        user_phone: string | null;
        amount: string | number;
        status: WithdrawalStatus;
        bank_info_snapshot: BankInfo | null;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT w.id, w.user_id, u.full_name AS user_full_name, u.email AS user_email, u.phone AS user_phone,
                w.amount, w.status, w.bank_info_snapshot, w.created_at, w.updated_at
         FROM withdrawals w
         JOIN users u ON u.id = w.user_id
         ${whereClause}
         ORDER BY w.created_at DESC
         LIMIT 100`,
        params
      );

      res.json({
        items: result.rows.map((r) => ({
          id: r.id,
          userId: r.user_id,
          userFullName: r.user_full_name ?? null,
          userEmail: r.user_email,
          userPhone: r.user_phone ?? null,
          amount: parseDbMoney(r.amount),
          status: r.status,
          bankInfoSnapshot: r.bank_info_snapshot ?? null,
          createdAt: new Date(r.created_at),
          updatedAt: new Date(r.updated_at),
        })),
      });
    })
  );

  router.get(
    '/api/admin/orders',
    asyncHandler(async (req, res) => {
      const statusFilter = String(req.query.status ?? '').trim().toUpperCase();
      const params: unknown[] = [];
      let whereClause = '';
      if (['PENDING', 'APPROVED', 'REJECTED'].includes(statusFilter)) {
        params.push(statusFilter);
        whereClause = 'WHERE o.status = $1';
      }

      const result = await db.query<{
        id: number;
        shopee_order_id: string;
        user_id: number;
        user_full_name: string | null;
        user_email: string;
        sub_id: string;
        order_amount: string | number;
        total_commission: string | number;
        user_cashback: string | number;
        status: OrderStatus;
        raw_status: string | null;
        updated_at: Date;
      }>(
        `SELECT o.id, o.shopee_order_id, o.user_id, u.full_name AS user_full_name, u.email AS user_email,
                o.sub_id, o.order_amount, o.total_commission, o.user_cashback, o.status, o.raw_status, o.updated_at
         FROM orders o
         JOIN users u ON u.id = o.user_id
         ${whereClause}
         ORDER BY o.updated_at DESC
         LIMIT 100`,
        params
      );

      res.json({
        items: result.rows.map((r) => ({
          id: r.id,
          shopeeOrderId: r.shopee_order_id,
          userId: r.user_id,
          userFullName: r.user_full_name ?? null,
          userEmail: r.user_email,
          subId: r.sub_id,
          orderAmount: parseDbMoney(r.order_amount),
          totalCommission: parseDbMoney(r.total_commission),
          userCashback: parseDbMoney(r.user_cashback),
          status: r.status,
          rawStatus: r.raw_status ?? null,
          updatedAt: new Date(r.updated_at),
        })),
      });
    })
  );

  router.get(
    '/api/admin/audit-logs',
    asyncHandler(async (_req, res) => {
      const items = await auditLogRepo.listRecent(100);
      res.json({ items });
    })
  );

  router.get(
    '/api/admin/users/:id/activity',
    asyncHandler(async (req, res) => {
      const userId = parsePositiveIntParam(req.params.id, 'user id');
      const user = await userRepo.findById(userId);
      if (!user) {
        res.status(404).json({ error: 'Không tìm thấy tài khoản người dùng.' });
        return;
      }

      const rawFrom = String(req.query.from ?? '').trim();
      const rawTo = String(req.query.to ?? '').trim();
      const fromDate = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom) ? `${rawFrom}T00:00:00.000+07:00` : null;
      const toDate = /^\d{4}-\d{2}-\d{2}$/.test(rawTo) ? `${rawTo}T23:59:59.999+07:00` : null;

      const orderParams: unknown[] = [userId];
      let orderDateFilter = '';
      if (fromDate) {
        orderParams.push(fromDate);
        orderDateFilter += ` AND updated_at >= $${orderParams.length}::timestamptz`;
      }
      if (toDate) {
        orderParams.push(toDate);
        orderDateFilter += ` AND updated_at <= $${orderParams.length}::timestamptz`;
      }

      const linkParams: unknown[] = [userId];
      let linkDateFilter = '';
      if (fromDate) {
        linkParams.push(fromDate);
        linkDateFilter += ` AND created_at >= $${linkParams.length}::timestamptz`;
      }
      if (toDate) {
        linkParams.push(toDate);
        linkDateFilter += ` AND created_at <= $${linkParams.length}::timestamptz`;
      }

      const [ordersRes, linksRes, withdrawalsRes] = await Promise.all([
        db.query<{
          id: number;
          shopee_order_id: string;
          sub_id: string;
          order_amount: string | number;
          total_commission: string | number;
          user_cashback: string | number;
          status: OrderStatus;
          raw_status: string | null;
          created_at: Date;
          updated_at: Date;
        }>(
          `SELECT id, shopee_order_id, sub_id, order_amount, total_commission, user_cashback,
                  status, raw_status, created_at, updated_at
           FROM orders
           WHERE user_id = $1 ${orderDateFilter}
           ORDER BY updated_at DESC
           LIMIT 200`,
          orderParams
        ),
        db.query<{
          id: number;
          original_url: string;
          short_aff_url: string;
          created_at: Date;
        }>(
          `SELECT id, original_url, short_aff_url, created_at
           FROM affiliate_links
           WHERE user_id = $1 ${linkDateFilter}
           ORDER BY created_at DESC
           LIMIT 200`,
          linkParams
        ),
        db.query<{
          id: number;
          amount: string | number;
          status: WithdrawalStatus;
          bank_info_snapshot: BankInfo | null;
          created_at: Date;
        }>(
          `SELECT id, amount, status, bank_info_snapshot, created_at
           FROM withdrawals
           WHERE user_id = $1 ${linkDateFilter}
           ORDER BY created_at DESC
           LIMIT 100`,
          linkParams
        ),
      ]);

      const orders = ordersRes.rows.map((r) => ({
        id: r.id,
        shopeeOrderId: r.shopee_order_id,
        subId: r.sub_id,
        orderAmount: parseDbMoney(r.order_amount),
        totalCommission: parseDbMoney(r.total_commission),
        userCashback: parseDbMoney(r.user_cashback),
        status: r.status,
        rawStatus: r.raw_status ?? null,
        createdAt: new Date(r.created_at),
        updatedAt: new Date(r.updated_at),
      }));

      const links = linksRes.rows.map((r) => ({
        id: r.id,
        originalUrl: r.original_url,
        shortAffUrl: r.short_aff_url,
        createdAt: new Date(r.created_at),
      }));

      const withdrawals = withdrawalsRes.rows.map((r) => ({
        id: r.id,
        amount: parseDbMoney(r.amount),
        status: r.status,
        bankInfoSnapshot: r.bank_info_snapshot ?? null,
        createdAt: new Date(r.created_at),
      }));

      const totalOrderAmount = orders.reduce((s, o) => s + o.orderAmount, 0);
      const totalCommission = orders.reduce((s, o) => s + o.totalCommission, 0);
      const totalUserCashback = orders.reduce((s, o) => s + o.userCashback, 0);

      res.json({
        user,
        filters: { from: rawFrom || null, to: rawTo || null },
        summary: {
          orderCount: orders.length,
          linkCount: links.length,
          withdrawalCount: withdrawals.length,
          totalOrderAmount,
          totalCommission,
          totalUserCashback,
          totalOwnerProfit: Math.max(0, Math.round((totalCommission - totalUserCashback) * 100) / 100),
        },
        orders,
        links,
        withdrawals,
      });
    })
  );

  router.post(
    '/api/admin/users/:id/reset-pin',
    asyncHandler(async (req, res) => {
      const userId = parsePositiveIntParam(req.params.id, 'user id');
      const result = await db.query<{ id: number; email: string }>(
        `UPDATE users SET pin_hash = NULL, updated_at = NOW() WHERE id = $1 RETURNING id, email`,
        [userId]
      );
      if (result.rows.length === 0) {
        res.status(404).json({ error: 'Không tìm thấy tài khoản người dùng.' });
        return;
      }
      await auditLogRepo
        .log({
          userId,
          action: 'PIN_RESET_BY_ADMIN',
          actor: 'admin',
          details: { email: result.rows[0]?.email },
        })
        .catch(() => {});
      res.json({ ok: true, message: 'Đã xóa mã PIN cũ. Khách có thể tự tạo PIN 6 số mới.' });
    })
  );

  router.post(
    '/api/admin/users/:id/reset-password',
    asyncHandler(async (req, res) => {
      const userId = parsePositiveIntParam(req.params.id, 'user id');
      const body = z
        .object({
          newPassword: z
            .string()
            .min(6, 'Mật khẩu mới phải có ít nhất 6 ký tự.')
            .max(100, 'Mật khẩu mới tối đa 100 ký tự.'),
        })
        .parse(req.body);

      const passwordHash = hashPin(body.newPassword);
      const result = await db.query<{ id: number; email: string }>(
        `UPDATE users SET password_hash = $2, updated_at = NOW() WHERE id = $1 RETURNING id, email`,
        [userId, passwordHash]
      );
      if (result.rows.length === 0) {
        res.status(404).json({ error: 'Không tìm thấy tài khoản người dùng.' });
        return;
      }
      await auditLogRepo
        .log({
          userId,
          action: 'PASSWORD_RESET_BY_ADMIN',
          actor: 'admin',
          details: { email: result.rows[0]?.email },
        })
        .catch(() => {});
      res.json({ ok: true, message: 'Đã đặt lại mật khẩu mới cho khách.' });
    })
  );

  return router;
}
