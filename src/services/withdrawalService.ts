import { createTransactionRunner, type TransactionRunner } from '../db/pool.js';
import { UserRepository } from '../db/repositories/userRepository.js';
import { WithdrawalRepository } from '../db/repositories/withdrawalRepository.js';
import { roundMoney, type WithdrawalRecord } from '../db/types.js';

export class WithdrawalError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400
  ) {
    super(message);
    this.name = 'WithdrawalError';
  }
}

export class WithdrawalService {
  constructor(
    private readonly txRunner: TransactionRunner = createTransactionRunner(),
    private readonly userRepo: UserRepository = new UserRepository(),
    private readonly withdrawalRepo: WithdrawalRepository = new WithdrawalRepository()
  ) {}

  async requestWithdrawal(userId: number, rawAmount: number): Promise<WithdrawalRecord> {
    const amount = roundMoney(rawAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new WithdrawalError('Withdrawal amount must be greater than 0', 400);
    }
    if (amount < 50_000) {
      throw new WithdrawalError('Minimum withdrawal amount is 50000 VND', 400);
    }

    return this.txRunner.withTransaction(async (client) => {
      const user = await this.userRepo.findByIdForUpdate(userId, client);
      if (!user) {
        throw new WithdrawalError(`User ${userId} not found`, 404);
      }

      if (!user.bankInfo) {
        throw new WithdrawalError('Bank info must be configured before requesting withdrawal', 400);
      }

      if (user.availableBalance < amount) {
        throw new WithdrawalError(
          `Insufficient available balance (${user.availableBalance}) for withdrawal (${amount})`,
          400
        );
      }

      await this.userRepo.adjustBalances(
        user.id,
        { pendingDelta: 0, availableDelta: -amount },
        client
      );

      return this.withdrawalRepo.create(
        {
          userId: user.id,
          amount,
          status: 'REQUESTED',
          bankInfoSnapshot: user.bankInfo,
        },
        client
      );
    });
  }

  async transitionStatus(
    withdrawalId: number,
    targetStatus: 'PAID' | 'CANCELLED'
  ): Promise<WithdrawalRecord> {
    return this.txRunner.withTransaction(async (client) => {
      const withdrawal = await this.withdrawalRepo.findByIdForUpdate(withdrawalId, client);
      if (!withdrawal) {
        throw new WithdrawalError(`Withdrawal ${withdrawalId} not found`, 404);
      }

      if (withdrawal.status !== 'REQUESTED') {
        throw new WithdrawalError(
          `Withdrawal ${withdrawalId} is already ${withdrawal.status} and cannot transition to ${targetStatus}`,
          409
        );
      }

      if (targetStatus === 'CANCELLED') {
        const user = await this.userRepo.findByIdForUpdate(withdrawal.userId, client);
        if (!user) {
          throw new WithdrawalError(`User ${withdrawal.userId} not found`, 404);
        }
        await this.userRepo.adjustBalances(
          user.id,
          { pendingDelta: 0, availableDelta: withdrawal.amount },
          client
        );
      }

      return this.withdrawalRepo.updateStatus(withdrawal.id, targetStatus, client);
    });
  }
}
