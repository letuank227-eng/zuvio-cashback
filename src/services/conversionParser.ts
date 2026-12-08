import { parse } from 'csv-parse/sync';
import { roundMoney, type OrderStatus } from '../db/types.js';

export interface ParsedConversionRow {
  shopeeOrderId: string;
  subId1: string;
  orderAmount: number;
  totalCommission: number;
  status: OrderStatus;
  rawStatus: string;
}

const ORDER_ID_KEYS = [
  'shopee_order_id',
  'order_id',
  'orderid',
  'id_don_hang',
  'ma_don_hang',
  'id đơn hàng',
  'mã đơn hàng',
  'order id',
  'checkout_id',
];

const SUB_ID_KEYS = [
  'sub_id1',
  'subid1',
  'sub_id_1',
  'sub id1',
  'sub id 1',
  'sub_id',
  'subid',
];

const ORDER_AMOUNT_KEYS = [
  'order_amount',
  'actual_amount',
  'purchase_value',
  'total_order_amount',
  'gia_tri_don_hang',
  'tong_gia_tri_don_hang',
  'giá trị đơn hàng',
  'tổng giá trị đơn hàng',
  'order amount',
  'purchase value',
  'gmv',
];

const COMMISSION_KEYS = [
  'total_commission',
  'net_commission',
  'estimated_commission',
  'commission',
  'tong_hoa_hong',
  'hoa_hong_uoc_tinh',
  'hoa_hong_rong',
  'hoa_hong',
  'tổng hoa hồng',
  'hoa hồng ước tính',
  'hoa hồng',
  'total commission',
  'net commission',
  'estimated commission',
];

const STATUS_KEYS = [
  'order_status',
  'conversion_status',
  'status',
  'trang_thai_don_hang',
  'trang_thai',
  'trạng thái đơn hàng',
  'trạng thái',
  'order status',
  'conversion status',
];

function normalizeHeaderKey(key: string): string {
  return key
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function getField(record: Record<string, unknown>, candidateKeys: string[]): string {
  const normalizedMap = new Map<string, unknown>();
  for (const [k, v] of Object.entries(record)) {
    normalizedMap.set(normalizeHeaderKey(k), v);
  }

  for (const candidate of candidateKeys) {
    const val = normalizedMap.get(candidate);
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      return String(val).trim();
    }
  }
  return '';
}

export function parseShopeeAmount(raw: string | number | null | undefined): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? roundMoney(Math.max(0, raw)) : 0;
  }
  if (!raw) return 0;

  let cleaned = String(raw)
    .replace(/[^\d.,-]/g, '')
    .trim();

  if (!cleaned || cleaned === '-') return 0;

  const hasComma = cleaned.includes(',');
  const hasDot = cleaned.includes('.');

  if (hasComma && hasDot) {
    const lastComma = cleaned.lastIndexOf(',');
    const lastDot = cleaned.lastIndexOf('.');
    if (lastComma > lastDot) {
      // European / VN format: 1.250.000,50
      cleaned = cleaned.replaceAll('.', '').replace(',', '.');
    } else {
      // US format: 1,250,000.50
      cleaned = cleaned.replaceAll(',', '');
    }
  } else if (hasComma) {
    // Only commas: e.g. 150,000 (thousands) vs 150,50 (decimal)
    if (/^-?\d{1,3}(,\d{3})+$/.test(cleaned)) {
      cleaned = cleaned.replaceAll(',', '');
    } else {
      cleaned = cleaned.replaceAll(',', '.');
    }
  } else if (hasDot) {
    // Only dots: e.g. 1.500.000 or 150.000 (VN thousands) vs 1234.56 (decimal)
    if (/^-?\d{1,3}(\.\d{3})+$/.test(cleaned)) {
      cleaned = cleaned.replaceAll('.', '');
    }
  }

  const num = Number(cleaned);
  return Number.isFinite(num) ? roundMoney(Math.max(0, num)) : 0;
}

export function mapShopeeStatus(rawStatus: string): OrderStatus {
  const normalized = rawStatus.trim().toLowerCase();

  if (
    [
      'approved',
      'completed',
      'validated',
      'paid',
      'settled',
      'đã duyệt',
      'hoàn thành',
      'đã thanh toán',
      'hợp lệ',
    ].some((token) => normalized.includes(token))
  ) {
    return 'APPROVED';
  }

  if (
    [
      'rejected',
      'cancelled',
      'canceled',
      'invalid',
      'failed',
      'void',
      'đã hủy',
      'hủy',
      'từ chối',
      'không hợp lệ',
    ].some((token) => normalized.includes(token))
  ) {
    return 'REJECTED';
  }

  return 'PENDING';
}

