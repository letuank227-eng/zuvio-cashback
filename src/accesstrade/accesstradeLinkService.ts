import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { roundMoney } from '../db/types.js';
import {
  detectMerchantPlatform,
  normalizeProductUrl,
  type MerchantPlatform,
} from '../services/urlNormalizer.js';
import { AccesstradeClient } from './accesstradeClient.js';
import { AccesstradeApiError } from './accesstradeErrors.js';
import type { AccesstradeCampaign } from './accesstradeTypes.js';

export interface GenerateAccesstradeLinkInput {
  originalUrl: string;
  subIdCode: string;
  campaignId?: string;
}

export interface LinkCashbackPreview {
  platform: MerchantPlatform;
  productTitle?: string;
  productPrice?: number;
  commissionRate?: number;
  estimatedCashback?: number;
  note: string;
}

export interface GeneratedAccesstradeLinkResult {
  normalizedUrl: string;
  shortAffUrl: string;
  subIdUsed: string;
  platform: MerchantPlatform;
  campaignId?: string;
  preview?: LinkCashbackPreview;
}

function extractAffiliateUrlFromResponse(payload: Record<string, unknown>): string | null {
  const data = (payload.data && typeof payload.data === 'object'
    ? (payload.data as Record<string, unknown>)
    : payload) as Record<string, unknown>;

  const directCandidates = [
    data.aff_short_url,
    data.short_link,
    data.short_url,
    data.aff_url,
    data.aff_link,
    payload.aff_short_url,
    payload.short_link,
    payload.aff_url,
  ];
  for (const candidate of directCandidates) {
    if (typeof candidate === 'string' && candidate.startsWith('http')) {
      return candidate;
    }
  }

  const arrayKeys = ['success_link', 'link_callback', 'links', 'data'];
  for (const key of arrayKeys) {
    const arr = data[key] ?? payload[key];
    if (Array.isArray(arr) && arr.length > 0) {
      const first = arr[0];
      if (typeof first === 'string' && first.startsWith('http')) {
        return first;
      }
      if (first && typeof first === 'object') {
        const item = first as Record<string, unknown>;
        for (const field of ['short_link', 'aff_short_url', 'aff_url', 'aff_link', 'url']) {
          const val = item[field];
          if (typeof val === 'string' && val.startsWith('http')) {
            return val;
          }
        }
      }
    }
  }

  return null;
}

export class AccesstradeLinkService {
  private cachedCampaigns: { items: AccesstradeCampaign[]; fetchedAt: number } | null = null;
  private readonly campaignCacheTtlMs = 15 * 60_000;

  constructor(
    private readonly client: AccesstradeClient = new AccesstradeClient(),
    private readonly defaultCampaignId: string = env.ACCESSTRADE_DEFAULT_CAMPAIGN_ID,
    private readonly shortDomain: string = env.ACCESSTRADE_SHORT_DOMAIN
  ) {}

  private async getApprovedCampaigns(): Promise<AccesstradeCampaign[]> {
    const now = Date.now();
    if (this.cachedCampaigns && now - this.cachedCampaigns.fetchedAt < this.campaignCacheTtlMs) {
      return this.cachedCampaigns.items;
    }

    const items: AccesstradeCampaign[] = [];
    const limit = 50;
    for (let page = 1; page <= 10; page += 1) {
      const res = await this.client.getCampaigns({ approval: 'successful', limit, page });
      const batch = Array.isArray(res.data) ? res.data : [];
      items.push(...batch);
      if (batch.length < limit) break;
    }

    this.cachedCampaigns = { items, fetchedAt: now };
    return items;
  }

  private async resolveCampaignId(
    platform: MerchantPlatform,
    normalizedUrl: string,
    explicitCampaignId?: string
  ): Promise<string> {
    if (explicitCampaignId) {
      return explicitCampaignId;
    }

    const campaigns = await this.getApprovedCampaigns();
    const hostname = new URL(normalizedUrl).hostname.toLowerCase();

    const matched = campaigns.find((c) => {
      if (c.status !== undefined && c.status !== 1) return false;
      const merchant = (c.merchant ?? '').toLowerCase();
      const name = (c.name ?? '').toLowerCase();
      const url = (c.url ?? '').toLowerCase();

      if (platform !== 'other') {
        if (merchant.includes(platform) || name.includes(platform)) return true;
      }
      return Boolean(url && (url.includes(hostname) || hostname.includes(merchant)));
    });

    if (matched?.id) {
      return String(matched.id);
    }

    if (this.defaultCampaignId) {
      return this.defaultCampaignId;
    }

    throw new AccesstradeApiError(
      `NO_APPROVED_CAMPAIGN:${platform}`,
      { statusCode: 400, retryable: false }
    );
  }

