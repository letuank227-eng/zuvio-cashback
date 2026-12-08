import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { runMigrations } from './db/migrate.js';
import { closePool } from './db/pool.js';
import { ShopeeHealthChecker } from './playwright/shopeeHealthChecker.js';
import { ShopeeSessionManager } from './playwright/shopeeSessionManager.js';
import { closeAllRedisConnections, getSharedRedis } from './queues/connection.js';
import { createConversionSyncQueue } from './queues/conversionSyncQueue.js';
import {
  createLinkGeneratorQueue,
  createLinkGeneratorQueueEvents,
} from './queues/linkGeneratorQueue.js';

export async function startApiServer() {
  await runMigrations();

  const sharedRedis = getSharedRedis();
  const sessionManager = new ShopeeSessionManager({ redis: sharedRedis });
  const healthChecker = new ShopeeHealthChecker(sessionManager, undefined, sharedRedis);
  const linkQueue = createLinkGeneratorQueue();
  const linkQueueEvents = createLinkGeneratorQueueEvents();
  const conversionSyncQueue = createConversionSyncQueue();

  const app = createApp({
    healthChecker,
    linkQueue,
    linkQueueEvents,
    conversionSyncQueue,
  });

  const server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT }, 'Shopee Cashback API server listening');
  });

  const shutdown = async () => {
    logger.info('Shutting down API server...');
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await Promise.allSettled([
      linkQueueEvents.close(),
      linkQueue.close(),
      conversionSyncQueue.close(),
      closeAllRedisConnections(),
      closePool(),
    ]);
  };

  return { app, server, shutdown };
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]!) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  startApiServer()
    .then(({ shutdown }) => {
      process.on('SIGINT', () => void shutdown().then(() => process.exit(0)));
      process.on('SIGTERM', () => void shutdown().then(() => process.exit(0)));
    })
    .catch((err) => {
      logger.error({ err }, 'Failed to start API server');
      process.exit(1);
    });
}