export function parseConversionCsv(csvContent: string): ParsedConversionRow[] {
  const cleaned = csvContent.replace(/^\uFEFF/, '').trim();
  if (!cleaned) return [];

  const records = parse(cleaned, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    relax_column_count: true,
  }) as Record<string, unknown>[];

  const rows: ParsedConversionRow[] = [];
  for (const record of records) {
    const shopeeOrderId = getField(record, ORDER_ID_KEYS);
    const subId1 = getField(record, SUB_ID_KEYS);
    if (!shopeeOrderId || !subId1) {
      continue;
    }

    const orderAmount = parseShopeeAmount(getField(record, ORDER_AMOUNT_KEYS));
    const totalCommission = parseShopeeAmount(getField(record, COMMISSION_KEYS));
    const rawStatus = getField(record, STATUS_KEYS) || 'PENDING';

    rows.push({
      shopeeOrderId,
      subId1,
      orderAmount,
      totalCommission,
      status: mapShopeeStatus(rawStatus),
      rawStatus,
    });
  }

  return rows;
}

function extractConversionArrayFromJson(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) {
    return payload.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
  }

  if (!payload || typeof payload !== 'object') return [];
  const obj = payload as Record<string, unknown>;

  const directListKeys = ['list', 'items', 'records', 'rows', 'conversions', 'data'];
  for (const key of directListKeys) {
    const val = obj[key];
    if (Array.isArray(val)) {
      return val.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
    }
  }

  // Nested GraphQL / Shopee API shapes: data.conversionReport.list, data.list, etc.
  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') {
      const nested = extractConversionArrayFromJson(val);
      if (nested.length > 0) {
        return nested;
      }
    }
  }

  return [];
}

export function parseConversionJson(payload: unknown): ParsedConversionRow[] {
  const records = extractConversionArrayFromJson(payload);
  const rows: ParsedConversionRow[] = [];

  for (const record of records) {
    // Handle nested orders or utmContent/subIds shapes if Shopee GQL returns them
    const subId1 =
      getField(record, SUB_ID_KEYS) ||
      (typeof record.utmContent === 'string' ? record.utmContent.split('-')[0]?.trim() ?? '' : '');
    const shopeeOrderId = getField(record, ORDER_ID_KEYS);

    if (!shopeeOrderId || !subId1) continue;

    const orderAmount = parseShopeeAmount(getField(record, ORDER_AMOUNT_KEYS));
    const totalCommission = parseShopeeAmount(getField(record, COMMISSION_KEYS));
    const rawStatus = getField(record, STATUS_KEYS) || 'PENDING';

    rows.push({
      shopeeOrderId,
      subId1,
      orderAmount,
      totalCommission,
      status: mapShopeeStatus(rawStatus),
      rawStatus,
    });
  }

  return rows;
}

function combineStatuses(statuses: OrderStatus[]): OrderStatus {
  if (statuses.includes('PENDING')) return 'PENDING';
  if (statuses.every((s) => s === 'REJECTED')) return 'REJECTED';
  if (statuses.includes('APPROVED')) return 'APPROVED';
  return 'PENDING';
}

export function aggregateConversionsByOrder(rows: ParsedConversionRow[]): ParsedConversionRow[] {
  const grouped = new Map<string, ParsedConversionRow[]>();
  for (const row of rows) {
    const list = grouped.get(row.shopeeOrderId) ?? [];
    list.push(row);
    grouped.set(row.shopeeOrderId, list);
  }

  const aggregated: ParsedConversionRow[] = [];
  for (const [shopeeOrderId, items] of grouped.entries()) {
    const first = items[0]!;
    if (items.length === 1) {
      aggregated.push(first);
      continue;
    }

    const orderAmount = roundMoney(items.reduce((sum, item) => sum + item.orderAmount, 0));
    const totalCommission = roundMoney(items.reduce((sum, item) => sum + item.totalCommission, 0));
    const status = combineStatuses(items.map((item) => item.status));

    aggregated.push({
      shopeeOrderId,
      subId1: first.subId1,
      orderAmount,
      totalCommission,
      status,
      rawStatus: items.map((i) => i.rawStatus).join(', '),
    });
  }

  return aggregated;
}
