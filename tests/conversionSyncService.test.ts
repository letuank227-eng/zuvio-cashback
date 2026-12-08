import { describe, expect, it } from 'vitest';
import type { QueryResult, QueryResultRow } from 'pg';
import type { DbClient, TransactionRunner } from '../src/db/pool.js';
import { OrderRepository } from '../src/db/repositories/orderRepository.js';
import { UserRepository } from '../src/db/repositories/userRepository.js';
import type { OrderRecord, UserRecord } from '../src/db/types.js';
import { ConversionSyncService } from '../src/services/conversionSyncService.js';

interface InMemoryState {
  users: Map<number, UserRecord>;
  orders: Map<string, OrderRecord>;
  nextOrderId: number;
}

function createFakeDb(state: InMemoryState): {
  txRunner: TransactionRunner;
  userRepo: UserRepository;
  orderRepo: OrderRepository;
} {
  let activeState = state;

  const client: DbClient = {
    async query<T extends QueryResultRow = QueryResultRow>(): Promise<QueryResult<T>> {
      throw new Error('Raw SQL query not expected when repository methods are mocked');
    },
  };

  const cloneState = (src: InMemoryState): InMemoryState => ({
    users: new Map(Array.from(src.users.entries()).map(([k, v]) => [k, { ...v }])),
    orders: new Map(Array.from(src.orders.entries()).map(([k, v]) => [k, { ...v }])),
    nextOrderId: src.nextOrderId,
  });

  const txRunner: TransactionRunner = {
    async withTransaction<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
      const snapshot = cloneState(activeState);
      try {
        const result = await fn(client);
        return result;
      } catch (err) {
        activeState.users = snapshot.users;
        activeState.orders = snapshot.orders;
        activeState.nextOrderId = snapshot.nextOrderId;
        throw err;
      }
    },
  };

  const userRepo = {
    async findBySubIdCodeForUpdate(subIdCode: string): Promise<UserRecord | null> {
      for (const user of activeState.users.values()) {
        if (user.subIdCode === subIdCode) return { ...user };
      }
      return null;
    },
    async adjustBalances(
      userId: number,
      deltas: { pendingDelta: number; availableDelta: number }
    ): Promise<UserRecord> {
      const user = activeState.users.get(userId);
      if (!user) throw new Error(`User ${userId} not found`);
      const nextPending = Math.round((user.pendingBalance + deltas.pendingDelta) * 100) / 100;
      const nextAvailable =
        Math.round((user.availableBalance + deltas.availableDelta) * 100) / 100;
      if (nextPending < 0 || nextAvailable < 0) {
        throw new Error('CHECK constraint violation: balance cannot be negative');
      }
      user.pendingBalance = nextPending;
      user.availableBalance = nextAvailable;
      return { ...user };
    },
    async approveReferralRewardForReferee(refereeId: number): Promise<boolean> {
      const referee = activeState.users.get(refereeId);
      if (!referee?.referredByUserId) return false;
      const referrer = activeState.users.get(referee.referredByUserId);
      if (!referrer || referrer.pendingBalance < 5000) return false;
      referrer.pendingBalance = Math.round((referrer.pendingBalance - 5000) * 100) / 100;
      referrer.availableBalance = Math.round((referrer.availableBalance + 5000) * 100) / 100;
      return true;
    },
  } as unknown as UserRepository;

  const orderRepo = {
    async findByShopeeOrderIdForUpdate(shopeeOrderId: string): Promise<OrderRecord | null> {
      const found = activeState.orders.get(shopeeOrderId);
      return found ? { ...found } : null;
    },
    async insertOrder(input: {
      shopeeOrderId: string;
      userId: number;
      subId: string;
      orderAmount: number;
      totalCommission: number;
      userCashback: number;
      status: 'PENDING' | 'APPROVED' | 'REJECTED';
      rawStatus: string | null;
    }): Promise<OrderRecord> {
      if (activeState.orders.has(input.shopeeOrderId)) {
        const err = new Error('duplicate key value violates unique constraint') as Error & {
          code: string;
        };
        err.code = '23505';
        throw err;
      }
      const record: OrderRecord = {
        id: activeState.nextOrderId++,
        shopeeOrderId: input.shopeeOrderId,
        userId: input.userId,
        subId: input.subId,
        orderAmount: input.orderAmount,
        totalCommission: input.totalCommission,
        userCashback: input.userCashback,
        status: input.status,
        rawStatus: input.rawStatus,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      activeState.orders.set(input.shopeeOrderId, record);
      return { ...record };
    },
    async updateOrder(input: {
      id: number;
      orderAmount: number;
      totalCommission: number;
      userCashback: number;
      status: 'PENDING' | 'APPROVED' | 'REJECTED';
      rawStatus: string | null;
    }): Promise<OrderRecord> {
      for (const order of activeState.orders.values()) {
        if (order.id === input.id) {
          order.orderAmount = input.orderAmount;
          order.totalCommission = input.totalCommission;
          order.userCashback = input.userCashback;
          order.status = input.status;
          order.rawStatus = input.rawStatus;
          order.updatedAt = new Date();
          return { ...order };
        }
      }
      throw new Error(`Order ${input.id} not found`);
    },
  } as unknown as OrderRepository;

  return { txRunner, userRepo, orderRepo };
}

