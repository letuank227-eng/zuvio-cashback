import { Router } from 'express';
import { z } from 'zod';
import { getPool, type DbClient } from '../db/pool.js';
import { AffiliateLinkRepository } from '../db/repositories/affiliateLinkRepository.js';
import { OrderRepository } from '../db/repositories/orderRepository.js';
import { parseDbMoney, type WithdrawalStatus } from '../db/types.js';
import {
  triggerImmediateAccesstradeSync,
  type ImmediateSyncResult,
} from '../services/immediateSyncService.js';
import { asyncHandler, parsePositiveIntParam } from './middleware.js';

const orderStatusQuerySchema = z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional();
const walletHistoryTypeSchema = z.enum(['all', 'deposit', 'withdraw']).default('all');

export interface WalletHistoryItem {
  id: string;
  type: 'deposit' | 'withdraw';
  source: 'order_cashback' | 'referral_reward' | 'withdrawal';
  title: string;
  subtitle: string;
  amount: number;
  status: string;
  createdAt: string;
}

export function createOrderRoutes(
  deps: {
    orderRepo?: OrderRepository;
    linkRepo?: AffiliateLinkRepository;
    db?: DbClient;
    syncNow?: (opts?: { force?: boolean; lookbackDays?: number }) => Promise<ImmediateSyncResult>;
  } = {}
): Router {
  const router = Router();
  const orderRepo = deps.orderRepo ?? new OrderRepository();
  const linkRepo = deps.linkRepo ?? (deps.orderRepo ? null : new AffiliateLinkRepository());
  const db = deps.db ?? (deps.orderRepo ? null : getPool());
  const syncNow =
    deps.syncNow ??
    (deps.orderRepo
      ? async () => ({
          synced: false,
          reason: 'mocked',
          syncedAt: new Date().toISOString(),
        })
      : triggerImmediateAccesstradeSync);

  router.get(
    '/api/users/:id/orders',
    asyncHandler(async (req, res) => {
      const userId = parsePositiveIntParam(req.params.id, 'user id');
      const status = orderStatusQuerySchema.parse(req.query.status);
      const limit = Math.min(Math.max(Number(req.query.limit ?? 50), 1), 100);
      const offset = Math.max(Number(req.query.offset ?? 0), 0);
      const shouldSync = req.query.sync === '1' || req.query.sync === 'true';

      let sync: ImmediateSyncResult | null = null;
      if (shouldSync) {
        sync = await syncNow({ force: false, lookbackDays: 2 }).catch((err) => ({
          synced: false,
          reason: 'error',
          syncedAt: new Date().toISOString(),
          error: err instanceof Error ? err.message : String(err),
        }));
      }

      const [orders, summary, clickCount] = await Promise.all([
        orderRepo.listByUserId(userId, { status, limit, offset }),
        orderRepo.getSummaryByUserId?.(userId) ??
          Promise.resolve({
            totalOrders: 0,
            totalOrderAmount: 0,
            totalCommission: 0,
            totalCashback: 0,
            pendingCount: 0,
            pendingCashback: 0,
            approvedCount: 0,
            approvedCashback: 0,
            rejectedCount: 0,
            rejectedCashback: 0,
          }),
        linkRepo?.getClickCountByUserId?.(userId).catch(() => 0) ?? Promise.resolve(0),
      ]);

      res.json({ items: orders, summary, clickCount, limit, offset, sync });
    })
  );

  router.post(
    '/api/users/:id/orders/sync',
    asyncHandler(async (req, res) => {
      const userId = parsePositiveIntParam(req.params.id, 'user id');
      const status = orderStatusQuerySchema.parse(req.query.status);

      const sync = await syncNow({ force: true, lookbackDays: 7 });

      const [orders, summary, clickCount] = await Promise.all([
        orderRepo.listByUserId(userId, { status, limit: 50, offset: 0 }),
        orderRepo.getSummaryByUserId(userId),
        linkRepo?.getClickCountByUserId?.(userId).catch(() => 0) ?? Promise.resolve(0),
      ]);

      res.json({ items: orders, summary, clickCount, sync });
    })
  );

  router.get(
    '/api/users/:id/wallet-history',
    asyncHandler(async (req, res) => {
      const userId = parsePositiveIntParam(req.params.id, 'user id');
      const filterType = walletHistoryTypeSchema.parse(req.query.type);
      const limit = Math.min(Math.max(Number(req.query.limit ?? 50), 1), 100);

      if (!db) {
        res.json({
          items: [],
          summary: {
            totalDeposited: 0,
            depositCount: 0,
            totalWithdrawn: 0,
            withdrawnCount: 0,
            pendingWithdrawAmount: 0,
            pendingWithdrawCount: 0,
          },
        });
        return;
      }

      const [ordersRes, withdrawalsRes, referralsRes] = await Promise.all([
        db.query<{
          id: number;
          shopee_order_id: string;
          order_amount: string | number;
          user_cashback: string | number;
          updated_at: Date;
        }>(
          `SELECT id, shopee_order_id, order_amount, user_cashback, updated_at
           FROM orders
           WHERE user_id = $1 AND status = 'APPROVED' AND user_cashback > 0
           ORDER BY updated_at DESC
           LIMIT 100`,
          [userId]
        ),
        db.query<{
          id: number;
          amount: string | number;
          status: WithdrawalStatus;
          bank_info_snapshot: { bankName?: string; accountNumber?: string } | null;
          created_at: Date;
        }>(
          `SELECT id, amount, status, bank_info_snapshot, created_at
           FROM withdrawals
           WHERE user_id = $1
           ORDER BY created_at DESC
           LIMIT 100`,
          [userId]
        ),
        db
          .query<{
            id: number;
            amount: string | number;
            approved_at: Date | null;
            updated_at: Date;
          }>(
            `SELECT id, amount, approved_at, updated_at
             FROM referral_rewards
             WHERE referrer_id = $1 AND status = 'approved' AND amount > 0
             ORDER BY COALESCE(approved_at, updated_at) DESC
             LIMIT 100`,
            [userId]
          )
          .catch(() => ({ rows: [] })),
      ]);

      const deposits: WalletHistoryItem[] = [
        ...ordersRes.rows.map((row) => ({
          id: `order-${row.id}`,
          type: 'deposit' as const,
          source: 'order_cashback' as const,
          title: `Hoàn tiền đơn #${row.shopee_order_id}`,
          subtitle: `Giá trị đơn ${Math.round(parseDbMoney(row.order_amount)).toLocaleString('vi-VN')} ₫ · Cộng vào ví khả dụng`,
          amount: parseDbMoney(row.user_cashback),
          status: 'CREDITED',
          createdAt: new Date(row.updated_at).toISOString(),
        })),
        ...referralsRes.rows.map((row) => ({
          id: `ref-${row.id}`,
          type: 'deposit' as const,
          source: 'referral_reward' as const,
          title: `Thưởng giới thiệu bạn bè #${row.id}`,
          subtitle: 'Cộng vào ví khả dụng khi bạn bè có đơn hợp lệ',
          amount: parseDbMoney(row.amount),
          status: 'CREDITED',
          createdAt: new Date(row.approved_at ?? row.updated_at).toISOString(),
        })),
      ];

      const withdrawals: WalletHistoryItem[] = withdrawalsRes.rows.map((w) => {
        const bank = w.bank_info_snapshot?.bankName
          ? `${w.bank_info_snapshot.bankName} •••• ${String(w.bank_info_snapshot.accountNumber || '').slice(-4)}`
          : 'Ngân hàng đã liên kết';
        return {
          id: `wd-${w.id}`,
          type: 'withdraw' as const,
          source: 'withdrawal' as const,
          title: `Lệnh rút #${w.id}`,
          subtitle: bank,
          amount: parseDbMoney(w.amount),
          status: w.status,
          createdAt: new Date(w.created_at).toISOString(),
        };
      });

      const totalDeposited = deposits.reduce((sum, item) => sum + item.amount, 0);
      const depositCount = deposits.length;

      let totalWithdrawn = 0;
      let withdrawnCount = 0;
      let pendingWithdrawAmount = 0;
      let pendingWithdrawCount = 0;
      for (const w of withdrawals) {
        if (w.status === 'PAID') {
          totalWithdrawn += w.amount;
          withdrawnCount += 1;
        } else if (w.status === 'REQUESTED') {
          pendingWithdrawAmount += w.amount;
          pendingWithdrawCount += 1;
        }
      }

      let combined: WalletHistoryItem[];
      if (filterType === 'deposit') {
        combined = deposits;
      } else if (filterType === 'withdraw') {
        combined = withdrawals;
      } else {
        combined = [...deposits, ...withdrawals];
      }

      combined.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      res.json({
        items: combined.slice(0, limit),
        summary: {
          totalDeposited,
          depositCount,
          totalWithdrawn,
          withdrawnCount,
          pendingWithdrawAmount,
          pendingWithdrawCount,
        },
      });
    })
  );

  return router;
}
