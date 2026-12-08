import { describe, expect, it } from 'vitest';
import { normalizeShopeeUrl } from '../src/services/urlNormalizer.js';

describe('normalizeShopeeUrl', () => {
  it('strips tracking query params and hash from Shopee product URLs', () => {
    const dirty =
      'http://Shopee.vn/Ao-Thun-Nam-Cotton-i.123456.987654321/?sp_atk=abc123&xptdk=def456&utm_source=facebook&utm_medium=cpc&fbclid=xyz#reviews';
    expect(normalizeShopeeUrl(dirty)).toBe(
      'https://shopee.vn/Ao-Thun-Nam-Cotton-i.123456.987654321'
    );
  });

  it('normalizes /product/shopId/itemId format cleanly', () => {
    const dirty = 'https://shopee.vn/product/111222/333444?smtt=0.123&gclid=test';
    expect(normalizeShopeeUrl(dirty)).toBe('https://shopee.vn/product/111222/333444');
  });

  it('preserves non-tracking search params while dropping tracking params', () => {
    const dirty =
      'https://shopee.vn/search?keyword=tai+nghe&utm_campaign=sale&page=2&af_siteid=99';
    expect(normalizeShopeeUrl(dirty)).toBe(
      'https://shopee.vn/search?keyword=tai+nghe&page=2'
    );
  });

  it('accepts Shopee short links and removes tracking params', () => {
    expect(normalizeShopeeUrl('https://vn.shp.ee/AbCd123?utm_source=zalo')).toBe(
      'https://vn.shp.ee/AbCd123'
    );
  });

  it('rejects non-Shopee domains and invalid URLs', () => {
    expect(() => normalizeShopeeUrl('')).toThrow();
    expect(() => normalizeShopeeUrl('not-a-url')).toThrow();
    expect(() => normalizeShopeeUrl('https://evil.com/shopee.vn/item')).toThrow(/Unsupported domain/);
    expect(() => normalizeShopeeUrl('javascript:alert(1)')).toThrow();
  });
});
