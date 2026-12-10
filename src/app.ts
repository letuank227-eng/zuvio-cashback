import path from 'node:path';
import cors from 'cors';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { ZodError } from 'zod';
import { logger } from './config/logger.js';
import { pingDatabase } from './db/pool.js';
import type { AffiliateLinkRepository } from './db/repositories/affiliateLinkRepository.js';
import type { OrderRepository } from './db/repositories/orderRepository.js';
import type { UserRepository } from './db/repositories/userRepository.js';
import type { WithdrawalRepository } from './db/repositories/withdrawalRepository.js';
import type { ShopeeHealthChecker } from './playwright/shopeeHealthChecker.js';
import type {
  ConversionSyncJobData,
  ConversionSyncJobResult,
} from './queues/conversionSyncQueue.js';
import type { LinkGenerateJobData, LinkGenerateJobResult } from './queues/linkGeneratorQueue.js';
import type { AccesstradeClient } from './accesstrade/accesstradeClient.js';
import { createAccesstradeRoutes } from './routes/accesstradeRoutes.js';
import { createAdminRoutes } from './routes/adminRoutes.js';
import { createAuthRoutes } from './routes/authRoutes.js';
import { createHealthRoutes } from './routes/healthRoutes.js';
import { createJobRoutes } from './routes/jobRoutes.js';
import { createLinkRoutes } from './routes/linkRoutes.js';
import { createOrderRoutes } from './routes/orderRoutes.js';
import { createSupportRoutes } from './routes/supportRoutes.js';
import { createTelegramRoutes } from './routes/telegramRoutes.js';
import { createUserRoutes } from './routes/userRoutes.js';
import { createWithdrawalRoutes } from './routes/withdrawalRoutes.js';
import type { WithdrawalService } from './services/withdrawalService.js';
import type { Queue, QueueEvents } from 'bullmq';

export interface AppDependencies {
  healthChecker?: ShopeeHealthChecker;
  linkQueue?: Queue<LinkGenerateJobData, LinkGenerateJobResult>;
  linkQueueEvents?: QueueEvents;
  conversionSyncQueue?: Queue<ConversionSyncJobData, ConversionSyncJobResult>;
  accesstradeClient?: AccesstradeClient;
  userRepo?: UserRepository;
  linkRepo?: AffiliateLinkRepository;
  orderRepo?: OrderRepository;
  withdrawalRepo?: WithdrawalRepository;
  withdrawalService?: WithdrawalService;
  checkDatabase?: () => Promise<boolean>;
  checkRedis?: () => Promise<boolean>;
}

export function createApp(deps: AppDependencies): Express {
  const app = express();

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          ...helmet.contentSecurityPolicy.getDefaultDirectives(),
          'img-src': ["'self'", 'data:', 'https:'],
          'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          'font-src': ["'self'", 'data:', 'https://fonts.gstatic.com'],
        },
      },
    })
  );
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));
  app.use(express.static(path.resolve(process.cwd(), 'public')));
  app.get('/admin', (_req, res) => {
    res.sendFile(path.resolve(process.cwd(), 'public', 'admin.html'));
  });

  if (deps.healthChecker) {
    app.use(
      createHealthRoutes({
        healthChecker: deps.healthChecker,
        checkDatabase: deps.checkDatabase,
        checkRedis: deps.checkRedis,
      })
    );
  } else {
    app.get('/health', async (_req, res) => {
      const dbOk = await pingDatabase().catch(() => false);
      res.status(dbOk ? 200 : 503).json({ status: dbOk ? 'ok' : 'degraded', postgres: dbOk ? 'up' : 'down' });
    });
  }
  app.use(createAuthRoutes({ userRepo: deps.userRepo }));
  app.use(createUserRoutes({ userRepo: deps.userRepo }));
  app.use(
    createLinkRoutes({
      linkQueue: deps.linkQueue,
      linkQueueEvents: deps.linkQueueEvents,
      userRepo: deps.userRepo,
      linkRepo: deps.linkRepo,
    })
  );
  app.use(createOrderRoutes({ orderRepo: deps.orderRepo, linkRepo: deps.linkRepo }));
  app.use(
    createWithdrawalRoutes({
      withdrawalService: deps.withdrawalService,
      withdrawalRepo: deps.withdrawalRepo,
    })
  );
  if (deps.conversionSyncQueue) {
    app.use(createJobRoutes({ conversionSyncQueue: deps.conversionSyncQueue }));
  }
  app.use(createAccesstradeRoutes({ client: deps.accesstradeClient }));
  if (!deps.userRepo) {
    app.use(createSupportRoutes());
    app.use(createTelegramRoutes());
    app.use(createAdminRoutes());
  }

  app.use((_req, res) => {
    res.status(404).json({ error: 'Không tìm thấy đường dẫn hoặc tính năng này.' });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      const firstIssue = err.issues[0];
      res.status(400).json({
        error:
          firstIssue?.message && /[^\x00-\x7F]/.test(firstIssue.message)
            ? firstIssue.message
            : 'Dữ liệu nhập vào chưa hợp lệ. Vui lòng kiểm tra lại thông tin.',
        details: err.issues,
      });
      return;
    }

    const pgErr = err as { code?: string; detail?: string; statusCode?: number; message?: string };
    if (pgErr?.code === '23505') {
      res.status(409).json({
        error: 'Thông tin này đã tồn tại trong hệ thống.',
        detail: pgErr.detail,
      });
      return;
    }

    if (pgErr?.code === '23503') {
      res.status(400).json({
        error: 'Thông tin liên kết không hợp lệ.',
        detail: pgErr.detail,
      });
      return;
    }

    if (pgErr?.statusCode && pgErr.statusCode >= 400 && pgErr.statusCode < 500) {
      res.status(pgErr.statusCode).json({ error: pgErr.message ?? 'Yêu cầu không hợp lệ.' });
      return;
    }

    logger.error({ err }, 'Unhandled Express error');
    res.status(500).json({ error: 'Hệ thống đang gặp sự cố tạm thời, vui lòng thử lại sau ít phút.' });
  });

  return app;
}
