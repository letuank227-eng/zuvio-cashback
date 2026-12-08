import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
import { startLinkGeneratorWorker } from './queues/linkGeneratorQueue.js';

export async function startWorkers() {
  await runMigrations();

  const sharedRedis = getSharedRedis();
  const conversionSyncQueue = createConversionSyncQueue();
  await registerConversionSyncSchedule(conversionSyncQueue);

  if (env.AFFILIATE_PROVIDER === 'accesstrade') {
    const linkWorker = startLinkGeneratorWorker({ provider: 'accesstrade' });
    const conversionSyncWorker = startConversionSyncWorker({ provider: 'accesstrade' });

    logger.info('BullMQ workers started in ACCESSTRADE API mode');

    const shutdown = async () => {
      logger.info('Shutting down BullMQ workers...');
      await Promise.allSettled([
        linkWorker.close(),
        conversionSyncWorker.close(),
        conversionSyncQueue.close(),
        closeAllRedisConnections(),
        closePool(),
      ]);
    };

    return {
      linkWorker,
      conversionSyncWorker,
      healthCheckWorker: null,
      shutdown,
    };
  }

  const sessionManager = new ShopeeSessionManager({ redis: sharedRedis });
  const healthChecker = new ShopeeHealthChecker(sessionManager, undefined, sharedRedis);
  const healthCheckQueue = createHealthCheckQueue();
  await registerHealthCheckSchedule(healthCheckQueue);

  const linkWorker = startLinkGeneratorWorker({ sessionManager, provider: 'shopee_playwright' });
  const conversionSyncWorker = startConversionSyncWorker({
    sessionManager,
    provider: 'shopee_playwright',
  });
  const healthCheckWorker = startHealthCheckWorker({ healthChecker });

  logger.info('All BullMQ workers and cron schedulers started (Playwright mode)');

  const shutdown = async () => {
    logger.info('Shutting down BullMQ workers...');
    await Promise.allSettled([
      linkWorker.close(),
      conversionSyncWorker.close(),
      healthCheckWorker.close(),
      conversionSyncQueue.close(),
      healthCheckQueue.close(),
      closeAllRedisConnections(),
      closePool(),
    ]);
  };

  return {
    linkWorker,
    conversionSyncWorker,
    healthCheckWorker,
    shutdown,
  };
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]!) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  startWorkers()
    .then(({ shutdown }) => {
      process.on('SIGINT', () => void shutdown().then(() => process.exit(0)));
      process.on('SIGTERM', () => void shutdown().then(() => process.exit(0)));
    })
    .catch((err) => {
      logger.error({ err }, 'Failed to start BullMQ workers');
      process.exit(1);
    });
}