describe('ConversionSyncService', () => {
  function setup() {
    const state: InMemoryState = {
      users: new Map([
        [
          1,
          {
            id: 1,
            email: 'alice@example.com',
            subIdCode: 'u1001',
            pendingBalance: 0,
            availableBalance: 0,
            bankInfo: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
      ]),
      orders: new Map(),
      nextOrderId: 1,
    };

    const { txRunner, userRepo, orderRepo } = createFakeDb(state);
    const service = new ConversionSyncService(txRunner, userRepo, orderRepo, 0.7);
    return { state, service };
  }

  it('credits 70% cashback to pending_balance on new PENDING order and prevents duplicates', async () => {
    const { state, service } = setup();

    const first = await service.syncConversions([
      {
        shopeeOrderId: 'ORD-001',
        subId1: 'u1001',
        orderAmount: 500000,
        totalCommission: 10000,
        status: 'PENDING',
        rawStatus: 'Đang chờ xử lý',
      },
    ]);

    expect(first).toMatchObject({ inserted: 1, updated: 0, unchanged: 0, unmatchedSubIds: 0 });
    expect(state.users.get(1)?.pendingBalance).toBe(7000);
    expect(state.users.get(1)?.availableBalance).toBe(0);

    // Second run with exact same order must be idempotent
    const second = await service.syncConversions([
      {
        shopeeOrderId: 'ORD-001',
        subId1: 'u1001',
        orderAmount: 500000,
        totalCommission: 10000,
        status: 'PENDING',
        rawStatus: 'Đang chờ xử lý',
      },
    ]);

    expect(second).toMatchObject({ inserted: 0, updated: 0, unchanged: 1 });
    expect(state.users.get(1)?.pendingBalance).toBe(7000);
  });

  it('moves cashback from pending_balance to available_balance on APPROVED and prevents repeat credit', async () => {
    const { state, service } = setup();

    await service.syncConversions([
      {
        shopeeOrderId: 'ORD-002',
        subId1: 'u1001',
        orderAmount: 200000,
        totalCommission: 20000,
        status: 'PENDING',
        rawStatus: 'Pending',
      },
    ]);
    expect(state.users.get(1)?.pendingBalance).toBe(14000);

    const approval = await service.syncConversions([
      {
        shopeeOrderId: 'ORD-002',
        subId1: 'u1001',
        orderAmount: 200000,
        totalCommission: 20000,
        status: 'APPROVED',
        rawStatus: 'Đã duyệt',
      },
    ]);

    expect(approval).toMatchObject({ updated: 1 });
    expect(state.users.get(1)?.pendingBalance).toBe(0);
    expect(state.users.get(1)?.availableBalance).toBe(14000);

    // Repeat sync of already APPROVED order must do nothing
    const repeat = await service.syncConversions([
      {
        shopeeOrderId: 'ORD-002',
        subId1: 'u1001',
        orderAmount: 200000,
        totalCommission: 20000,
        status: 'APPROVED',
        rawStatus: 'Đã duyệt',
      },
    ]);
    expect(repeat).toMatchObject({ unchanged: 1 });
    expect(state.users.get(1)?.availableBalance).toBe(14000);
  });

  it('subtracts pending_balance when a PENDING order transitions to REJECTED', async () => {
    const { state, service } = setup();

    await service.syncConversions([
      {
        shopeeOrderId: 'ORD-003',
        subId1: 'u1001',
        orderAmount: 300000,
        totalCommission: 10000,
        status: 'PENDING',
        rawStatus: 'Pending',
      },
    ]);
    expect(state.users.get(1)?.pendingBalance).toBe(7000);

    const rejection = await service.syncConversions([
      {
        shopeeOrderId: 'ORD-003',
        subId1: 'u1001',
        orderAmount: 300000,
        totalCommission: 10000,
        status: 'REJECTED',
        rawStatus: 'Đã hủy',
      },
    ]);

    expect(rejection).toMatchObject({ updated: 1 });
    expect(state.users.get(1)?.pendingBalance).toBe(0);
    expect(state.users.get(1)?.availableBalance).toBe(0);
  });

  it('handles unmatched Sub_id1 safely without failing the batch', async () => {
    const { state, service } = setup();

    const summary = await service.syncConversions([
      {
        shopeeOrderId: 'ORD-UNKNOWN',
        subId1: 'u9999',
        orderAmount: 100000,
        totalCommission: 5000,
        status: 'PENDING',
        rawStatus: 'Pending',
      },
      {
        shopeeOrderId: 'ORD-DIRECT-APPROVED',
        subId1: 'u1001',
        orderAmount: 100000,
        totalCommission: 10000,
        status: 'APPROVED',
        rawStatus: 'Approved',
      },
    ]);

    expect(summary.unmatchedSubIds).toBe(1);
    expect(summary.inserted).toBe(1);
    expect(state.users.get(1)?.availableBalance).toBe(7000);
    expect(state.users.get(1)?.pendingBalance).toBe(0);
  });

  it('keeps 5,000 VND referral reward pending until referee has an approved order', async () => {
    const { state, service } = setup();
    const referrer = state.users.get(1)!;
    referrer.pendingBalance = 5000;
    state.users.set(2, {
      id: 2,
      email: 'friend@example.com',
      subIdCode: 'u1002',
      referredByUserId: 1,
      pendingBalance: 0,
      availableBalance: 0,
      bankInfo: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Referee has only a PENDING order -> referrer's 5,000 stays pending
    await service.syncConversions([
      {
        shopeeOrderId: 'ORD-REF-1',
        subId1: 'u1002',
        orderAmount: 100000,
        totalCommission: 10000,
        status: 'PENDING',
        rawStatus: 'Pending',
      },
    ]);
    expect(state.users.get(1)?.pendingBalance).toBe(5000);
    expect(state.users.get(1)?.availableBalance).toBe(0);

    // Referee's order is APPROVED -> 5,000 moves to referrer's availableBalance
    await service.syncConversions([
      {
        shopeeOrderId: 'ORD-REF-1',
        subId1: 'u1002',
        orderAmount: 100000,
        totalCommission: 10000,
        status: 'APPROVED',
        rawStatus: 'Approved',
      },
    ]);
    expect(state.users.get(1)?.pendingBalance).toBe(0);
    expect(state.users.get(1)?.availableBalance).toBe(5000);
    expect(state.users.get(2)?.availableBalance).toBe(7000);
  });
});
