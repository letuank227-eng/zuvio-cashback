import { describe, expect, it } from 'vitest';
import {
  aggregateConversionsByOrder,
  mapShopeeStatus,
  parseConversionCsv,
  parseConversionJson,
  parseShopeeAmount,
} from '../src/services/conversionParser.js';

describe('conversionParser', () => {
  it('parses Vietnamese and US currency formats accurately', () => {
    expect(parseShopeeAmount('150,000')).toBe(150000);
    expect(parseShopeeAmount('150.000')).toBe(150000);
    expect(parseShopeeAmount('₫1.250.000')).toBe(1250000);
    expect(parseShopeeAmount('1,250.50')).toBe(1250.5);
    expect(parseShopeeAmount('1.250,50')).toBe(1250.5);
    expect(parseShopeeAmount('12345.67')).toBe(12345.67);
    expect(parseShopeeAmount('')).toBe(0);
  });

  it('maps Vietnamese and English order statuses to canonical enum', () => {
    expect(mapShopeeStatus('Đang chờ xử lý')).toBe('PENDING');
    expect(mapShopeeStatus('Pending')).toBe('PENDING');
    expect(mapShopeeStatus('Đã duyệt')).toBe('APPROVED');
    expect(mapShopeeStatus('Completed')).toBe('APPROVED');
    expect(mapShopeeStatus('Đã hủy')).toBe('REJECTED');
    expect(mapShopeeStatus('Invalid')).toBe('REJECTED');
  });

  it('parses Shopee Vietnamese CSV export with BOM and aggregates multi-item orders', () => {
    const csv = [
      '\uFEFFID đơn hàng,Sub_id1,Giá trị đơn hàng,Tổng hoa hồng,Trạng thái đơn hàng',
      '"240101ABC123","u1001","200,000","10,000","Đang chờ xử lý"',
      '"240101ABC123","u1001","100,000","5,000","Đang chờ xử lý"',
      '"240101XYZ999","u1002","500.000","25.000","Đã duyệt"',
      '"240101CANCEL","u1001","120,000","6,000","Đã hủy"',
    ].join('\n');

    const parsed = parseConversionCsv(csv);
    expect(parsed).toHaveLength(4);

    const aggregated = aggregateConversionsByOrder(parsed);
    expect(aggregated).toHaveLength(3);

    const first = aggregated.find((r) => r.shopeeOrderId === '240101ABC123');
    expect(first).toEqual({
      shopeeOrderId: '240101ABC123',
      subId1: 'u1001',
      orderAmount: 300000,
      totalCommission: 15000,
      status: 'PENDING',
      rawStatus: 'Đang chờ xử lý, Đang chờ xử lý',
    });

    const second = aggregated.find((r) => r.shopeeOrderId === '240101XYZ999');
    expect(second?.status).toBe('APPROVED');
    expect(second?.totalCommission).toBe(25000);
  });

  it('parses English CSV headers', () => {
    const csv = [
      'Order ID,Sub_id1,Purchase Value,Estimated Commission,Conversion Status',
      'ORD-777,u1005,450000,30000,Completed',
    ].join('\n');

    const parsed = parseConversionCsv(csv);
    expect(parsed).toEqual([
      {
        shopeeOrderId: 'ORD-777',
        subId1: 'u1005',
        orderAmount: 450000,
        totalCommission: 30000,
        status: 'APPROVED',
        rawStatus: 'Completed',
      },
    ]);
  });

  it('parses nested JSON API fallback payloads', () => {
    const json = {
      data: {
        conversionReport: {
          list: [
            {
              order_id: 'GQL-999',
              sub_id1: 'u1001',
              order_amount: '300000',
              total_commission: '20000',
              order_status: 'PENDING',
            },
          ],
        },
      },
    };

    const parsed = parseConversionJson(json);
    expect(parsed).toEqual([
      {
        shopeeOrderId: 'GQL-999',
        subId1: 'u1001',
        orderAmount: 300000,
        totalCommission: 20000,
        status: 'PENDING',
        rawStatus: 'PENDING',
      },
    ]);
  });
});
