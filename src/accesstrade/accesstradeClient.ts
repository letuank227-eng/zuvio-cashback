import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { AccesstradeApiError } from './accesstradeErrors.js';
import type {
  AccesstradeCampaign,
  AccesstradeCashbackCampaign,
  AccesstradeListResponse,
  AccesstradeOrderItem,
  AccesstradeOrderProduct,
  AccesstradeTransactionItem,
  CreateTikTokLinkInput,
  CreateTrackingLinkInput,
} from './accesstradeTypes.js';

export interface AccesstradeClientOptions {
  baseUrl?: string;
  token?: string;
  rateLimitPerMin?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
}

const RETRYABLE_HTTP_STATUSES = new Set([429, 502, 503, 504]);

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class AccesstradeClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly rateLimitPerMin: number;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly requestTimestamps: number[] = [];

  constructor(options: AccesstradeClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? env.ACCESSTRADE_API_BASE_URL).replace(/\/+$/, '');
    this.token = options.token ?? env.ACCESSTRADE_API_TOKEN;
    this.rateLimitPerMin = options.rateLimitPerMin ?? env.ACCESSTRADE_RATE_LIMIT_PER_MIN;
    this.maxRetries = options.maxRetries ?? 3;
    this.baseBackoffMs = options.baseBackoffMs ?? 2000;
    this.fetchFn = options.fetchFn ?? fetch;
    this.sleepFn = options.sleepFn ?? defaultSleep;
  }

  private assertToken(): void {
    if (!this.token) {
      throw new AccesstradeApiError('ACCESSTRADE_API_TOKEN is not configured', {
        statusCode: 401,
        retryable: false,
      });
    }
  }

  private async enforceRateLimit(): Promise<void> {
    if (this.rateLimitPerMin <= 0) return;

    const now = Date.now();
    const windowStart = now - 60_000;
    while (this.requestTimestamps.length > 0 && this.requestTimestamps[0]! < windowStart) {
      this.requestTimestamps.shift();
    }

    if (this.requestTimestamps.length >= this.rateLimitPerMin) {
      const oldest = this.requestTimestamps[0]!;
      const waitMs = Math.max(50, oldest + 60_000 - now + 50);
      logger.debug({ waitMs, rateLimitPerMin: this.rateLimitPerMin }, 'Throttling ACCESSTRADE API request');
      await this.sleepFn(waitMs);
    }

    this.requestTimestamps.push(Date.now());
  }

  private buildUrl(path: string, query?: Record<string, string | number | boolean | undefined>): string {
    const cleanPath = path.startsWith('/') ? path : `/${path}`;
    const url = new URL(`${this.baseUrl}${cleanPath}`);
    if (query) {
      for (const [key, val] of Object.entries(query)) {
        if (val !== undefined && val !== '') {
          url.searchParams.set(key, String(val));
        }
      }
    }
    return url.toString();
  }

  async request<T>(
    method: 'GET' | 'POST',
    path: string,
    options: {
      query?: Record<string, string | number | boolean | undefined>;
      body?: unknown;
    } = {}
  ): Promise<T> {
    this.assertToken();
    const url = this.buildUrl(path, options.query);

    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      await this.enforceRateLimit();

      try {
        const res = await this.fetchFn(url, {
          method,
          headers: {
            Authorization: `Token ${this.token}`,
            'Content-Type': 'application/json',
          },
          body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        });

        const text = await res.text();
        let json: Record<string, unknown> | undefined;
        try {
          json = text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
        } catch {
          json = undefined;
        }

        if (!res.ok) {
          const retryable = RETRYABLE_HTTP_STATUSES.has(res.status);
          const retryAfterHeader = res.headers.get('Retry-After');
          const retryAfterBody = typeof json?.retry_after === 'number' ? json.retry_after : undefined;
          const retryAfterSec = retryAfterBody ?? (retryAfterHeader ? Number(retryAfterHeader) : undefined);
          const retryAfterMs =
            retryAfterSec !== undefined && Number.isFinite(retryAfterSec)
              ? Math.max(500, retryAfterSec * 1000)
              : undefined;

          const errMsg =
            (typeof json?.message === 'string' && json.message) ||
            `ACCESSTRADE API error ${res.status} on ${method} ${path}`;

          const err = new AccesstradeApiError(errMsg, {
            statusCode: res.status,
            retryable,
            retryAfterMs,
            responseBody: json ?? text,
          });

          if (retryable && attempt < this.maxRetries) {
            const backoffMs = retryAfterMs ?? this.baseBackoffMs * 2 ** attempt;
            logger.warn(
              { path, status: res.status, attempt: attempt + 1, backoffMs },
              'Retryable ACCESSTRADE HTTP error; backing off'
            );
            await this.sleepFn(backoffMs);
            lastError = err;
            continue;
          }

          throw err;
        }

        // ACCESSTRADE can return HTTP 200 with {"success": false, "message": "Query exceeded maximum execution time..."}
        if (json && json.success === false) {
          const msg = typeof json.message === 'string' ? json.message : 'ACCESSTRADE returned success=false';
          const isTimeoutOrLimit =
            msg.toLowerCase().includes('timeout') ||
            msg.toLowerCase().includes('maximum execution time') ||
            msg.toLowerCase().includes('rate limit');

          const err = new AccesstradeApiError(msg, {
            statusCode: 504,
            retryable: isTimeoutOrLimit,
            responseBody: json,
          });

          if (isTimeoutOrLimit && attempt < this.maxRetries) {
            const backoffMs = this.baseBackoffMs * 2 ** attempt;
            logger.warn({ path, attempt: attempt + 1, backoffMs, msg }, 'ACCESSTRADE soft error; backing off');
            await this.sleepFn(backoffMs);
            lastError = err;
            continue;
          }

          throw err;
        }

        return (json ?? ({} as T)) as T;
      } catch (err) {
        if (err instanceof AccesstradeApiError) {
          if (!err.retryable || attempt >= this.maxRetries) {
            throw err;
          }
          lastError = err;
          continue;
        }

        lastError = err;
        if (attempt < this.maxRetries) {
          const backoffMs = this.baseBackoffMs * 2 ** attempt;
          logger.warn({ path, attempt: attempt + 1, backoffMs, err }, 'Network error calling ACCESSTRADE; backing off');
          await this.sleepFn(backoffMs);
          continue;
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  getCampaigns(params: {
    approval?: string;
    campaign_id?: string;
    limit?: number;
    page?: number;
  } = {}) {
    return this.request<AccesstradeListResponse<AccesstradeCampaign>>('GET', '/v1/campaigns', {
      query: params,
    });
  }

  getCashbackCampaigns(params: {
    page?: number;
    page_size?: number;
    category_id?: string;
    sort_by?: 'min_commission' | 'max_commission';
    sort_order?: 'asc' | 'desc';
    sort_by_category?: boolean;
  } = {}) {
    return this.request<AccesstradeListResponse<AccesstradeCashbackCampaign>>(
      'GET',
      '/v1/cashback/campaigns',
      { query: params }
    );
  }

  createTrackingLink(input: CreateTrackingLinkInput) {
    return this.request<Record<string, unknown>>('POST', '/v1/product_link/create', {
      body: input,
    });
  }

  createTikTokTrackingLink(input: CreateTikTokLinkInput, minify = true) {
    return this.request<Record<string, unknown>>('POST', '/v2/tiktokshop_product_feeds/create_link', {
      query: { minify },
      body: input,
    });
  }

  searchTikTokProducts(params: {
    sort_field?:
      | 'RECOMMENDED'
      | 'BEST_SELLERS'
      | 'LOW_PRICE'
      | 'HIGH_PRICE'
      | 'NEWLY_RELEASED'
      | 'HIGH_COMMISSION_RATE';
    limit?: number;
    title_keywords?: string;
    page_token?: string;
    product_ids?: string;
  } = {}) {
    return this.request<Record<string, unknown>>('GET', '/v2/tiktokshop_product_feeds', {
      query: params,
    });
  }

  getOrderList(params: {
    since: string;
    until: string;
    page?: number;
    limit?: number;
    status?: 0 | 1 | 2;
    merchant?: string;
    utm_source?: string;
    utm_medium?: string;
    utm_campaign?: string;
    utm_content?: string;
  }) {
    return this.request<AccesstradeListResponse<AccesstradeOrderItem>>('GET', '/v1/order-list', {
      query: params,
    });
  }

  getTransactions(params: {
    since?: string;
    until?: string;
    update_time_start?: string;
    update_time_end?: string;
    page?: number;
    limit?: number;
    offset?: number;
    status?: 0 | 1 | 2;
    conversion_id?: string;
  }) {
    return this.request<AccesstradeListResponse<AccesstradeTransactionItem>>('GET', '/v1/transactions', {
      query: params,
    });
  }

  getOrderProducts(params: {
    order_id: string;
    merchant: string;
    page?: number;
    limit?: number;
  }) {
    return this.request<AccesstradeListResponse<AccesstradeOrderProduct>>('GET', '/v1/order-products', {
      query: params,
    });
  }

  getOrderDetail(params: {
    order_id: string;
    merchant: string;
    page?: number;
    limit?: number;
  }) {
    return this.request<AccesstradeListResponse<Record<string, unknown>>>('GET', '/v1/orders_detail', {
      query: params,
    });
  }

  getProductDetail(params: {
    merchant: string;
    product_id: string;
    transaction_id: string;
  }) {
    return this.request<Record<string, unknown>>('GET', '/v1/product_detail', {
      query: params,
    });
  }

  getVoucherKeywords() {
    return this.request<AccesstradeListResponse<Record<string, unknown>>>(
      'GET',
      '/v1/offers_informations/keyword_list'
    );
  }

  getVoucherMerchants() {
    return this.request<AccesstradeListResponse<Record<string, unknown>>>(
      'GET',
      '/v1/offers_informations/merchant_list'
    );
  }

  getVoucherIconTexts(merchant: string) {
    return this.request<AccesstradeListResponse<Record<string, unknown>>>(
      'GET',
      '/v1/offers_informations/icontext_list',
      { query: { merchant } }
    );
  }

  getCoupons(params: { icon_text?: string; merchant?: string; limit?: number; page?: number } = {}) {
    return this.request<AccesstradeListResponse<Record<string, unknown>>>(
      'GET',
      '/v1/offers_informations/coupon',
      { query: params }
    );
  }

  getActiveOffers(params: {
    domain?: string;
    merchant?: string;
    coupon?: 0 | 1;
    status?: 0 | 1;
    limit?: number;
    page?: number;
  } = {}) {
    return this.request<AccesstradeListResponse<Record<string, unknown>>>(
      'GET',
      '/v1/offers_informations',
      { query: params }
    );
  }

  getTopProducts(params: { date_from?: string; date_to?: string; merchant?: string } = {}) {
    return this.request<AccesstradeListResponse<Record<string, unknown>>>('GET', '/v1/top_products', {
      query: params,
    });
  }

  getDatafeeds(params: {
    campaign?: string;
    domain?: string;
    page?: number;
    limit?: number;
    status_discount?: 0 | 1;
  } = {}) {
    return this.request<AccesstradeListResponse<Record<string, unknown>>>('GET', '/v1/datafeeds', {
      query: params,
    });
  }
}