  async fetchTikTokProductPreview(normalizedUrl: string): Promise<LinkCashbackPreview | null> {
    const productIdMatch = normalizedUrl.match(/\/(?:view\/)?product\/(\d+)/i);
    const productId = productIdMatch?.[1];
    if (!productId) return null;

    const feedRes = await this.client
      .searchTikTokProducts({ product_ids: productId, limit: 1 })
      .catch(() => null);
    const feedData = (feedRes?.data && typeof feedRes.data === 'object'
      ? (feedRes.data as Record<string, unknown>)
      : undefined) as { products?: Array<Record<string, unknown>> } | undefined;
    const product = Array.isArray(feedData?.products) ? feedData.products[0] : undefined;
    if (!product) return null;

    const salesPrice = product.sales_price as Record<string, unknown> | undefined;
    const origPrice = product.original_price as Record<string, unknown> | undefined;
    const commObj = product.commission as Record<string, unknown> | undefined;
    const price = Number(salesPrice?.minimum_amount ?? origPrice?.minimum_amount ?? 0);
    const rate = Number(product.commission_rate ?? commObj?.rate ?? 0);
    const commAmount = Number(commObj?.amount ?? (price > 0 && rate > 0 ? price * rate : 0));
    const estimatedCashback = commAmount > 0 ? roundMoney(commAmount * env.CASHBACK_RATE) : 0;

    return {
      platform: 'tiktokshop',
      productTitle: typeof product.title === 'string' ? product.title : undefined,
      productPrice: price > 0 ? price : undefined,
      commissionRate: rate > 0 ? rate : undefined,
      estimatedCashback: estimatedCashback > 0 ? estimatedCashback : undefined,
      note:
        estimatedCashback > 0
          ? 'Ước tính theo giá niêm yết hiện tại (chưa trừ voucher của sàn).'
          : 'Hoàn tiền theo tỷ lệ sản phẩm khi đơn hàng hoàn tất.',
    };
  }

  async generateLink(input: GenerateAccesstradeLinkInput): Promise<GeneratedAccesstradeLinkResult> {
    const normalizedUrl = normalizeProductUrl(input.originalUrl, {
      allowOtherDomains: Boolean(input.campaignId),
    });
    const platform = detectMerchantPlatform(normalizedUrl);

    if (platform === 'tiktokshop') {
      const productIdMatch = normalizedUrl.match(/\/(?:view\/)?product\/(\d+)/i);
      const productId = productIdMatch?.[1];

      const [response, realPreview] = await Promise.all([
        this.client.createTikTokTrackingLink(
          {
            product_url: normalizedUrl,
            ...(productId ? { product_id: productId } : {}),
            sub_1: input.subIdCode,
            utm_content: input.subIdCode,
            utm_source: 'cashback_app',
          },
          true
        ),
        this.fetchTikTokProductPreview(normalizedUrl),
      ]);

      const shortAffUrl = extractAffiliateUrlFromResponse(response);
      if (!shortAffUrl) {
        const respMsg = typeof response.message === 'string' ? response.message.toLowerCase() : '';
        const respCode = (response as { code?: number }).code;
        const isNotEligible =
          respCode === 16666100 ||
          respMsg.includes('affiliate center') ||
          respMsg.includes('precondition required') ||
          respMsg.includes('not in') ||
          respMsg.includes('policy');
        throw new AccesstradeApiError(
          isNotEligible ? 'PRODUCT_NOT_ELIGIBLE_FOR_AFFILIATE' : 'LINK_TRACKING_FAILED',
          {
            statusCode: 400,
            retryable: false,
            responseBody: response,
          }
        );
      }

      const preview: LinkCashbackPreview = realPreview ?? {
        platform,
        note: 'Hoàn tiền theo tỷ lệ sản phẩm TikTok Shop khi đơn hàng hoàn tất.',
      };

      logger.info(
        { platform, subIdCode: input.subIdCode, shortAffUrl },
        'Generated ACCESSTRADE TikTok Shop tracking link'
      );

      return {
        normalizedUrl,
        shortAffUrl,
        subIdUsed: input.subIdCode,
        platform,
        preview,
      };
    }

    const campaignId = await this.resolveCampaignId(platform, normalizedUrl, input.campaignId);
    const response = await this.client.createTrackingLink({
      campaign_id: campaignId,
      urls: [normalizedUrl],
      url_enc: true,
      sub1: input.subIdCode,
      utm_content: input.subIdCode,
      utm_source: 'cashback_app',
      ...(this.shortDomain ? { short_domain: this.shortDomain } : {}),
    });

    const shortAffUrl = extractAffiliateUrlFromResponse(response);
    if (!shortAffUrl) {
      const dataObj =
        response.data && typeof response.data === 'object'
          ? (response.data as Record<string, unknown>)
          : {};
      const hasErrorLink = Array.isArray(dataObj.error_link) && dataObj.error_link.length > 0;
      const hasSuspendUrl = Array.isArray(dataObj.suspend_url) && dataObj.suspend_url.length > 0;
      throw new AccesstradeApiError(
        hasErrorLink || hasSuspendUrl
          ? 'PRODUCT_NOT_ELIGIBLE_FOR_AFFILIATE'
          : 'LINK_TRACKING_FAILED',
        { statusCode: 400, retryable: false, responseBody: response }
      );
    }

    logger.info(
      { platform, campaignId, subIdCode: input.subIdCode, shortAffUrl },
      'Generated ACCESSTRADE tracking link'
    );

    return {
      normalizedUrl,
      shortAffUrl,
      subIdUsed: input.subIdCode,
      platform,
      campaignId,
      preview: {
        platform,
        note: `Sàn ${platform.toUpperCase()} · Hoàn tiền theo tỷ lệ ngành hàng của sàn (tự động cập nhật khi có đơn).`,
      },
    };
  }
}
