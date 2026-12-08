import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { runMigrations } from './db/migrate.js';
import { closePool } from './db/pool.js';
import { ShopeeHealthChecker } from './playwright/shopeeHealthChecker.js';
import { ShopeeSessionManager } from './playwright/shopeeSessionManager.js';
import { closeAllRedisConnections, getSharedRedis } from './queues/connection.js';
import {
  createConversionSyncQueue,
  registerConversionSyncSchedule,
  startConversionSyncWorker,
} from './queues/conversionSyncQueue.js';
import {
  createHealthCheckQueue,
  registerHealthCheckSchedule,
  startHealthCheckWorker,
} from './queues/healthCheckQueue.js';
import {
  createLinkGeneratorQueue,
  createLinkGeneratorQueueEvents,
  startLinkGeneratorWorker,
} from './queues/linkGeneratorQueue.js';

async function main() {
  await runMigrations();

  const sharedRedis = getSharedRedis();
  const sessionManager = new ShopeeSessionManager({ redis: sharedRedis });
  const healthChecker = new ShopeeHealthChecker(sessionManager, undefined, sharedRedis);

  const linkQueue = createLinkGeneratorQueue();
  const linkQueueEvents = createLinkGeneratorQueueEvents();
  const conversionSyncQueue = createConversionSyncQueue();
  const healthCheckQueue = createHealthCheckQueue();

  await registerConversionSyncSchedule(conversionSyncQueue);
  await registerHealthCheckSchedule(healthCheckQueue);

  const linkWorker = startLinkGeneratorWorker({ sessionManager });
  const conversionSyncWorker = startConversionSyncWorker({ sessionManager });
  const healthCheckWorker = startHealthCheckWorker({ healthChecker });

  const app = createApp({
    healthChecker,
    linkQueue,
    linkQueueEvents,
    conversionSyncQueue,
  });

  const server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT }, 'Shopee Cashback Backend (API + Workers) running');
  });

  const shutdown = async () => {
    logger.info('Graceful shutdown initiated...');
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await Promise.allSettled([
      linkWorker.close(),
      conversionSyncWorker.close(),
      healthCheckWorker.close(),
      linkQueueEvents.close(),
      linkQueue.close(),
      conversionSyncQueue.close(),
      healthCheckQueue.close(),
      closeAllRedisConnections(),
      closePool(),
    ]);
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  logger.error({ err }, 'Fatal startup error');
  process.exit(1);
});
