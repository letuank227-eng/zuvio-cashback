import { describe, expect, it } from 'vitest';
import type { QueryResult, QueryResultRow } from 'pg';
import type { DbClient, TransactionRunner } from '../src/db/pool.js';
import type { UserRepository } from '../src/db/repositories/userRepository.js';
import type { WithdrawalRepository } from '../src/db/repositories/withdrawalRepository.js';
import type { BankInfo, UserRecord, WithdrawalRecord, WithdrawalStatus } from '../src/db/types.js';
import { WithdrawalError, WithdrawalService } from '../src/services/withdrawalService.js';

describe('WithdrawalService', () => {
  function setup(initialBalance = 100_000, hasBank = true) {
    const user: UserRecord = {
      id: 1,
      email: 'user@example.com',
      subIdCode: 'u1001',
      pendingBalance: 50_000,
      availableBalance: initialBalance,
      bankInfo: hasBank
        ? {
            bankName: 'Vietcombank',
            accountNumber: '0123456789',
            accountHolder: 'NGUYEN VAN A',
          }
        : null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const withdrawals = new Map<number, WithdrawalRecord>();
    let nextId = 1;

    const dummyClient: DbClient = {
      async query<T extends QueryResultRow = QueryResultRow>(): Promise<QueryResult<T>> {
        throw new Error('Unexpected raw query');
      },
    };

    const txRunner: TransactionRunner = {
      async withTransaction<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
        return fn(dummyClient);
      },
    };

    const userRepo = {
      async findByIdForUpdate(id: number): Promise<UserRecord | null> {
        return id === user.id ? { ...user } : null;
      },
      async adjustBalances(
        id: number,
        deltas: { pendingDelta: number; availableDelta: number }
      ): Promise<UserRecord> {
        if (id !== user.id) throw new Error('Not found');
        user.pendingBalance += deltas.pendingDelta;
        user.availableBalance += deltas.availableDelta;
        return { ...user };
      },
    } as unknown as UserRepository;

    const withdrawalRepo = {
      async create(input: {
        userId: number;
        amount: number;
        status?: WithdrawalStatus;
        bankInfoSnapshot: BankInfo | null;
      }): Promise<WithdrawalRecord> {
        const record: WithdrawalRecord = {
          id: nextId++,
          userId: input.userId,
          amount: input.amount,
          status: input.status ?? 'REQUESTED',
          bankInfoSnapshot: input.bankInfoSnapshot,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        withdrawals.set(record.id, record);
        return { ...record };
      },
      async findByIdForUpdate(id: number): Promise<WithdrawalRecord | null> {
        const found = withdrawals.get(id);
        return found ? { ...found } : null;
      },
      async updateStatus(id: number, status: WithdrawalStatus): Promise<WithdrawalRecord> {
        const found = withdrawals.get(id);
        if (!found) throw new Error('Not found');
        found.status = status;
        found.updatedAt = new Date();
        return { ...found };
      },
    } as unknown as WithdrawalRepository;

    const service = new WithdrawalService(txRunner, userRepo, withdrawalRepo);
    return { user, withdrawals, service };
  }

  it('deducts available_balance on request and refunds on CANCELLED', async () => {
    const { user, service } = setup(100_000, true);

    const w = await service.requestWithdrawal(1, 60_000);
    expect(w.status).toBe('REQUESTED');
    expect(w.amount).toBe(60_000);
    expect(user.availableBalance).toBe(40_000);

    const cancelled = await service.transitionStatus(w.id, 'CANCELLED');
    expect(cancelled.status).toBe('CANCELLED');
    expect(user.availableBalance).toBe(100_000);

    await expect(service.transitionStatus(w.id, 'PAID')).rejects.toThrow(WithdrawalError);
  });

  it('rejects withdrawal exceeding available_balance or missing bank info', async () => {
    const lowBalance = setup(20_000, true);
    await expect(lowBalance.service.requestWithdrawal(1, 50_000)).rejects.toThrow(
      /Insufficient available balance/
    );

    const noBank = setup(100_000, false);
    await expect(noBank.service.requestWithdrawal(1, 50_000)).rejects.toThrow(/Bank info/);
  });
});
