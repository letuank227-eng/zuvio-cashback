import type { QueryResultRow } from 'pg';
import { getPool, type DbClient } from '../pool.js';
import { parseDbMoney, type OrderRecord, type OrderStatus } from '../types.js';

interface OrderRow extends QueryResultRow {
  id: number;
  shopee_order_id: string;
  user_id: number;
  sub_id: string;
  order_amount: string | number;
  total_commission: string | number;
  user_cashback: string | number;
  status: OrderStatus;
  raw_status: string | null;
  created_at: Date;
  updated_at: Date;
}

function mapOrderRow(row: OrderRow): OrderRecord {
  return {
    id: row.id,
    shopeeOrderId: row.shopee_order_id,
    userId: row.user_id,
    subId: row.sub_id,
    orderAmount: parseDbMoney(row.order_amount),
    totalCommission: parseDbMoney(row.total_commission),
    userCashback: parseDbMoney(row.user_cashback),
    status: row.status,
    rawStatus: row.raw_status ?? null,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

export class OrderRepository {
  constructor(private readonly defaultClient: DbClient = getPool()) {}

  async findByShopeeOrderIdForUpdate(
    shopeeOrderId: string,
    client: DbClient
  ): Promise<OrderRecord | null> {
    const result = await client.query<OrderRow>(
      'SELECT * FROM orders WHERE shopee_order_id = $1 FOR UPDATE',
      [shopeeOrderId]
    );
    return result.rows[0] ? mapOrderRow(result.rows[0]) : null;
  }

  async insertOrder(
    input: {
      shopeeOrderId: string;
      userId: number;
      subId: string;
      orderAmount: number;
      totalCommission: number;
      userCashback: number;
      status: OrderStatus;
      rawStatus: string | null;
    },
    client: DbClient
  ): Promise<OrderRecord> {
    const result = await client.query<OrderRow>(
      `INSERT INTO orders (
         shopee_order_id, user_id, sub_id, order_amount,
         total_commission, user_cashback, status, raw_status
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        input.shopeeOrderId,
        input.userId,
        input.subId,
        input.orderAmount,
        input.totalCommission,
        input.userCashback,
        input.status,
        input.rawStatus,
      ]
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error(`Failed to insert order ${input.shopeeOrderId}`);
    }
    return mapOrderRow(row);
  }

  async updateOrder(
    input: {
      id: number;
      orderAmount: number;
      totalCommission: number;
      userCashback: number;
      status: OrderStatus;
      rawStatus: string | null;
    },
    client: DbClient
  ): Promise<OrderRecord> {
    const result = await client.query<OrderRow>(
      `UPDATE orders
       SET order_amount = $2,
           total_commission = $3,
           user_cashback = $4,
           status = $5,
           raw_status = $6,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        input.id,
        input.orderAmount,
        input.totalCommission,
        input.userCashback,
        input.status,
        input.rawStatus,
      ]
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error(`Order ${input.id} not found while updating`);
    }
    return mapOrderRow(row);
  }

  async listByUserId(
    userId: number,
    options: { status?: OrderStatus; limit?: number; offset?: number } = {},
    client: DbClient = this.defaultClient
  ): Promise<OrderRecord[]> {
    const limit = options.limit ?? 50;
    const offset = options.offset ?? 0;

    if (options.status) {
      const result = await client.query<OrderRow>(
        `SELECT * FROM orders
         WHERE user_id = $1 AND status = $2
         ORDER BY updated_at DESC
         LIMIT $3 OFFSET $4`,
        [userId, options.status, limit, offset]
      );
      return result.rows.map(mapOrderRow);
    }

    const result = await client.query<OrderRow>(
      `SELECT * FROM orders
       WHERE user_id = $1
       ORDER BY updated_at DESC
       LIMIT $2 OFFSET $3`,
      [userId, limit, offset]
    );
    return result.rows.map(mapOrderRow);
  }

  async getSummaryByUserId(
    userId: number,
    client: DbClient = this.defaultClient
  ): Promise<{
    totalOrders: number;
    totalOrderAmount: number;
    totalCommission: number;
    totalCashback: number;
    pendingCount: number;
    pendingCashback: number;
    approvedCount: number;
    approvedCashback: number;
    rejectedCount: number;
    rejectedCashback: number;
  }> {
    const result = await client.query<{
      status: OrderStatus;
      cnt: string | number;
      total_order_amount: string | number;
      total_commission: string | number;
      total_cashback: string | number;
    }>(
      `SELECT
         status,
         COUNT(*) AS cnt,
         COALESCE(SUM(order_amount), 0) AS total_order_amount,
         COALESCE(SUM(total_commission), 0) AS total_commission,
         COALESCE(SUM(user_cashback), 0) AS total_cashback
       FROM orders
       WHERE user_id = $1
       GROUP BY status`,
      [userId]
    );

    const summary = {
      totalOrders: 0,
      totalOrderAmount: 0,
      totalCommission: 0,
      totalCashback: 0,
      pendingCount: 0,
      pendingCashback: 0,
      approvedCount: 0,
      approvedCashback: 0,
      rejectedCount: 0,
      rejectedCashback: 0,
    };

    for (const row of result.rows) {
      const count = Number(row.cnt) || 0;
      const orderAmount = parseDbMoney(row.total_order_amount);
      const commission = parseDbMoney(row.total_commission);
      const cashback = parseDbMoney(row.total_cashback);

      summary.totalOrders += count;
      summary.totalOrderAmount += orderAmount;
      summary.totalCommission += commission;
      summary.totalCashback += cashback;

      if (row.status === 'PENDING') {
        summary.pendingCount = count;
        summary.pendingCashback = cashback;
      } else if (row.status === 'APPROVED') {
        summary.approvedCount = count;
        summary.approvedCashback = cashback;
      } else if (row.status === 'REJECTED') {
        summary.rejectedCount = count;
        summary.rejectedCashback = cashback;
      }
    }

    return summary;
  }
}
