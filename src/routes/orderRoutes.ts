import { Router } from 'express';
import { z } from 'zod';
import { OrderRepository } from '../db/repositories/orderRepository.js';
import { asyncHandler, parsePositiveIntParam } from './middleware.js';

const orderStatusQuerySchema = z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional();

export function createOrderRoutes(deps: { orderRepo?: OrderRepository } = {}): Router {
  const router = Router();
  const orderRepo = deps.orderRepo ?? new OrderRepository();

  router.get(
    '/api/users/:id/orders',
    asyncHandler(async (req, res) => {
      const userId = parsePositiveIntParam(req.params.id, 'user id');
      const status = orderStatusQuerySchema.parse(req.query.status);
      const limit = Math.min(Math.max(Number(req.query.limit ?? 50), 1), 100);
      const offset = Math.max(Number(req.query.offset ?? 0), 0);

      const [orders, summary] = await Promise.all([
        orderRepo.listByUserId(userId, { status, limit, offset }),
        orderRepo.getSummaryByUserId?.(userId) ??
          Promise.resolve({
            pendingCount: 0,
            pendingCashback: 0,
            approvedCount: 0,
            approvedCashback: 0,
            rejectedCount: 0,
            rejectedCashback: 0,
          }),
      ]);
      res.json({ items: orders, summary, limit, offset });
    })
  );

  return router;
}
