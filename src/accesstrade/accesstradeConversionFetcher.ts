import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { roundMoney, type OrderStatus } from '../db/types.js';
import type { ParsedConversionRow } from '../services/conversionParser.js';
import { AccesstradeClient } from './accesstradeClient.js';
import type {
  AccesstradeOrderItem,
  AccesstradeTransactionItem,
} from './accesstradeTypes.js';

export interface AccesstradeFetchResult {
  source: 'accesstrade_order_list' | 'accesstrade_transactions';
  rows: ParsedConversionRow[];
}

function firstNonEmptyString(...values: unknown[]): string {
  for (const val of values) {
    if (typeof val === 'string' && val.trim() !== '') {
      return val.trim();
    }
  }
  return '';
}

function extractSubIdFromItem(item: Record<string, unknown>): string {
  const extraParams =
    item._extra &&
    typeof item._extra === 'object' &&
    (item._extra as Record<string, unknown>).parameters &&
    typeof (item._extra as Record<string, unknown>).parameters === 'object'
      ? ((item._extra as Record<string, unknown>).parameters as Record<string, unknown>)
      : undefined;

  const raw = firstNonEmptyString(
    item.sub1,
    item.sub_1,
    item.sub_id,
    item.utm_content,
    item._utm_content,
    extraParams?.sub1,
    extraParams?.sub_1,
    extraParams?.utm_content,
    item.utm_source,
    item._utm_source
  );

  if (!raw) return '';
  // Handle composite utm_content like "u1001-extra" if merchant appends suffix
  return raw.includes('-') && /^u\d+-/i.test(raw) ? raw.split('-')[0]!.trim() : raw;
}

export function mapOrderListStatus(item: AccesstradeOrderItem): {
  status: OrderStatus;
  rawStatus: string;
} {
  const pendingCount = Number(item.order_pending ?? 0);
  const approvedCount = Number(item.order_approved ?? 0);
  const rejectCount = Number(item.order_reject ?? 0);

  if (pendingCount > 0) {
    return { status: 'PENDING', rawStatus: `pending:${pendingCount}` };
  }
  if (approvedCount > 0) {
    return { status: 'APPROVED', rawStatus: `approved:${approvedCount}` };
  }
  if (rejectCount > 0) {
    return { status: 'REJECTED', rawStatus: `rejected:${rejectCount}` };
  }

  const raw = String(item.status ?? '').trim().toLowerCase();
  if (raw === '1' || raw === 'approved') {
    return { status: 'APPROVED', rawStatus: String(item.status) };
  }
  if (raw === '2' || raw === 'rejected') {
    return { status: 'REJECTED', rawStatus: String(item.status) };
  }
  if (item.is_confirmed === 1) {
    return { status: 'APPROVED', rawStatus: 'confirmed:1' };
  }
  return { status: 'PENDING', rawStatus: raw || 'pending' };
}

export function mapTransactionStatus(item: AccesstradeTransactionItem): {
  status: OrderStatus;
  rawStatus: string;
} {
  const raw = String(item.status ?? '').trim().toLowerCase();
  if (raw === '1' || raw === 'approved') {
    return { status: 'APPROVED', rawStatus: String(item.status) };
  }
  if (raw === '2' || raw === 'rejected') {
    return { status: 'REJECTED', rawStatus: String(item.status) };
  }
  if (item.reason_reject && String(item.reason_reject).trim() !== '' && item.reason_reject !== 'N/A') {
    return { status: 'REJECTED', rawStatus: String(item.reason_reject) };
  }
  if (item.is_confirmed === 1) {
    return { status: 'APPROVED', rawStatus: 'confirmed:1' };
  }
  return { status: 'PENDING', rawStatus: raw || 'pending' };
}

function buildDateChunks(lookbackDays: number, chunkDays = 7): Array<{ since: string; until: string }> {
  const now = new Date();
  const start = new Date(now.getTime() - lookbackDays * 86_400_000);
  const chunks: Array<{ since: string; until: string }> = [];

  let cursor = start;
  while (cursor < now) {
    const next = new Date(Math.min(cursor.getTime() + chunkDays * 86_400_000, now.getTime()));
    chunks.push({
      since: cursor.toISOString(),
      until: next.toISOString(),
    });
    cursor = next;
  }
  return chunks;
}

export class AccesstradeConversionFetcher {
  constructor(
    private readonly client: AccesstradeClient = new AccesstradeClient(),
    private readonly syncMode: 'transactions' | 'order-list' = env.ACCESSTRADE_SYNC_MODE,
    private readonly lookbackDays: number = env.CONVERSION_SYNC_LOOKBACK_DAYS
  ) {}

  async fetchConversions(): Promise<AccesstradeFetchResult> {
    const chunks = buildDateChunks(this.lookbackDays, 7);
    if (this.syncMode === 'transactions') {
      const rows = await this.fetchFromTransactions(chunks);
      return { source: 'accesstrade_transactions', rows };
    }

    const rows = await this.fetchFromOrderList(chunks);
    return { source: 'accesstrade_order_list', rows };
  }

  private async fetchFromOrderList(
    chunks: Array<{ since: string; until: string }>
  ): Promise<ParsedConversionRow[]> {
    const rows: ParsedConversionRow[] = [];
    const limit = 300;

    for (const chunk of chunks) {
      let page = 1;
      while (true) {
        const res = await this.client.getOrderList({
          since: chunk.since,
          until: chunk.until,
          page,
          limit,
        });
        const items = Array.isArray(res.data) ? res.data : [];
        if (items.length === 0) break;

        for (const item of items) {
          const orderId = String(item.order_id ?? '').trim();
          const subId1 = extractSubIdFromItem(item);
          if (!orderId || !subId1) continue;

          const { status, rawStatus } = mapOrderListStatus(item);
          rows.push({
            shopeeOrderId: orderId,
            subId1,
            orderAmount: roundMoney(Math.max(0, Number(item.billing ?? 0))),
            totalCommission: roundMoney(Math.max(0, Number(item.pub_commission ?? 0))),
            status,
            rawStatus,
          });
        }

        if (items.length < limit) break;
        page += 1;
      }
    }

    logger.info({ count: rows.length, syncMode: 'order-list' }, 'Fetched ACCESSTRADE orders');
    return rows;
  }

  private async fetchFromTransactions(
    chunks: Array<{ since: string; until: string }>
  ): Promise<ParsedConversionRow[]> {
    const rows: ParsedConversionRow[] = [];
    const limit = 300;

    for (const chunk of chunks) {
      let page = 1;
      while (true) {
        const res = await this.client.getTransactions({
          since: chunk.since,
          until: chunk.until,
          page,
          limit,
        });
        const items = Array.isArray(res.data) ? res.data : [];
        if (items.length === 0) break;

        for (const item of items) {
          const orderId = firstNonEmptyString(
            item.order_id,
            item.conversion_id !== undefined ? String(item.conversion_id) : ''
          );
          const subId1 = extractSubIdFromItem(item);
          if (!orderId || !subId1) continue;

          const { status, rawStatus } = mapTransactionStatus(item);
          rows.push({
            shopeeOrderId: orderId,
            subId1,
            orderAmount: roundMoney(Math.max(0, Number(item.transaction_value ?? 0))),
            totalCommission: roundMoney(Math.max(0, Number(item.commission ?? 0))),
            status,
            rawStatus,
          });
        }

        if (items.length < limit) break;
        page += 1;
      }
    }

    logger.info({ count: rows.length, syncMode: 'transactions' }, 'Fetched ACCESSTRADE transactions');
    return rows;
  }
}
