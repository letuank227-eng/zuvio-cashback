import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { createTransactionRunner, type TransactionRunner } from '../db/pool.js';
import { OrderRepository } from '../db/repositories/orderRepository.js';
import { UserRepository } from '../db/repositories/userRepository.js';
import { roundMoney } from '../db/types.js';
import { notifyOrderBotOrderEvent } from './telegramBotService.js';
import {
  aggregateConversionsByOrder,
  type ParsedConversionRow,
} from './conversionParser.js';

export interface ConversionSyncSummary {
  totalParsed: number;
  aggregatedOrders: number;
  inserted: number;
  updated: number;
  unchanged: number;
  unmatchedSubIds: number;
  errors: Array<{ shopeeOrderId: string; message: string }>;
}

export class ConversionSyncService {
  constructor(
    private readonly txRunner: TransactionRunner = createTransactionRunner(),
    private readonly userRepo: UserRepository = new UserRepository(),
    private readonly orderRepo: OrderRepository = new OrderRepository(),
    private readonly cashbackRate: number = env.CASHBACK_RATE
  ) {}

  async syncConversions(rawRows: ParsedConversionRow[]): Promise<ConversionSyncSummary> {
    const orders = aggregateConversionsByOrder(rawRows);
    const summary: ConversionSyncSummary = {
      totalParsed: rawRows.length,
      aggregatedOrders: orders.length,
      inserted: 0,
      updated: 0,
      unchanged: 0,
      unmatchedSubIds: 0,
      errors: [],
    };

    for (const row of orders) {
      try {
        const { outcome, notification } = await this.syncSingleOrder(row);
        summary[outcome] += 1;
        if (notification) {
          await notifyOrderBotOrderEvent(notification).catch(() => {});
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error(
          { err, shopeeOrderId: row.shopeeOrderId, subId1: row.subId1 },
          'Failed to sync conversion order'
        );
        summary.errors.push({ shopeeOrderId: row.shopeeOrderId, message });
      }
    }

    logger.info(summary, 'Conversion sync batch completed');
    return summary;
  }

  private async syncSingleOrder(
    row: ParsedConversionRow
  ): Promise<{
    outcome: 'inserted' | 'updated' | 'unchanged' | 'unmatchedSubIds';
    notification?: Parameters<typeof notifyOrderBotOrderEvent>[0];
  }> {
    return this.txRunner.withTransaction(async (client) => {
      // Lock the matched user row first to prevent concurrent balance race conditions
      const user = await this.userRepo.findBySubIdCodeForUpdate(row.subId1, client);
      if (!user) {
        logger.warn(
          { shopeeOrderId: row.shopeeOrderId, subId1: row.subId1 },
          'Conversion row Sub_id1 did not match any user; skipping'
        );
        return { outcome: 'unmatchedSubIds' };
      }

      const newCashback = roundMoney(row.totalCommission * this.cashbackRate);
      const existing = await this.orderRepo.findByShopeeOrderIdForUpdate(row.shopeeOrderId, client);

      if (!existing) {
        const insertedOrder = await this.orderRepo.insertOrder(
          {
            shopeeOrderId: row.shopeeOrderId,
            userId: user.id,
            subId: row.subId1,
            orderAmount: row.orderAmount,
            totalCommission: row.totalCommission,
            userCashback: newCashback,
            status: row.status,
            rawStatus: row.rawStatus,
          },
          client
        );

        if (row.status === 'PENDING' && newCashback > 0) {
          await this.userRepo.adjustBalances(
            user.id,
            { pendingDelta: newCashback, availableDelta: 0 },
            client
          );
        } else if (row.status === 'APPROVED') {
          if (newCashback > 0) {
            await this.userRepo.adjustBalances(
              user.id,
              { pendingDelta: 0, availableDelta: newCashback },
              client
            );
          }
          if (user.referredByUserId) {
            await this.userRepo.approveReferralRewardForReferee?.(
              user.id,
              insertedOrder.id,
              client
            );
          }
        }
        // If newly seen as REJECTED, record the order for idempotency without modifying balances.
        return {
          outcome: 'inserted',
          notification: {
            eventType: 'NEW_ORDER',
            shopeeOrderId: row.shopeeOrderId,
            status: row.status,
            userId: user.id,
            fullName: user.fullName,
            email: user.email,
            subId: row.subId1,
            orderAmount: row.orderAmount,
            totalCommission: row.totalCommission,
            userCashback: newCashback,
          },
        };
      }

      // Existing order found (protected by UNIQUE shopee_order_id + FOR UPDATE lock)
      if (existing.status === 'PENDING') {
        if (row.status === 'APPROVED') {
          await this.userRepo.adjustBalances(
            user.id,
            {
              pendingDelta: -existing.userCashback,
              availableDelta: newCashback,
            },
            client
          );
          await this.orderRepo.updateOrder(
            {
              id: existing.id,
              orderAmount: row.orderAmount,
              totalCommission: row.totalCommission,
              userCashback: newCashback,
              status: 'APPROVED',
              rawStatus: row.rawStatus,
            },
            client
          );
          if (user.referredByUserId) {
            await this.userRepo.approveReferralRewardForReferee?.(user.id, existing.id, client);
          }
          return {
            outcome: 'updated',
            notification: {
              eventType: 'STATUS_CHANGED',
              shopeeOrderId: row.shopeeOrderId,
              status: 'APPROVED',
              userId: user.id,
              fullName: user.fullName,
              email: user.email,
              subId: row.subId1,
              orderAmount: row.orderAmount,
              totalCommission: row.totalCommission,
              userCashback: newCashback,
            },
          };
        }

        if (row.status === 'REJECTED') {
          await this.userRepo.adjustBalances(
            user.id,
            {
              pendingDelta: -existing.userCashback,
              availableDelta: 0,
            },
            client
          );
          await this.orderRepo.updateOrder(
            {
              id: existing.id,
              orderAmount: row.orderAmount,
              totalCommission: row.totalCommission,
              userCashback: newCashback,
              status: 'REJECTED',
              rawStatus: row.rawStatus,
            },
            client
          );
          return {
            outcome: 'updated',
            notification: {
              eventType: 'STATUS_CHANGED',
              shopeeOrderId: row.shopeeOrderId,
              status: 'REJECTED',
              userId: user.id,
              fullName: user.fullName,
              email: user.email,
              subId: row.subId1,
              orderAmount: row.orderAmount,
              totalCommission: row.totalCommission,
              userCashback: newCashback,
            },
          };
        }

        // Still PENDING: adjust pending_balance only if commission changed
        const cashbackDelta = roundMoney(newCashback - existing.userCashback);
        const amountChanged =
          row.orderAmount !== existing.orderAmount ||
          row.totalCommission !== existing.totalCommission ||
          cashbackDelta !== 0;

        if (!amountChanged) {
          return { outcome: 'unchanged' };
        }

        if (cashbackDelta !== 0) {
          await this.userRepo.adjustBalances(
            user.id,
            { pendingDelta: cashbackDelta, availableDelta: 0 },
            client
          );
        }

        await this.orderRepo.updateOrder(
          {
            id: existing.id,
            orderAmount: row.orderAmount,
            totalCommission: row.totalCommission,
            userCashback: newCashback,
            status: 'PENDING',
            rawStatus: row.rawStatus,
          },
          client
        );
        return { outcome: 'updated' };
      }

      // Order already finalized (APPROVED or REJECTED) -> idempotent no-op
      if (existing.status !== row.status) {
        logger.warn(
          {
            shopeeOrderId: row.shopeeOrderId,
            existingStatus: existing.status,
            incomingStatus: row.status,
          },
          'Finalized order received conflicting status; ignoring automatic balance change'
        );
      }
      return { outcome: 'unchanged' };
    });
  }
}
