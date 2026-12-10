import type { Queue, QueueEvents } from 'bullmq';
import { Router } from 'express';
import { z } from 'zod';
import { AccesstradeLinkService } from '../accesstrade/accesstradeLinkService.js';
import { env } from '../config/env.js';
import { AffiliateLinkRepository } from '../db/repositories/affiliateLinkRepository.js';
import { UserRepository } from '../db/repositories/userRepository.js';
import type { LinkGenerateJobData, LinkGenerateJobResult } from '../queues/linkGeneratorQueue.js';
import { notifyOrderBotLinkCreated } from '../services/telegramBotService.js';
import {
  detectMerchantPlatform,
  normalizeProductUrl,
  normalizeShopeeUrl,
} from '../services/urlNormalizer.js';
import { asyncHandler, parsePositiveIntParam } from './middleware.js';

const generateLinkSchema = z.object({
  userId: z.coerce.number().int().positive(),
  originalUrl: z.string().trim().min(1),
  campaignId: z.string().trim().min(1).optional(),
  forceRefresh: z.boolean().optional().default(false),
  wait: z.boolean().optional().default(false),
});

export function createLinkRoutes(deps: {
  linkQueue?: Queue<LinkGenerateJobData, LinkGenerateJobResult>;
  linkQueueEvents?: QueueEvents;
  userRepo?: UserRepository;
  linkRepo?: AffiliateLinkRepository;
}): Router {
  const router = Router();
  const userRepo = deps.userRepo ?? new UserRepository();
  const linkRepo = deps.linkRepo ?? new AffiliateLinkRepository();

  router.post(
    '/api/links/generate',
    asyncHandler(async (req, res) => {
      const payload = generateLinkSchema.parse(req.body);
      let normalizedUrl: string;
      try {
        normalizedUrl =
          env.AFFILIATE_PROVIDER === 'accesstrade'
            ? normalizeProductUrl(payload.originalUrl, {
                allowOtherDomains: Boolean(payload.campaignId),
              })
            : normalizeShopeeUrl(payload.originalUrl);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        const lower = msg.toLowerCase();
        let friendly = 'Link sản phẩm không hợp lệ. Vui lòng dán đúng đường dẫn bắt đầu bằng https://.';
        if (lower.includes('unsupported domain')) {
          friendly =
            'Tên miền này chưa được hỗ trợ hoàn tiền. Vui lòng dán link từ Shopee, Lazada, Tiki, TikTok Shop hoặc Sendo.';
        }
        res.status(400).json({ error: friendly });
        return;
      }

      const user = await userRepo.findById(payload.userId);
      if (!user) {
        res.status(404).json({ error: 'Không tìm thấy tài khoản người dùng.' });
        return;
      }

      if (!payload.forceRefresh) {
        const cached = await linkRepo.findLatestByUserAndOriginalUrl(user.id, normalizedUrl);
        if (cached) {
          await linkRepo.incrementClickCount?.(cached.id).catch(() => {});
          const platform = detectMerchantPlatform(normalizedUrl);
          const realPreview =
            env.AFFILIATE_PROVIDER === 'accesstrade' &&
            env.ACCESSTRADE_API_TOKEN &&
            platform === 'tiktokshop'
              ? await new AccesstradeLinkService().fetchTikTokProductPreview(normalizedUrl).catch(() => null)
              : null;

          await notifyOrderBotLinkCreated({
            userId: user.id,
            fullName: user.fullName,
            email: user.email,
            phone: user.phone,
            subIdCode: user.subIdCode,
            platform,
            originalUrl: cached.originalUrl,
            cached: true,
          }).catch(() => {});

          res.status(200).json({
            linkId: cached.id,
            originalUrl: cached.originalUrl,
            shortAffUrl: cached.shortAffUrl,
            subIdUsed: cached.subIdUsed,
            cached: true,
            preview: realPreview ?? {
              platform,
              note: `Sàn ${platform.toUpperCase()} · Hoàn tiền theo tỷ lệ ngành hàng của sàn (tự động cập nhật khi có đơn).`,
            },
          });
          return;
        }
      }

      if (!deps.linkQueue) {
        try {
          const generated = await new AccesstradeLinkService().generateLink({
            originalUrl: normalizedUrl,
            subIdCode: user.subIdCode,
            campaignId: payload.campaignId,
          });
          const saved = await linkRepo.create({
            userId: user.id,
            originalUrl: generated.normalizedUrl,
            shortAffUrl: generated.shortAffUrl,
            subIdUsed: generated.subIdUsed,
          });
          await notifyOrderBotLinkCreated({
            userId: user.id,
            fullName: user.fullName,
            email: user.email,
            phone: user.phone,
            subIdCode: saved.subIdUsed,
            platform: detectMerchantPlatform(saved.originalUrl),
            originalUrl: saved.originalUrl,
            cached: false,
          }).catch(() => {});

          res.status(201).json({
            linkId: saved.id,
            originalUrl: saved.originalUrl,
            shortAffUrl: saved.shortAffUrl,
            subIdUsed: saved.subIdUsed,
            cached: false,
            preview: generated.preview,
          });
        } catch (err) {
          const rawMsg = err instanceof Error ? err.message : String(err);
          const lowerMsg = rawMsg.toLowerCase();
          let publicError = 'Hệ thống đang bận, vui lòng chờ 5-10 giây rồi bấm lại.';
          if (
            lowerMsg.includes('product_not_eligible') ||
            lowerMsg.includes('affiliate center') ||
            lowerMsg.includes('precondition required')
          ) {
            publicError =
              'Sản phẩm hoặc shop này hiện không tham gia chương trình hoàn tiền. Vui lòng chọn sản phẩm khác!';
          } else if (lowerMsg.includes('link_tracking_failed')) {
            publicError =
              'Không thể gắn mã theo dõi hoàn tiền cho link này. Vui lòng dán link chi tiết của sản phẩm thay vì link rút gọn.';
          } else if (
            lowerMsg.includes('no_approved_campaign') ||
            lowerMsg.includes('no approved') ||
            lowerMsg.includes('campaign found')
          ) {
            publicError =
              'Sàn này hiện chưa mở chương trình hoàn tiền trên hệ thống. Vui lòng chọn sàn khác (Lazada, Tiki, TikTok Shop).';
          } else if (lowerMsg.includes('invalid token') || lowerMsg.includes('not configured')) {
            publicError = 'Hệ thống tạo link đang tạm bảo trì. Vui lòng thử lại sau ít phút.';
          }
          res.status(503).json({ error: publicError });
        }
        return;
      }

      const job = await deps.linkQueue.add('generate-affiliate-link', {
        userId: user.id,
        originalUrl: normalizedUrl,
        subIdCode: user.subIdCode,
        campaignId: payload.campaignId,
        forceRefresh: payload.forceRefresh,
      });

      if (payload.wait && deps.linkQueueEvents) {
        try {
          const result = await job.waitUntilFinished(deps.linkQueueEvents, 25_000);
          await notifyOrderBotLinkCreated({
            userId: user.id,
            fullName: user.fullName,
            email: user.email,
            phone: user.phone,
            subIdCode: result.subIdUsed ?? user.subIdCode,
            platform: detectMerchantPlatform(result.originalUrl ?? normalizedUrl),
            originalUrl: result.originalUrl ?? normalizedUrl,
            cached: false,
          }).catch(() => {});

          res.status(201).json({
            jobId: job.id,
            ...result,
          });
          return;
        } catch (err) {
          const rawMsg = err instanceof Error ? err.message : String(err);
          const lowerMsg = rawMsg.toLowerCase();
          if (lowerMsg.includes('timed out')) {
            res.status(202).json({
              jobId: job.id,
              status: 'queued',
              statusUrl: `/api/links/jobs/${job.id}`,
            });
            return;
          }
          let publicError = 'Hệ thống đang bận, vui lòng chờ 5-10 giây rồi bấm lại.';
          if (
            lowerMsg.includes('product_not_eligible') ||
            lowerMsg.includes('affiliate center') ||
            lowerMsg.includes('precondition required')
          ) {
            publicError =
              'Sản phẩm hoặc shop này hiện không tham gia chương trình hoàn tiền. Vui lòng chọn sản phẩm khác!';
          } else if (lowerMsg.includes('link_tracking_failed')) {
            publicError =
              'Không thể gắn mã theo dõi hoàn tiền cho link này. Vui lòng dán link chi tiết của sản phẩm thay vì link rút gọn.';
          } else if (lowerMsg.includes('no_approved_campaign') || lowerMsg.includes('no approved') || lowerMsg.includes('campaign found')) {
            publicError =
              'Sàn này hiện chưa mở chương trình hoàn tiền trên hệ thống. Vui lòng chọn sàn khác (Lazada, Tiki, TikTok Shop).';
          } else if (lowerMsg.includes('invalid token') || lowerMsg.includes('not configured')) {
            publicError = 'Hệ thống tạo link đang tạm bảo trì. Vui lòng thử lại sau ít phút.';
          }
          res.status(503).json({
            jobId: job.id,
            error: publicError,
          });
          return;
        }
      }

      res.status(202).json({
        jobId: job.id,
        status: 'queued',
        normalizedUrl,
        subIdUsed: user.subIdCode,
        statusUrl: `/api/links/jobs/${job.id}`,
      });
    })
  );

  router.get(
    '/api/links/jobs/:jobId',
    asyncHandler(async (req, res) => {
      const jobId = Array.isArray(req.params.jobId) ? req.params.jobId[0] : req.params.jobId;
      if (!jobId) {
        res.status(400).json({ error: 'Thiếu mã tiến trình xử lý.' });
        return;
      }
      if (!deps.linkQueue) {
        res.status(404).json({ error: 'Không sử dụng hàng đợi nền trên chế độ serverless.' });
        return;
      }
      const job = await deps.linkQueue.getJob(jobId);
      if (!job) {
        res.status(404).json({ error: 'Không tìm thấy tiến trình xử lý, vui lòng thử lại.' });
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

  router.get(
    '/api/users/:id/links',
    asyncHandler(async (req, res) => {
      const userId = parsePositiveIntParam(req.params.id, 'user id');
      const limit = Math.min(Math.max(Number(req.query.limit ?? 50), 1), 100);
      const offset = Math.max(Number(req.query.offset ?? 0), 0);
      const links = await linkRepo.listByUserId(userId, limit, offset);
      res.json({ items: links, limit, offset });
    })
  );

  router.post(
    '/api/links/:id/click',
    asyncHandler(async (req, res) => {
      const linkId = parsePositiveIntParam(req.params.id, 'link id');
      await linkRepo.incrementClickCount?.(linkId).catch(() => {});
      res.json({ ok: true });
    })
  );

  return router;
}
