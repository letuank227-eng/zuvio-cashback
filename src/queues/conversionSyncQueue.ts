import { Queue, UnrecoverableError, Worker, type Job } from 'bullmq';
import { AccesstradeConversionFetcher } from '../accesstrade/accesstradeConversionFetcher.js';
import { isUnrecoverableAccesstradeError } from '../accesstrade/accesstradeErrors.js';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { ShopeeConversionScraper } from '../playwright/shopeeConversionScraper.js';
import { isUnrecoverableShopeeError } from '../playwright/shopeeErrors.js';
import type { ShopeeSessionManager } from '../playwright/shopeeSessionManager.js';
import {
  ConversionSyncService,
  type ConversionSyncSummary,
} from '../services/conversionSyncService.js';
import { telegramNotifier, type TelegramNotifier } from '../services/telegramNotifier.js';
import { createRedisClient } from './connection.js';

export const CONVERSION_SYNC_QUEUE_NAME = 'shopee-conversion-sync';

export interface ConversionSyncJobData {
  trigger: 'cron' | 'manual';
}

export interface ConversionSyncJobResult {
  source: 'csv' | 'json' | 'accesstrade_order_list' | 'accesstrade_transactions';
  summary: ConversionSyncSummary;
  completedAt: string;
}

export function createConversionSyncQueue() {
  const connection = createRedisClient('conversion-sync-queue');
  return new Queue<ConversionSyncJobData, ConversionSyncJobResult>(CONVERSION_SYNC_QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      attempts: 2,
      backoff: {
        type: 'exponential',
        delay: 30_000,
      },
      removeOnComplete: { count: 200, age: 7 * 86400 },
      removeOnFail: { count: 200, age: 14 * 86400 },
    },
  });
}

export async function registerConversionSyncSchedule(
  queue: Queue<ConversionSyncJobData, ConversionSyncJobResult>
): Promise<void> {
  await queue.upsertJobScheduler(
    'conversion-sync-2h',
    {
      pattern: env.CONVERSION_SYNC_CRON,
      tz: 'Asia/Ho_Chi_Minh',
    },
    {
      name: 'sync-conversions',
      data: { trigger: 'cron' },
    }
  );
  logger.info({ cron: env.CONVERSION_SYNC_CRON }, 'Registered Shopee conversion sync cronjob');
}

export function startConversionSyncWorker(deps: {
  sessionManager?: ShopeeSessionManager;
  accesstradeFetcher?: AccesstradeConversionFetcher;
  provider?: 'accesstrade' | 'shopee_playwright';
  syncService?: ConversionSyncService;
  notifier?: TelegramNotifier;
} = {}): Worker<ConversionSyncJobData, ConversionSyncJobResult> {
  const provider = deps.provider ?? env.AFFILIATE_PROVIDER;
  const syncService = deps.syncService ?? new ConversionSyncService();
  const notifier = deps.notifier ?? telegramNotifier;
  const accesstradeFetcher =
    provider === 'accesstrade' ? (deps.accesstradeFetcher ?? new AccesstradeConversionFetcher()) : null;
  const scraper =
    provider === 'shopee_playwright' && deps.sessionManager
      ? new ShopeeConversionScraper(deps.sessionManager)
      : null;

  if (provider === 'shopee_playwright' && !scraper) {
    throw new Error('sessionManager is required when AFFILIATE_PROVIDER=shopee_playwright');
  }

  const connection = createRedisClient('conversion-sync-worker');

  const worker = new Worker<ConversionSyncJobData, ConversionSyncJobResult>(
    CONVERSION_SYNC_QUEUE_NAME,
    async (job: Job<ConversionSyncJobData, ConversionSyncJobResult>) => {
      logger.info({ jobId: job.id, trigger: job.data.trigger, provider }, 'Running conversion sync job');

      try {
        const fetched = accesstradeFetcher
          ? await accesstradeFetcher.fetchConversions()
          : await scraper!.fetchConversions();
        const summary = await syncService.syncConversions(fetched.rows);

        return {
          source: fetched.source,
          summary,
          completedAt: new Date().toISOString(),
        };
      } catch (err) {
        if (isUnrecoverableShopeeError(err) || isUnrecoverableAccesstradeError(err)) {
          throw new UnrecoverableError(err instanceof Error ? err.message : String(err));
        }
        throw err;
      }
    },
    {
      connection,
      concurrency: 1,
      drainDelay: 30,
      stalledInterval: 60_000,
    }
  );

  worker.on('completed', (job, result) => {
    logger.info(
      { jobId: job.id, source: result.source, summary: result.summary },
      'Conversion sync job completed'
    );
  });

  worker.on('failed', async (job, err) => {
    logger.error({ jobId: job?.id, err }, 'Conversion sync job failed');
    const maxAttempts = job?.opts.attempts ?? 1;
    if (job && job.attemptsMade >= maxAttempts && !(err instanceof UnrecoverableError)) {
      await notifier.sendAlert({
        type: 'SYNC_FAILED',
        title: 'Conversion Sync Cronjob Failed',
        message: `Conversion sync job ${job.id} (${job.data.trigger}) failed: ${err.message}`,
        dedupKey: 'SYNC_FAILED',
      });
    }
  });

  return worker;
}
