import type { Queue } from 'bullmq';
import { Router } from 'express';
import type {
  ConversionSyncJobData,
  ConversionSyncJobResult,
} from '../queues/conversionSyncQueue.js';
import { asyncHandler, requireAdminKey } from './middleware.js';

export function createJobRoutes(deps: {
  conversionSyncQueue: Queue<ConversionSyncJobData, ConversionSyncJobResult>;
}): Router {
  const router = Router();

  router.post(
    '/api/jobs/sync-conversions',
    requireAdminKey,
    asyncHandler(async (_req, res) => {
      const job = await deps.conversionSyncQueue.add('sync-conversions-manual', {
        trigger: 'manual',
      });
      res.status(202).json({
        jobId: job.id,
        status: 'queued',
        statusUrl: `/api/jobs/sync-conversions/${job.id}`,
      });
    })
  );

  router.get(
    '/api/jobs/sync-conversions/:jobId',
    requireAdminKey,
    asyncHandler(async (req, res) => {
      const jobId = Array.isArray(req.params.jobId) ? req.params.jobId[0] : req.params.jobId;
      if (!jobId) {
        res.status(400).json({ error: 'Missing jobId' });
        return;
      }
      const job = await deps.conversionSyncQueue.getJob(jobId);
      if (!job) {
        res.status(404).json({ error: `Job ${jobId} not found` });
        return;
      }

      const state = await job.getState();
      res.json({
        jobId: job.id,
        state,
        result: job.returnvalue ?? null,
        failedReason: job.failedReason ?? null,
      });
    })
  );

  return router;
}
