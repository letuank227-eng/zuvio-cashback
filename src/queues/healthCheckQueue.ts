import { Queue, Worker, type Job } from 'bullmq';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import type { ShopeeHealthChecker, ShopeeHealthSnapshot } from '../playwright/shopeeHealthChecker.js';
import { createRedisClient } from './connection.js';

export const HEALTH_CHECK_QUEUE_NAME = 'shopee-health-check';

export interface HealthCheckJobData {
  trigger: 'cron' | 'manual';
  forceAlert?: boolean;
}

export function createHealthCheckQueue() {
  const connection = createRedisClient('health-check-queue');
  return new Queue<HealthCheckJobData, ShopeeHealthSnapshot>(HEALTH_CHECK_QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      attempts: 1,
      removeOnComplete: { count: 100, age: 86400 },
      removeOnFail: { count: 100, age: 86400 },
    },
  });
}

export async function registerHealthCheckSchedule(
  queue: Queue<HealthCheckJobData, ShopeeHealthSnapshot>
): Promise<void> {
  await queue.upsertJobScheduler(
    'shopee-health-check-cron',
    {
      pattern: env.HEALTH_CHECK_CRON,
      tz: 'Asia/Ho_Chi_Minh',
    },
    {
      name: 'check-shopee-session',
      data: { trigger: 'cron', forceAlert: false },
    }
  );
  logger.info({ cron: env.HEALTH_CHECK_CRON }, 'Registered Shopee session health check cronjob');
}

export function startHealthCheckWorker(deps: {
  healthChecker: ShopeeHealthChecker;
}): Worker<HealthCheckJobData, ShopeeHealthSnapshot> {
  const connection = createRedisClient('health-check-worker');

  const worker = new Worker<HealthCheckJobData, ShopeeHealthSnapshot>(
    HEALTH_CHECK_QUEUE_NAME,
    async (job: Job<HealthCheckJobData, ShopeeHealthSnapshot>) => {
      logger.debug({ jobId: job.id, trigger: job.data.trigger }, 'Running Shopee session health check');
      return deps.healthChecker.checkSession({ forceAlert: job.data.forceAlert ?? false });
    },
    {
      connection,
      concurrency: 1,
      drainDelay: 30,
      stalledInterval: 60_000,
    }
  );

  worker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, err }, 'Health check worker failed');
  });

  return worker;
}
