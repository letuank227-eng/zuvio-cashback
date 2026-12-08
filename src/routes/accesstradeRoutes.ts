import { Router } from 'express';
import { AccesstradeClient } from '../accesstrade/accesstradeClient.js';
import { AccesstradeApiError } from '../accesstrade/accesstradeErrors.js';
import { asyncHandler } from './middleware.js';

export function createAccesstradeRoutes(deps: {
  client?: AccesstradeClient;
} = {}): Router {
  const router = Router();
  const client = deps.client ?? new AccesstradeClient();
  let cashbackForbidden = false;
  const responseCache = new Map<string, { data: unknown; expiresAt: number }>();

  function getCached<T>(key: string): T | null {
    const entry = responseCache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      responseCache.delete(key);
      return null;
    }
    return entry.data as T;
  }

  function setCached(key: string, data: unknown, ttlMs: number): void {
    responseCache.set(key, { data, expiresAt: Date.now() + ttlMs });
  }

  function handleAccesstradeRouteError(err: unknown, res: { status: (code: number) => { json: (body: unknown) => void } }): boolean {
    if (err instanceof AccesstradeApiError) {
      const status = err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 502;
      const publicMessage =
        err.statusCode === 429 || err.retryable
          ? 'Hệ thống đang bận, vui lòng chờ 5-10 giây rồi bấm lại.'
          : 'Không thể xử lý yêu cầu lúc này, vui lòng chờ 5-10 giây rồi thử lại.';
      res.status(status).json({
        error: publicMessage,
        retryable: err.retryable,
      });
      return true;
    }
    return false;
  }

  router.get(
    ['/api/cashback/stores', '/api/accesstrade/campaigns'],
    asyncHandler(async (req, res) => {
      try {
        const mode = req.query.mode === 'all' ? 'all' : 'cashback';
        const page = req.query.page ? Number(req.query.page) : 1;
        const pageSize = req.query.pageSize ? Number(req.query.pageSize) : 20;
        const cacheKey = `campaigns:${mode}:${page}:${pageSize}:${req.query.approval ?? ''}:${req.query.campaignId ?? ''}:${req.query.categoryId ?? ''}`;
        const cached = getCached(cacheKey);
        if (cached) {
          res.json(cached);
          return;
        }

        if (mode === 'all' || cashbackForbidden) {
          const data = await client.getCampaigns({
            approval: typeof req.query.approval === 'string' ? req.query.approval : 'successful',
            campaign_id: typeof req.query.campaignId === 'string' ? req.query.campaignId : undefined,
            limit: Math.min(pageSize, 50),
            page,
          });
          setCached(cacheKey, data, 10 * 60_000);
          res.json(data);
          return;
        }

        try {
          const data = await client.getCashbackCampaigns({
            page,
            page_size: pageSize,
            category_id: typeof req.query.categoryId === 'string' ? req.query.categoryId : undefined,
            sort_by:
              req.query.sortBy === 'min_commission' || req.query.sortBy === 'max_commission'
                ? req.query.sortBy
                : undefined,
            sort_order:
              req.query.sortOrder === 'asc' || req.query.sortOrder === 'desc'
                ? req.query.sortOrder
                : undefined,
          });
          setCached(cacheKey, data, 10 * 60_000);
          res.json(data);
        } catch (cashbackErr) {
          if (cashbackErr instanceof AccesstradeApiError && (cashbackErr.statusCode === 401 || cashbackErr.statusCode === 403)) {
            cashbackForbidden = true;
            const fallback = await client.getCampaigns({
              approval: 'successful',
              limit: Math.min(pageSize, 50),
              page,
            });
            setCached(cacheKey, fallback, 10 * 60_000);
            res.json(fallback);
            return;
          }
          throw cashbackErr;
        }
      } catch (err) {
        if (!handleAccesstradeRouteError(err, res)) throw err;
      }
    })
  );

  router.get(
    ['/api/cashback/vouchers', '/api/accesstrade/vouchers'],
    asyncHandler(async (req, res) => {
      try {
        const type = typeof req.query.type === 'string' ? req.query.type.trim() : '';
        const iconText = typeof req.query.keyword === 'string' ? req.query.keyword.trim() : '';
        const merchant = typeof req.query.merchant === 'string' ? req.query.merchant.trim() : '';
        const limit = req.query.limit ? Math.min(Math.max(Number(req.query.limit), 1), 50) : 20;

        const cacheKey = `vouchers:${type}:${iconText}:${merchant}:${limit}`;
        const cached = getCached(cacheKey);
        if (cached) {
          res.json(cached);
          return;
        }

        if (type === 'merchants') {
          const data = await client.getVoucherMerchants();
          setCached(cacheKey, data, 5 * 60_000);
          res.json(data);
          return;
        }
        if (merchant.toLowerCase() === 'shopee') {
          const shopeeOffers = await client.getActiveOffers({
            domain: 'shopee.vn',
            status: 1,
            limit,
          });
          setCached(cacheKey, shopeeOffers, 5 * 60_000);
          res.json(shopeeOffers);
          return;
        }
        const merchantIdMap: Record<string, string> = {
          tikivn: '4348611690224153209',
          tiki: '4348611690224153209',
        };
        const mappedMerchant = merchant ? (merchantIdMap[merchant.toLowerCase()] ?? merchant) : undefined;
        const [couponsRes, shopeeRes] = await Promise.all([
          client.getCoupons({
            icon_text: iconText || undefined,
            merchant: mappedMerchant,
            limit,
          }),
          !mappedMerchant && !iconText
            ? client.getActiveOffers({ domain: 'shopee.vn', status: 1, limit: Math.min(limit, 20) }).catch(() => ({ data: [] }))
            : Promise.resolve({ data: [] }),
        ]);

        const merged = [
          ...(Array.isArray(couponsRes.data) ? couponsRes.data : []),
          ...(Array.isArray(shopeeRes.data) ? shopeeRes.data : []),
        ];
        const result = { ...couponsRes, data: merged };
        setCached(cacheKey, result, 5 * 60_000);
        res.json(result);
      } catch (err) {
        if (!handleAccesstradeRouteError(err, res)) throw err;
      }
    })
  );

  router.get(
    '/api/accesstrade/top-products',
    asyncHandler(async (req, res) => {
      try {
        const data = await client.getTopProducts({
          date_from: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
          date_to: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
          merchant: typeof req.query.merchant === 'string' ? req.query.merchant : undefined,
        });
        res.json(data);
      } catch (err) {
        if (!handleAccesstradeRouteError(err, res)) throw err;
      }
    })
  );

  router.get(
    ['/api/cashback/tiktok/products', '/api/accesstrade/tiktok/products'],
    asyncHandler(async (req, res) => {
      try {
        const sortField =
          typeof req.query.sortField === 'string'
            ? (req.query.sortField as
                | 'RECOMMENDED'
                | 'BEST_SELLERS'
                | 'LOW_PRICE'
                | 'HIGH_PRICE'
                | 'NEWLY_RELEASED'
                | 'HIGH_COMMISSION_RATE')
            : 'RECOMMENDED';
        const limit = req.query.limit ? Math.min(Math.max(Number(req.query.limit), 1), 50) : 10;
        const q = typeof req.query.q === 'string' ? req.query.q : '';
        const pageToken = typeof req.query.pageToken === 'string' ? req.query.pageToken : '';
        const productIds = typeof req.query.productIds === 'string' ? req.query.productIds : '';
        const cacheKey = `tiktok:${sortField}:${limit}:${q}:${pageToken}:${productIds}`;
        const cached = getCached(cacheKey);
        if (cached) {
          res.json(cached);
          return;
        }

        const data = await client.searchTikTokProducts({
          sort_field: sortField,
          limit,
          title_keywords: q || undefined,
          page_token: pageToken || undefined,
          product_ids: productIds || undefined,
        });
        setCached(cacheKey, data, 5 * 60_000);
        res.json(data);
      } catch (err) {
        if (!handleAccesstradeRouteError(err, res)) throw err;
      }
    })
  );

  router.get(
    '/api/accesstrade/orders/:orderId/products',
    asyncHandler(async (req, res) => {
      try {
        const orderId = Array.isArray(req.params.orderId) ? req.params.orderId[0] : req.params.orderId;
        const merchant = typeof req.query.merchant === 'string' ? req.query.merchant.trim() : '';
        if (!orderId || !merchant) {
          res.status(400).json({ error: 'Both orderId param and merchant query param are required' });
          return;
        }
        const page = req.query.page ? Number(req.query.page) : 1;
        const limit = req.query.limit ? Number(req.query.limit) : 50;
        const data = await client.getOrderProducts({ order_id: orderId, merchant, page, limit });
        res.json(data);
      } catch (err) {
        if (!handleAccesstradeRouteError(err, res)) throw err;
      }
    })
  );

  return router;
}
