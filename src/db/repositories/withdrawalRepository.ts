import type { QueryResultRow } from 'pg';
import { getPool, type DbClient } from '../pool.js';
import { parseDbMoney, type BankInfo, type WithdrawalRecord, type WithdrawalStatus } from '../types.js';

interface WithdrawalRow extends QueryResultRow {
  id: number;
  user_id: number;
  amount: string | number;
  status: WithdrawalStatus;
  bank_info_snapshot: BankInfo | null;
  created_at: Date;
  updated_at: Date;
}

function mapWithdrawalRow(row: WithdrawalRow): WithdrawalRecord {
  return {
    id: row.id,
    userId: row.user_id,
    amount: parseDbMoney(row.amount),
    status: row.status,
    bankInfoSnapshot: row.bank_info_snapshot ?? null,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

export class WithdrawalRepository {
  constructor(private readonly defaultClient: DbClient = getPool()) {}

  async create(
    input: {
      userId: number;
      amount: number;
      status?: WithdrawalStatus;
      bankInfoSnapshot: BankInfo | null;
    },
    client: DbClient
  ): Promise<WithdrawalRecord> {
    const result = await client.query<WithdrawalRow>(
      `INSERT INTO withdrawals (user_id, amount, status, bank_info_snapshot)
       VALUES ($1, $2, $3, $4::jsonb)
       RETURNING *`,
      [
        input.userId,
        input.amount,
        input.status ?? 'REQUESTED',
        input.bankInfoSnapshot ? JSON.stringify(input.bankInfoSnapshot) : null,
      ]
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error('Failed to create withdrawal');
    }
    return mapWithdrawalRow(row);
  }

  async findById(id: number, client: DbClient = this.defaultClient): Promise<WithdrawalRecord | null> {
    const result = await client.query<WithdrawalRow>(
      'SELECT * FROM withdrawals WHERE id = $1',
      [id]
    );
    return result.rows[0] ? mapWithdrawalRow(result.rows[0]) : null;
  }

  async findByIdForUpdate(id: number, client: DbClient): Promise<WithdrawalRecord | null> {
    const result = await client.query<WithdrawalRow>(
      'SELECT * FROM withdrawals WHERE id = $1 FOR UPDATE',
      [id]
    );
    return result.rows[0] ? mapWithdrawalRow(result.rows[0]) : null;
  }

  async updateStatus(
    id: number,
    status: WithdrawalStatus,
    client: DbClient
  ): Promise<WithdrawalRecord> {
    const result = await client.query<WithdrawalRow>(
      `UPDATE withdrawals
       SET status = $2, updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [id, status]
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error(`Withdrawal ${id} not found`);
    }
    return mapWithdrawalRow(row);
  }

  async listByUserId(
    userId: number,
    limit = 50,
    offset = 0,
    client: DbClient = this.defaultClient
  ): Promise<WithdrawalRecord[]> {
    const result = await client.query<WithdrawalRow>(
      `SELECT * FROM withdrawals
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT $2 OFFSET $3`,
      [userId, limit, offset]
    );
    return result.rows.map(mapWithdrawalRow);
  }

  async getSummaryByUserId(
    userId: number,
    client: DbClient = this.defaultClient
  ): Promise<{
    requestedCount: number;
    requestedAmount: number;
    paidCount: number;
    paidAmount: number;
    cancelledCount: number;
    cancelledAmount: number;
  }> {
    const result = await client.query<{
      status: WithdrawalStatus;
      cnt: string | number;
      total_amount: string | number;
    }>(
      `SELECT status, COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total_amount
       FROM withdrawals
       WHERE user_id = $1
       GROUP BY status`,
      [userId]
    );

    const summary = {
      requestedCount: 0,
      requestedAmount: 0,
      paidCount: 0,
      paidAmount: 0,
      cancelledCount: 0,
      cancelledAmount: 0,
    };

    for (const row of result.rows) {
      const count = Number(row.cnt) || 0;
      const amount = parseDbMoney(row.total_amount);
      if (row.status === 'REQUESTED') {
        summary.requestedCount = count;
        summary.requestedAmount = amount;
      } else if (row.status === 'PAID') {
        summary.paidCount = count;
        summary.paidAmount = amount;
      } else if (row.status === 'CANCELLED') {
        summary.cancelledCount = count;
        summary.cancelledAmount = amount;
      }
    }

    return summary;
  }
}
