import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

export interface DbClient {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[]
  ): Promise<QueryResult<T>>;
}

export interface TransactionRunner {
  withTransaction<T>(fn: (client: DbClient) => Promise<T>): Promise<T>;
}

let sharedPool: Pool | null = null;

function resolveSslConfig(connectionString: string): boolean | { rejectUnauthorized: boolean } | undefined {
  const lower = connectionString.toLowerCase();
  if (lower.includes('sslmode=disable') || lower.includes('ssl=false') || lower.includes('ssl=0')) {
    return false;
  }
  if (lower.includes('sslmode=verify-full') || lower.includes('sslmode=verify-ca')) {
    return undefined;
  }
  const isLocal =
    lower.includes('localhost') || lower.includes('127.0.0.1') || lower.includes('::1');
  if (!isLocal || lower.includes('sslmode=require') || lower.includes('sslmode=no-verify')) {
    return { rejectUnauthorized: false };
  }
  return undefined;
}

export function getPool(): Pool {
  if (!sharedPool) {
    sharedPool = new Pool({
      connectionString: env.DATABASE_URL,
      ssl: resolveSslConfig(env.DATABASE_URL),
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 15000,
    });

    sharedPool.on('error', (err) => {
      logger.error({ err }, 'Unexpected PostgreSQL idle client error');
    });
  }
  return sharedPool;
}

export async function closePool(): Promise<void> {
  if (sharedPool) {
    await sharedPool.end();
    sharedPool = null;
  }
}

export function createTransactionRunner(pool: Pool = getPool()): TransactionRunner {
  return {
    async withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackErr) {
          logger.error({ rollbackErr }, 'Failed to rollback PostgreSQL transaction');
        }
        throw err;
      } finally {
        client.release();
      }
    },
  };
}

export async function pingDatabase(pool: Pool = getPool()): Promise<boolean> {
  await pool.query('SELECT 1');
  return true;
}
