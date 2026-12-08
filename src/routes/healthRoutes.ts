import { Router } from 'express';
import { pingDatabase } from '../db/pool.js';
import type { ShopeeHealthChecker } from '../playwright/shopeeHealthChecker.js';
import { pingRedis } from '../queues/connection.js';
import { asyncHandler, requireAdminKey } from './middleware.js';

export function createHealthRoutes(deps: {
  healthChecker: ShopeeHealthChecker;
  checkDatabase?: () => Promise<boolean>;
  checkRedis?: () => Promise<boolean>;
}): Router {
  const router = Router();
  const checkDb = deps.checkDatabase ?? (() => pingDatabase());
  const checkRedis = deps.checkRedis ?? (() => pingRedis());

  router.get(
    '/health',
    asyncHandler(async (_req, res) => {
      const [dbOk, redisOk, lastSession] = await Promise.all([
        checkDb().catch(() => false),
        checkRedis().catch(() => false),
        deps.healthChecker.getLastSnapshot(),
      ]);

      const healthy = dbOk && redisOk;
      res.status(healthy ? 200 : 503).json({
        status: healthy ? 'ok' : 'degraded',
        postgres: dbOk ? 'up' : 'down',
        redis: redisOk ? 'up' : 'down',
        shopeeSession: lastSession,
      });
    })
  );

  router.get(
    '/api/health/shopee-session',
    asyncHandler(async (req, res) => {
      const live = req.query.live !== 'false';
      if (!live) {
        const cached = await deps.healthChecker.getLastSnapshot();
        if (!cached) {
          res.status(404).json({ error: 'No cached Shopee session check available yet' });
          return;
        }
        res.status(cached.status === 'ALIVE' ? 200 : 503).json(cached);
        return;
      }

      const snapshot = await deps.healthChecker.checkSession({ forceAlert: true });
      res.status(snapshot.status === 'ALIVE' ? 200 : 503).json(snapshot);
    })
  );

  router.post(
    '/api/health/shopee-session/check',
    requireAdminKey,
    asyncHandler(async (_req, res) => {
      const snapshot = await deps.healthChecker.checkSession({ forceAlert: true });
      res.status(snapshot.status === 'ALIVE' ? 200 : 503).json(snapshot);
    })
  );

  return router;
}
