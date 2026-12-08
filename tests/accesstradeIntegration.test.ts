import { describe, expect, it, vi } from 'vitest';
import { AccesstradeClient } from '../src/accesstrade/accesstradeClient.js';
import { AccesstradeConversionFetcher } from '../src/accesstrade/accesstradeConversionFetcher.js';
import { AccesstradeApiError } from '../src/accesstrade/accesstradeErrors.js';
import { AccesstradeLinkService } from '../src/accesstrade/accesstradeLinkService.js';
import { detectMerchantPlatform, normalizeProductUrl } from '../src/services/urlNormalizer.js';

describe('urlNormalizer multi-platform', () => {
  it('detects platforms and strips tracking params', () => {
    expect(detectMerchantPlatform('https://shopee.vn/ao-thun-i.123.456?utm_source=fb')).toBe('shopee');
    expect(detectMerchantPlatform('https://www.lazada.vn/products/abc-i123.html?fbclid=123')).toBe('lazada');
    expect(detectMerchantPlatform('https://tiki.vn/sach-hay-p123.html?utm_medium=cpc')).toBe('tiki');
    expect(detectMerchantPlatform('https://vt.tiktok.com/ZSN12345/')).toBe('tiktokshop');

    expect(
      normalizeProductUrl('https://www.lazada.vn/products/abc-i123.html?fbclid=xyz&utm_source=test')
    ).toBe('https://www.lazada.vn/products/abc-i123.html');
  });
});

describe('AccesstradeClient', () => {
  it('sends Token auth header and retries on 429 / soft timeout', async () => {
    let calls = 0;
    const sleepFn = vi.fn(async () => {});
    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Token test-token');

      if (calls === 1) {
        return new Response(
          JSON.stringify({ success: false, message: 'Rate limit exceeded', retry_after: 1 }),
          { status: 429, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (calls === 2) {
        return new Response(
          JSON.stringify({ success: false, message: 'Query exceeded maximum execution time' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ data: [{ id: '123', name: 'Shopee' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const client = new AccesstradeClient({
      token: 'test-token',
      baseBackoffMs: 10,
      fetchFn,
      sleepFn,
    });

    const res = await client.getCampaigns({ approval: 'successful' });
    expect(calls).toBe(3);
    expect(sleepFn).toHaveBeenCalledTimes(2);
    expect(res.data).toHaveLength(1);
  });

  it('throws non-retryable error on 403', async () => {
    const fetchFn = vi.fn(async () => {
      return new Response(JSON.stringify({ message: 'Invalid token' }), { status: 403 });
    }) as unknown as typeof fetch;

    const client = new AccesstradeClient({
      token: 'bad-token',
      fetchFn,
      sleepFn: async () => {},
    });

    await expect(client.getCampaigns()).rejects.toMatchObject({
      name: 'AccesstradeApiError',
      statusCode: 403,
      retryable: false,
    });
  });
});

describe('AccesstradeLinkService', () => {
  it('auto-resolves campaign and creates tracking link with subIdCode', async () => {
    const mockClient = {
      getCampaigns: vi.fn(async () => ({
        data: [
          { id: '4348614231480407268', name: 'Shopee VN', merchant: 'shopee_vn', status: 1 },
        ],
      })),
      createTrackingLink: vi.fn(async () => ({
        success: true,
        data: {
          success_link: [{ short_link: 'https://shorten.asia/abc123' }],
        },
      })),
      createTikTokTrackingLink: vi.fn(async () => ({
        data: {
          aff_short_url: 'https://vt.tiktok.com/aff123',
          aff_url: 'https://www.tiktok.com/aff123',
          status: true,
        },
      })),
    } as unknown as AccesstradeClient;

    const service = new AccesstradeLinkService(mockClient);

    const shopeeLink = await service.generateLink({
      originalUrl: 'https://shopee.vn/san-pham-i.11.22?utm_source=fb',
      subIdCode: 'u1001',
    });
    expect(shopeeLink.shortAffUrl).toBe('https://shorten.asia/abc123');
    expect(shopeeLink.campaignId).toBe('4348614231480407268');
    expect(shopeeLink.normalizedUrl).toBe('https://shopee.vn/san-pham-i.11.22');

    const tiktokLink = await service.generateLink({
      originalUrl: 'https://vt.tiktok.com/ZSN12345/',
      subIdCode: 'u1001',
    });
    expect(tiktokLink.shortAffUrl).toBe('https://vt.tiktok.com/aff123');
    expect(tiktokLink.platform).toBe('tiktokshop');
  });

  it('throws AccesstradeApiError when no campaign matches and no default is set', async () => {
    const mockClient = {
      getCampaigns: vi.fn(async () => ({ data: [] })),
    } as unknown as AccesstradeClient;

    const service = new AccesstradeLinkService(mockClient, '');
    await expect(
      service.generateLink({ originalUrl: 'https://tiki.vn/sp-p123.html', subIdCode: 'u1001' })
    ).rejects.toBeInstanceOf(AccesstradeApiError);
  });
});

describe('AccesstradeConversionFetcher', () => {
  it('maps order-list items into ParsedConversionRow', async () => {
    const mockClient = {
      getOrderList: vi.fn(async () => ({
        data: [
          {
            order_id: 'AT-ORD-1',
            billing: 250000,
            pub_commission: 15000,
            order_pending: 1,
            order_approved: 0,
            order_reject: 0,
            utm_content: 'u1001',
          },
          {
            order_id: 'AT-ORD-2',
            billing: 100000,
            pub_commission: 8000,
            order_pending: 0,
            order_approved: 1,
            order_reject: 0,
            sub1: 'u1002',
          },
        ],
      })),
    } as unknown as AccesstradeClient;

    const fetcher = new AccesstradeConversionFetcher(mockClient, 'order-list', 7);
    const result = await fetcher.fetchConversions();

    expect(result.source).toBe('accesstrade_order_list');
    expect(result.rows).toEqual([
      {
        shopeeOrderId: 'AT-ORD-1',
        subId1: 'u1001',
        orderAmount: 250000,
        totalCommission: 15000,
        status: 'PENDING',
        rawStatus: 'pending:1',
      },
      {
        shopeeOrderId: 'AT-ORD-2',
        subId1: 'u1002',
        orderAmount: 100000,
        totalCommission: 8000,
        status: 'APPROVED',
        rawStatus: 'approved:1',
      },
    ]);
  });

  it('maps transactions items into ParsedConversionRow', async () => {
    const mockClient = {
      getTransactions: vi.fn(async () => ({
        data: [
          {
            conversion_id: 998877,
            transaction_value: 500000,
            commission: 25000,
            is_confirmed: 0,
            reason_reject: 'Customer cancelled',
            _utm_content: 'u1005',
          },
        ],
      })),
    } as unknown as AccesstradeClient;

    const fetcher = new AccesstradeConversionFetcher(mockClient, 'transactions', 7);
    const result = await fetcher.fetchConversions();

    expect(result.source).toBe('accesstrade_transactions');
    expect(result.rows).toEqual([
      {
        shopeeOrderId: '998877',
        subId1: 'u1005',
        orderAmount: 500000,
        totalCommission: 25000,
        status: 'REJECTED',
        rawStatus: 'Customer cancelled',
      },
    ]);
  });
});
