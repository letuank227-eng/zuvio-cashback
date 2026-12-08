import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPool, closePool } from './pool.js';
import { logger } from '../config/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function runMigrations(): Promise<void> {
  const pool = getPool();
  const localMigrationsDir = path.join(__dirname, 'migrations');
  const migrationsDir = existsSync(localMigrationsDir)
    ? localMigrationsDir
    : path.resolve(process.cwd(), 'src/db/migrations');
  const files = (await fs.readdir(migrationsDir))
    .filter((f) => f.endsWith('.sql'))
    .sort();

  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename VARCHAR(255) PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  for (const file of files) {
    const existing = await pool.query<{ filename: string }>(
      'SELECT filename FROM schema_migrations WHERE filename = $1',
      [file]
    );
    if (existing.rowCount && existing.rowCount > 0) {
      logger.debug({ file }, 'Migration already applied');
      continue;
    }

    const sql = await fs.readFile(path.join(migrationsDir, file), 'utf-8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
      await client.query('COMMIT');
      logger.info({ file }, 'Applied database migration');
    } catch (err) {
      await client.query('ROLLBACK');
      logger.error({ err, file }, 'Failed to apply database migration');
      throw err;
    } finally {
      client.release();
    }
  }
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isEntrypoint) {
  runMigrations()
    .then(async () => {
      logger.info('All migrations completed');
      await closePool();
      process.exit(0);
    })
    .catch(async (err) => {
      logger.error({ err }, 'Migration script failed');
      await closePool();
      process.exit(1);
    });
}
