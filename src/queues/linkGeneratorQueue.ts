import { Queue, QueueEvents, UnrecoverableError, Worker, type Job } from 'bullmq';
import {
  AccesstradeLinkService,
  type LinkCashbackPreview,
} from '../accesstrade/accesstradeLinkService.js';
import { isUnrecoverableAccesstradeError } from '../accesstrade/accesstradeErrors.js';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { AffiliateLinkRepository } from '../db/repositories/affiliateLinkRepository.js';
import { isUnrecoverableShopeeError } from '../playwright/shopeeErrors.js';
import { ShopeeLinkGenerator } from '../playwright/shopeeLinkGenerator.js';
import type { ShopeeSessionManager } from '../playwright/shopeeSessionManager.js';
import { telegramNotifier, type TelegramNotifier } from '../services/telegramNotifier.js';
import { normalizeProductUrl, normalizeShopeeUrl } from '../services/urlNormalizer.js';
import { createRedisClient } from './connection.js';

export const LINK_GENERATOR_QUEUE_NAME = 'shopee-link-generator';

export interface LinkGenerateJobData {
  userId: number;
  originalUrl: string;
  subIdCode: string;
  campaignId?: string;
  forceRefresh?: boolean;
}

export interface LinkGenerateJobResult {
  linkId: number;
  originalUrl: string;
  shortAffUrl: string;
  subIdUsed: string;
  cached: boolean;
  preview?: LinkCashbackPreview;
}

export function createLinkGeneratorQueue() {
  const connection = createRedisClient('link-queue');
  return new Queue<LinkGenerateJobData, LinkGenerateJobResult>(LINK_GENERATOR_QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 5000,
      },
      removeOnComplete: { count: 1000, age: 86400 },
      removeOnFail: { count: 500, age: 7 * 86400 },
    },
  });
}

export function createLinkGeneratorQueueEvents() {
  const connection = createRedisClient('link-queue-events');
  return new QueueEvents(LINK_GENERATOR_QUEUE_NAME, { connection });
}

export function startLinkGeneratorWorker(deps: {
  sessionManager?: ShopeeSessionManager;
  accesstradeLinkService?: AccesstradeLinkService;
  provider?: 'accesstrade' | 'shopee_playwright';
  linkRepo?: AffiliateLinkRepository;
  notifier?: TelegramNotifier;
} = {}): Worker<LinkGenerateJobData, LinkGenerateJobResult> {
  const provider = deps.provider ?? env.AFFILIATE_PROVIDER;
  const linkRepo = deps.linkRepo ?? new AffiliateLinkRepository();
  const notifier = deps.notifier ?? telegramNotifier;
  const accesstradeService =
    provider === 'accesstrade' ? (deps.accesstradeLinkService ?? new AccesstradeLinkService()) : null;
  const playwrightGenerator =
    provider === 'shopee_playwright' && deps.sessionManager
      ? new ShopeeLinkGenerator(deps.sessionManager)
      : null;

  if (provider === 'shopee_playwright' && !playwrightGenerator) {
    throw new Error('sessionManager is required when AFFILIATE_PROVIDER=shopee_playwright');
  }

  const connection = createRedisClient('link-worker');

  const worker = new Worker<LinkGenerateJobData, LinkGenerateJobResult>(
    LINK_GENERATOR_QUEUE_NAME,
    async (job: Job<LinkGenerateJobData, LinkGenerateJobResult>) => {
      const normalizedUrl =
        provider === 'accesstrade'
          ? normalizeProductUrl(job.data.originalUrl, {
              allowOtherDomains: Boolean(job.data.campaignId),
            })
          : normalizeShopeeUrl(job.data.originalUrl);

      if (!job.data.forceRefresh) {
        const cached = await linkRepo.findLatestByUserAndOriginalUrl(
          job.data.userId,
          normalizedUrl
        );
        if (cached) {
          logger.info(
            { jobId: job.id, userId: job.data.userId, linkId: cached.id },
            'Returning cached affiliate link'
          );
          return {
            linkId: cached.id,
            originalUrl: cached.originalUrl,
            shortAffUrl: cached.shortAffUrl,
            subIdUsed: cached.subIdUsed,
            cached: true,
          };
        }
      }

      try {
        const generated = accesstradeService
          ? await accesstradeService.generateLink({
              originalUrl: normalizedUrl,
              subIdCode: job.data.subIdCode,
              campaignId: job.data.campaignId,
            })
          : await playwrightGenerator!.generateLink({
              originalUrl: normalizedUrl,
              subIdCode: job.data.subIdCode,
            });

        const saved = await linkRepo.create({
          userId: job.data.userId,
          originalUrl: generated.normalizedUrl,
          shortAffUrl: generated.shortAffUrl,
          subIdUsed: generated.subIdUsed,
        });

        return {
          linkId: saved.id,
          originalUrl: saved.originalUrl,
          shortAffUrl: saved.shortAffUrl,
          subIdUsed: saved.subIdUsed,
          cached: false,
          preview: 'preview' in generated ? (generated.preview as LinkCashbackPreview | undefined) : undefined,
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
      // Strictly sequential for Playwright anti-bot; API mode can process faster
      concurrency: provider === 'accesstrade' ? 5 : 1,
      drainDelay: 30,
      stalledInterval: 60_000,
      limiter: provider === 'accesstrade'
        ? { max: 10, duration: 1000 }
        : { max: 1, duration: 2000 },
    }
  );

  worker.on('completed', (job, result) => {
    logger.info(
      { jobId: job.id, userId: job.data.userId, shortAffUrl: result.shortAffUrl, cached: result.cached },
      'Link generation job completed'
    );
  });

  worker.on('failed', async (job, err) => {
    logger.error(
      { jobId: job?.id, userId: job?.data.userId, err },
      'Link generation job failed'
    );
    const maxAttempts = job?.opts.attempts ?? 1;
    if (job && job.attemptsMade >= maxAttempts && !(err instanceof UnrecoverableError)) {
      await notifier.sendAlert({
        type: 'LINK_GEN_FAILED',
        title: 'Link Generation Job Failed',
        message: `Job ${job.id} for userId=${job.data.userId} failed after ${job.attemptsMade} attempts: ${err.message}`,
        dedupKey: 'LINK_GEN_FAILED',
      });
    }
  });

  return worker;
}
