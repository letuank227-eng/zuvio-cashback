import { Router } from 'express';
import { z } from 'zod';
import { AuditLogRepository } from '../db/repositories/auditLogRepository.js';
import { UserRepository } from '../db/repositories/userRepository.js';
import { WithdrawalRepository } from '../db/repositories/withdrawalRepository.js';
import { notifyWithdrawBotRequested } from '../services/telegramBotService.js';
import { WithdrawalError, WithdrawalService } from '../services/withdrawalService.js';
import { asyncHandler, parsePositiveIntParam, requireAdminKey } from './middleware.js';

const requestWithdrawalSchema = z.object({
  userId: z.coerce.number().int().positive(),
  amount: z.coerce.number().min(50_000, 'Số tiền rút tối thiểu là 50.000 ₫.'),
});

const transitionWithdrawalSchema = z.object({
  status: z.enum(['PAID', 'CANCELLED']),
});

function translateWithdrawalError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes('minimum withdrawal')) return 'Số tiền rút tối thiểu là 50.000 ₫.';
  if (lower.includes('greater than 0')) return 'Số tiền rút phải lớn hơn 0 ₫.';
  if (lower.includes('bank info')) return 'Vui lòng liên kết tài khoản ngân hàng trước khi rút tiền.';
  if (lower.includes('insufficient available balance')) {
    return 'Số dư khả dụng không đủ để thực hiện lệnh rút này.';
  }
  if (lower.includes('user') && lower.includes('not found')) {
    return 'Không tìm thấy tài khoản người dùng.';
  }
  if (lower.includes('withdrawal') && lower.includes('not found')) {
    return 'Không tìm thấy yêu cầu rút tiền này.';
  }
  if (lower.includes('already')) {
    return 'Yêu cầu rút tiền này đã được xử lý trước đó.';
  }
  return message;
}

export function createWithdrawalRoutes(
  deps: {
    withdrawalService?: WithdrawalService;
    withdrawalRepo?: WithdrawalRepository;
    auditLogRepo?: AuditLogRepository;
    userRepo?: UserRepository;
  } = {}
): Router {
  const router = Router();
  const withdrawalService = deps.withdrawalService ?? new WithdrawalService();
  const withdrawalRepo = deps.withdrawalRepo ?? new WithdrawalRepository();
  const auditLogRepo =
    deps.auditLogRepo ?? (deps.withdrawalRepo || deps.withdrawalService ? null : new AuditLogRepository());
  const userRepo =
    deps.userRepo ?? (deps.withdrawalRepo || deps.withdrawalService ? null : new UserRepository());

  router.post(
    '/api/withdrawals',
    asyncHandler(async (req, res) => {
      const payload = requestWithdrawalSchema.parse(req.body);
      try {
        const withdrawal = await withdrawalService.requestWithdrawal(
          payload.userId,
          payload.amount
        );
        const user = await userRepo?.findById(payload.userId).catch(() => null);
        await notifyWithdrawBotRequested({
          withdrawalId: withdrawal.id,
          amount: withdrawal.amount,
          userId: payload.userId,
          fullName: user?.fullName ?? null,
          email: user?.email ?? `user#${payload.userId}`,
          phone: user?.phone ?? null,
          bankInfo: withdrawal.bankInfoSnapshot ?? user?.bankInfo ?? null,
        }).catch(() => {});
        res.status(201).json(withdrawal);
      } catch (err) {
        if (err instanceof WithdrawalError) {
          res.status(err.statusCode).json({ error: translateWithdrawalError(err.message) });
          return;
        }
        throw err;
      }
    })
  );

  router.get(
    '/api/users/:id/withdrawals',
    asyncHandler(async (req, res) => {
      const userId = parsePositiveIntParam(req.params.id, 'user id');
      const limit = Math.min(Math.max(Number(req.query.limit ?? 50), 1), 100);
      const offset = Math.max(Number(req.query.offset ?? 0), 0);
      const [items, summary] = await Promise.all([
        withdrawalRepo.listByUserId(userId, limit, offset),
        withdrawalRepo.getSummaryByUserId?.(userId) ??
          Promise.resolve({
            requestedCount: 0,
            requestedAmount: 0,
            paidCount: 0,
            paidAmount: 0,
            cancelledCount: 0,
            cancelledAmount: 0,
          }),
      ]);
      res.json({ items, summary, limit, offset });
    })
  );

  router.patch(
    '/api/withdrawals/:id/status',
    requireAdminKey,
    asyncHandler(async (req, res) => {
      const id = parsePositiveIntParam(req.params.id, 'withdrawal id');
      const payload = transitionWithdrawalSchema.parse(req.body);
      try {
        const updated = await withdrawalService.transitionStatus(id, payload.status);
        await auditLogRepo
          ?.log({
            userId: updated.userId,
            action: 'WITHDRAWAL_STATUS_CHANGED',
            actor: 'admin',
            details: {
              withdrawalId: updated.id,
              amount: updated.amount,
              newStatus: updated.status,
              bankInfoSnapshot: updated.bankInfoSnapshot ?? null,
            },
          })
          .catch(() => {});
        res.json(updated);
      } catch (err) {
        if (err instanceof WithdrawalError) {
          res.status(err.statusCode).json({ error: translateWithdrawalError(err.message) });
          return;
        }
        throw err;
      }
    })
  );

  return router;
}
