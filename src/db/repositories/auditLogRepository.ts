import type { QueryResultRow } from 'pg';
import { getPool, type DbClient } from '../pool.js';

export interface AdminAuditLogRecord {
  id: number;
  userId: number | null;
  userFullName?: string | null;
  userEmail?: string | null;
  action: string;
  actor: string;
  details: Record<string, unknown>;
  createdAt: Date;
}

interface AdminAuditLogRow extends QueryResultRow {
  id: number;
  user_id: number | null;
  user_full_name?: string | null;
  user_email?: string | null;
  action: string;
  actor: string;
  details: Record<string, unknown>;
  created_at: Date;
}

export class AuditLogRepository {
  constructor(private readonly defaultClient: DbClient = getPool()) {}

  async log(
    input: {
      userId?: number | null;
      action: string;
      actor?: string;
      details: Record<string, unknown>;
    },
    client: DbClient = this.defaultClient
  ): Promise<void> {
    await client.query(
      `INSERT INTO admin_audit_logs (user_id, action, actor, details)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [
        input.userId ?? null,
        input.action,
        input.actor ?? 'system',
        JSON.stringify(input.details ?? {}),
      ]
    );
  }

  async listRecent(limit = 100, client: DbClient = this.defaultClient): Promise<AdminAuditLogRecord[]> {
    const result = await client.query<AdminAuditLogRow>(
      `SELECT l.id, l.user_id, u.full_name AS user_full_name, u.email AS user_email,
              l.action, l.actor, l.details, l.created_at
       FROM admin_audit_logs l
       LEFT JOIN users u ON u.id = l.user_id
       ORDER BY l.created_at DESC
       LIMIT $1`,
      [limit]
    );

    return result.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      userFullName: r.user_full_name ?? null,
      userEmail: r.user_email ?? null,
      action: r.action,
      actor: r.actor,
      details: r.details ?? {},
      createdAt: new Date(r.created_at),
    }));
  }
}
