import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DbClient } from '../src/db/pool.js';
import type { AffiliateLinkRepository } from '../src/db/repositories/affiliateLinkRepository.js';
import type { OrderRepository } from '../src/db/repositories/orderRepository.js';
import { createOrderRoutes } from '../src/routes/orderRoutes.js';
import express from 'express';

describe('Order tracking & wallet history routes', () => {
  let baseUrl = '';
  let closeServer: () => Promise<void>;

  const syncNowMock = vi.fn(async () => ({
    synced: true,
    syncedAt: '2026-12-10T03:00:00.000Z',
    summary: {
      totalParsed: 1,
      aggregatedOrders: 1,
      inserted: 1,
      updated: 0,
      unchanged: 0,
      unmatchedSubIds: 0,
      errors: [],
    },
  }));

  const fakeOrderRepo = {
    async listByUserId() {
      return [
        {
          id: 1,
          shopeeOrderId: 'ORD-100',
          userId: 1,
          subId: 'u1001',
          orderAmount: 250000,
          totalCommission: 25000,
          userCashback: 20000,
          status: 'PENDING' as const,
          rawStatus: 'pending:1',
          createdAt: new Date('2026-12-10T02:00:00.000Z'),
          updatedAt: new Date('2026-12-10T02:05:00.000Z'),
        },
      ];
    },
    async getSummaryByUserId() {
      return {
        totalOrders: 3,
        totalOrderAmount: 850000,
        totalCommission: 75000,
        totalCashback: 60000,
        pendingCount: 1,
        pendingCashback: 20000,
        approvedCount: 1,
        approvedCashback: 30000,
        rejectedCount: 1,
        rejectedCashback: 10000,
      };
    },
  } as unknown as OrderRepository;

  const fakeLinkRepo = {
    async getClickCountByUserId() {
      return 12;
    },
  } as unknown as AffiliateLinkRepository;

  const fakeDb = {
    async query(sql: string) {
      if (sql.includes('FROM orders')) {
        return {
          rows: [
            {
              id: 2,
              shopee_order_id: 'ORD-200',
              order_amount: '300000.00',
              user_cashback: '30000.00',
              updated_at: new Date('2026-12-09T10:00:00.000Z'),
            },
          ],
        };
      }
      if (sql.includes('FROM withdrawals')) {
        return {
          rows: [
            {
              id: 5,
              amount: '50000.00',
              status: 'REQUESTED',
              bank_info_snapshot: { bankName: 'MB Bank', accountNumber: '09991105' },
              created_at: new Date('2026-12-09T12:00:00.000Z'),
            },
            {
              id: 3,
              amount: '50000.00',
              status: 'PAID',
              bank_info_snapshot: { bankName: 'MB Bank', accountNumber: '09991105' },
              created_at: new Date('2026-12-08T12:00:00.000Z'),
            },
          ],
        };
      }
      if (sql.includes('FROM referral_rewards')) {
        return {
          rows: [
            {
              id: 9,
              amount: '5000.00',
              approved_at: new Date('2026-12-09T11:00:00.000Z'),
              updated_at: new Date('2026-12-09T11:00:00.000Z'),
            },
          ],
        };
      }
      return { rows: [] };
    },
  } as unknown as DbClient;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use(
      createOrderRoutes({
        orderRepo: fakeOrderRepo,
        linkRepo: fakeLinkRepo,
        db: fakeDb,
        syncNow: syncNowMock,
      })
    );
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    closeServer = () => new Promise((resolve) => server.close(() => resolve()));
  });

  afterAll(async () => {
    await closeServer();
  });

  it('triggers immediate AT sync when ?sync=1 and returns clickCount + full tracking summary', async () => {
    const res = await fetch(`${baseUrl}/api/users/1/orders?sync=1`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      clickCount: number;
      summary: { totalOrders: number; totalOrderAmount: number; totalCashback: number };
      sync: { synced: boolean; summary?: { inserted: number } };
    };
    expect(syncNowMock).toHaveBeenCalledWith({ force: false, lookbackDays: 2 });
    expect(body.clickCount).toBe(12);
    expect(body.summary.totalOrders).toBe(3);
    expect(body.summary.totalOrderAmount).toBe(850000);
    expect(body.summary.totalCashback).toBe(60000);
    expect(body.sync.synced).toBe(true);
    expect(body.sync.summary?.inserted).toBe(1);
  });

  it('supports manual force sync via POST /api/users/:id/orders/sync', async () => {
    const res = await fetch(`${baseUrl}/api/users/1/orders/sync`, { method: 'POST' });
    expect(res.status).toBe(200);
    expect(syncNowMock).toHaveBeenCalledWith({ force: true, lookbackDays: 7 });
  });

  it('returns merged deposit and withdrawal items for wallet-history', async () => {
    const res = await fetch(`${baseUrl}/api/users/1/wallet-history?type=all`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      items: Array<{ id: string; type: string; amount: number }>;
      summary: {
        totalDeposited: number;
        depositCount: number;
        totalWithdrawn: number;
        withdrawnCount: number;
        pendingWithdrawAmount: number;
        pendingWithdrawCount: number;
      };
    };
    expect(body.items.map((i) => i.id)).toEqual(['wd-5', 'ref-9', 'order-2', 'wd-3']);
    expect(body.summary).toEqual({
      totalDeposited: 35000,
      depositCount: 2,
      totalWithdrawn: 50000,
      withdrawnCount: 1,
      pendingWithdrawAmount: 50000,
      pendingWithdrawCount: 1,
    });
  });

  it('filters wallet-history by type=deposit', async () => {
    const res = await fetch(`${baseUrl}/api/users/1/wallet-history?type=deposit`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      items: Array<{ type: string }>;
    };
    expect(body.items).toHaveLength(2);
    expect(body.items.every((i) => i.type === 'deposit')).toBe(true);
  });
});
