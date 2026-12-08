import type { QueryResultRow } from 'pg';
import { getPool, type DbClient } from '../pool.js';
import { parseDbMoney, type BankInfo, type UserRecord } from '../types.js';

export const REFERRAL_REWARD_VND = 5000;

interface UserRow extends QueryResultRow {
  id: number;
  email: string;
  phone?: string | null;
  full_name?: string | null;
  sub_id_code: string;
  pending_balance: string | number;
  available_balance: string | number;
  bank_info: BankInfo | null;
  pin_hash?: string | null;
  password_hash?: string | null;
  referral_code?: string | null;
  referred_by_user_id?: number | null;
  created_at: Date;
  updated_at: Date;
}

function mapUserRow(row: UserRow): UserRecord {
  return {
    id: row.id,
    email: row.email,
    phone: row.phone ?? null,
    fullName: row.full_name ?? null,
    subIdCode: row.sub_id_code,
    pendingBalance: parseDbMoney(row.pending_balance),
    availableBalance: parseDbMoney(row.available_balance),
    bankInfo: row.bank_info ?? null,
    hasPin: Boolean(row.pin_hash),
    referralCode: row.referral_code ?? null,
    referredByUserId: row.referred_by_user_id ?? null,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

export class UserRepository {
  constructor(private readonly defaultClient: DbClient = getPool()) {}

  async create(
    input: {
      email: string;
      phone?: string | null;
      fullName?: string | null;
      passwordHash?: string | null;
      subIdCode?: string;
      referralCode?: string | null;
      referredByUserId?: number | null;
      bankInfo?: BankInfo | null;
    },
    client: DbClient = this.defaultClient
  ): Promise<UserRecord> {
    const email = input.email.trim().toLowerCase();
    const bankInfoJson = input.bankInfo ? JSON.stringify(input.bankInfo) : null;

    const result = await client.query<UserRow>(
      `WITH next_id AS (
         SELECT nextval(pg_get_serial_sequence('users', 'id')) AS id
       )
       INSERT INTO users (id, email, phone, full_name, password_hash, sub_id_code, referral_code, referred_by_user_id, bank_info)
       SELECT id, $1, $2, $3, $4, COALESCE($5, 'u' || (1000 + id)::text), COALESCE($6, 'ZVU' || (1000 + id)::text), $7, $8::jsonb
       FROM next_id
       RETURNING *`,
      [
        email,
        input.phone ?? null,
        input.fullName ?? null,
        input.passwordHash ?? null,
        input.subIdCode ?? null,
        input.referralCode ? input.referralCode.trim().toUpperCase() : null,
        input.referredByUserId ?? null,
        bankInfoJson,
      ]
    );

    const row = result.rows[0];
    if (!row) {
      throw new Error('Failed to create user');
    }
    return mapUserRow(row);
  }

  async findByPhone(
    phone: string,
    client: DbClient = this.defaultClient
  ): Promise<UserRecord | null> {
    const result = await client.query<UserRow>('SELECT * FROM users WHERE phone = $1', [phone]);
    return result.rows[0] ? mapUserRow(result.rows[0]) : null;
  }

  async findAuthByPhone(
    phone: string,
    client: DbClient = this.defaultClient
  ): Promise<{ user: UserRecord; passwordHash: string | null } | null> {
    const result = await client.query<UserRow>('SELECT * FROM users WHERE phone = $1', [
      phone.trim(),
    ]);
    const row = result.rows[0];
    if (!row) return null;
    return {
      user: mapUserRow(row),
      passwordHash: row.password_hash ?? null,
    };
  }

  async findAuthByEmailOrPhone(
    identifier: string,
    client: DbClient = this.defaultClient
  ): Promise<{ user: UserRecord; passwordHash: string | null } | null> {
    const cleaned = identifier.trim().toLowerCase();
    const result = await client.query<UserRow>(
      'SELECT * FROM users WHERE email = $1 OR phone = $2',
      [cleaned, identifier.trim()]
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      user: mapUserRow(row),
      passwordHash: row.password_hash ?? null,
    };
  }

  async findAuthByEmail(
    email: string,
    client: DbClient = this.defaultClient
  ): Promise<{ user: UserRecord; passwordHash: string | null } | null> {
    const result = await client.query<UserRow>('SELECT * FROM users WHERE email = $1', [
      email.trim().toLowerCase(),
    ]);
    const row = result.rows[0];
    if (!row) return null;
    return {
      user: mapUserRow(row),
      passwordHash: row.password_hash ?? null,
    };
  }

  async findById(id: number, client: DbClient = this.defaultClient): Promise<UserRecord | null> {
    const result = await client.query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
    return result.rows[0] ? mapUserRow(result.rows[0]) : null;
  }

  async findByEmail(
    email: string,
    client: DbClient = this.defaultClient
  ): Promise<UserRecord | null> {
    const result = await client.query<UserRow>('SELECT * FROM users WHERE email = $1', [
      email.trim().toLowerCase(),
    ]);
    return result.rows[0] ? mapUserRow(result.rows[0]) : null;
  }

  async findBySubIdCode(
    subIdCode: string,
    client: DbClient = this.defaultClient
  ): Promise<UserRecord | null> {
    const result = await client.query<UserRow>('SELECT * FROM users WHERE sub_id_code = $1', [
      subIdCode,
    ]);
    return result.rows[0] ? mapUserRow(result.rows[0]) : null;
  }

  async findByReferralCode(
    referralCode: string,
    client: DbClient = this.defaultClient
  ): Promise<UserRecord | null> {
    const cleaned = referralCode.trim().toUpperCase();
    if (!cleaned) return null;
    const result = await client.query<UserRow>(
      'SELECT * FROM users WHERE UPPER(referral_code) = $1',
      [cleaned]
    );
    return result.rows[0] ? mapUserRow(result.rows[0]) : null;
  }

  async listReferralsByUserId(
    userId: number,
    client: DbClient = this.defaultClient
  ): Promise<
    Array<{
      id: number;
      fullName: string | null;
      maskedEmail: string;
      rewardAmount: number;
      rewardStatus: 'pending' | 'approved' | 'cancelled';
      approvedAt: Date | null;
      createdAt: Date;
    }>
  > {
    const result = await client.query<{
      id: number;
      full_name: string | null;
      email: string;
      reward_amount: string | number | null;
      reward_status: 'pending' | 'approved' | 'cancelled' | null;
      approved_at: Date | null;
      created_at: Date;
    }>(
      `SELECT u.id,
              u.full_name,
              u.email,
              COALESCE(rr.amount, $2) AS reward_amount,
              COALESCE(rr.status, 'pending') AS reward_status,
              rr.approved_at,
              u.created_at
       FROM users u
       LEFT JOIN referral_rewards rr ON rr.referee_id = u.id
       WHERE u.referred_by_user_id = $1
       ORDER BY u.created_at DESC`,
      [userId, REFERRAL_REWARD_VND]
    );

    return result.rows.map((row) => {
      const [localPart = '', domain = ''] = row.email.split('@');
      const visible = localPart.slice(0, 2);
      const maskedEmail = `${visible}${'*'.repeat(Math.max(2, localPart.length - 2))}@${domain}`;
      return {
        id: row.id,
        fullName: row.full_name,
        maskedEmail,
        rewardAmount: parseDbMoney(row.reward_amount ?? REFERRAL_REWARD_VND),
        rewardStatus: row.reward_status ?? 'pending',
        approvedAt: row.approved_at ? new Date(row.approved_at) : null,
        createdAt: new Date(row.created_at),
      };
    });
  }

  async createPendingReferralReward(
    referrerId: number,
    refereeId: number,
    client: DbClient = this.defaultClient
  ): Promise<boolean> {
    if (referrerId === refereeId) return false;

    const inserted = await client.query<{ id: number; amount: string | number }>(
      `INSERT INTO referral_rewards (referrer_id, referee_id, amount, status)
       VALUES ($1, $2, $3, 'pending')
       ON CONFLICT (referee_id) DO NOTHING
       RETURNING id, amount`,
      [referrerId, refereeId, REFERRAL_REWARD_VND]
    );

    if (!inserted.rows[0]) {
      return false;
    }

    const amount = parseDbMoney(inserted.rows[0].amount);
    await this.adjustBalances(referrerId, { pendingDelta: amount, availableDelta: 0 }, client);
    return true;
  }

  async approveReferralRewardForReferee(
    refereeId: number,
    triggerOrderId: number,
    client: DbClient
  ): Promise<boolean> {
    const rewardRes = await client.query<{ id: number; referrer_id: number; amount: string | number }>(
      `SELECT id, referrer_id, amount
       FROM referral_rewards
       WHERE referee_id = $1 AND status = 'pending'
       FOR UPDATE`,
      [refereeId]
    );

    const reward = rewardRes.rows[0];
    if (!reward) {
      return false;
    }

    const amount = parseDbMoney(reward.amount);
    // Lock referrer row before updating balance to avoid deadlocks/races
    const referrer = await this.findByIdForUpdate(reward.referrer_id, client);
    if (!referrer) {
      return false;
    }

    await client.query(
      `UPDATE referral_rewards
       SET status = 'approved',
           trigger_order_id = $2,
           approved_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [reward.id, triggerOrderId]
    );

    const pendingDeduction = Math.min(amount, referrer.pendingBalance);
    await this.adjustBalances(
      reward.referrer_id,
      { pendingDelta: -pendingDeduction, availableDelta: amount },
      client
    );
    return true;
  }

  async findByIdForUpdate(id: number, client: DbClient): Promise<UserRecord | null> {
    const result = await client.query<UserRow>(
      'SELECT * FROM users WHERE id = $1 FOR UPDATE',
      [id]
    );
    return result.rows[0] ? mapUserRow(result.rows[0]) : null;
  }

  async findBySubIdCodeForUpdate(
    subIdCode: string,
    client: DbClient
  ): Promise<UserRecord | null> {
    const result = await client.query<UserRow>(
      'SELECT * FROM users WHERE sub_id_code = $1 FOR UPDATE',
      [subIdCode]
    );
    return result.rows[0] ? mapUserRow(result.rows[0]) : null;
  }

  async findPinHashById(
    userId: number,
    client: DbClient = this.defaultClient
  ): Promise<string | null> {
    const result = await client.query<{ pin_hash: string | null }>(
      'SELECT pin_hash FROM users WHERE id = $1',
      [userId]
    );
    return result.rows[0]?.pin_hash ?? null;
  }

  async setPinAndBankInfo(
    userId: number,
    bankInfo: BankInfo,
    pinHash: string,
    client: DbClient = this.defaultClient
  ): Promise<UserRecord | null> {
    const result = await client.query<UserRow>(
      `UPDATE users
       SET bank_info = $2::jsonb, pin_hash = $3, updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [userId, JSON.stringify(bankInfo), pinHash]
    );
    return result.rows[0] ? mapUserRow(result.rows[0]) : null;
  }

  async updateBankInfo(
    userId: number,
    bankInfo: BankInfo,
    client: DbClient = this.defaultClient
  ): Promise<UserRecord | null> {
    const result = await client.query<UserRow>(
      `UPDATE users
       SET bank_info = $2::jsonb, updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [userId, JSON.stringify(bankInfo)]
    );
    return result.rows[0] ? mapUserRow(result.rows[0]) : null;
  }

  async adjustBalances(
    userId: number,
    deltas: { pendingDelta: number; availableDelta: number },
    client: DbClient
  ): Promise<UserRecord> {
    const result = await client.query<UserRow>(
      `UPDATE users
       SET pending_balance = pending_balance + $2,
           available_balance = available_balance + $3,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [userId, deltas.pendingDelta, deltas.availableDelta]
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error(`User ${userId} not found while adjusting balances`);
    }
    return mapUserRow(row);
  }
}
