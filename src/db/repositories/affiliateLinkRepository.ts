import type { QueryResultRow } from 'pg';
import { getPool, type DbClient } from '../pool.js';
import type { AffiliateLinkRecord } from '../types.js';

interface AffiliateLinkRow extends QueryResultRow {
  id: number;
  user_id: number;
  original_url: string;
  short_aff_url: string;
  sub_id_used: string;
  created_at: Date;
}

function mapAffiliateLinkRow(row: AffiliateLinkRow): AffiliateLinkRecord {
  return {
    id: row.id,
    userId: row.user_id,
    originalUrl: row.original_url,
    shortAffUrl: row.short_aff_url,
    subIdUsed: row.sub_id_used,
    createdAt: new Date(row.created_at),
  };
}

export class AffiliateLinkRepository {
  constructor(private readonly defaultClient: DbClient = getPool()) {}

  async create(
    input: {
      userId: number;
      originalUrl: string;
      shortAffUrl: string;
      subIdUsed: string;
    },
    client: DbClient = this.defaultClient
  ): Promise<AffiliateLinkRecord> {
    const result = await client.query<AffiliateLinkRow>(
      `INSERT INTO affiliate_links (user_id, original_url, short_aff_url, sub_id_used)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [input.userId, input.originalUrl, input.shortAffUrl, input.subIdUsed]
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error('Failed to create affiliate link');
    }
    return mapAffiliateLinkRow(row);
  }

  async findLatestByUserAndOriginalUrl(
    userId: number,
    originalUrl: string,
    client: DbClient = this.defaultClient
  ): Promise<AffiliateLinkRecord | null> {
    const result = await client.query<AffiliateLinkRow>(
      `SELECT * FROM affiliate_links
       WHERE user_id = $1 AND original_url = $2
       ORDER BY created_at DESC
       LIMIT 1`,
      [userId, originalUrl]
    );
    return result.rows[0] ? mapAffiliateLinkRow(result.rows[0]) : null;
  }

  async listByUserId(
    userId: number,
    limit = 50,
    offset = 0,
    client: DbClient = this.defaultClient
  ): Promise<AffiliateLinkRecord[]> {
    const result = await client.query<AffiliateLinkRow>(
      `SELECT * FROM affiliate_links
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT $2 OFFSET $3`,
      [userId, limit, offset]
    );
    return result.rows.map(mapAffiliateLinkRow);
  }
}
