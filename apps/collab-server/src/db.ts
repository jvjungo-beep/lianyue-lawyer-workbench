import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg, { type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import type { CollabConfig } from './config.js';

const { Pool } = pg;
export type DbPool = pg.Pool;
export type DbClient = PoolClient;

export function createPool(config: CollabConfig): DbPool {
  if (!config.databaseUrl) throw new Error('COLLAB_DATABASE_URL or DATABASE_URL is required.');
  const pool = new Pool({
    connectionString: config.databaseUrl,
    max: config.databaseMax,
    ssl: config.databaseSsl ? { rejectUnauthorized: true } : undefined,
    application_name: 'litigation-collab-api'
  });
  pool.on('connect', (client) => {
    void client.query("SET TIME ZONE 'UTC'");
  });
  return pool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  client: DbPool | PoolClient,
  text: string,
  values: readonly unknown[] = []
): Promise<QueryResult<T>> {
  return client.query<T>(text, [...values]);
}

export async function withTransaction<T>(pool: DbPool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export function migrationsDirectory(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
}

export async function runMigrations(pool: DbPool): Promise<string[]> {
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', ['litigation-collab-migrations-v1']);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    const files = (await readdir(migrationsDirectory()))
      .filter((file) => /^\d{4}_.+\.sql$/.test(file))
      .sort();
    for (const file of files) {
      const version = file.slice(0, 4);
      const sql = await readFile(path.join(migrationsDirectory(), file), 'utf8');
      const checksum = createHash('sha256').update(sql, 'utf8').digest('hex');
      const existing = await client.query<{ checksum: string }>(
        'SELECT checksum FROM schema_migrations WHERE version = $1',
        [version]
      );
      if (existing.rowCount === 1) {
        if (existing.rows[0]!.checksum !== checksum) throw new Error(`Migration ${version} checksum changed.`);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(version, checksum) VALUES ($1, $2)', [version, checksum]);
        await client.query('COMMIT');
        applied.push(version);
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      }
    }
    return applied;
  } finally {
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', ['litigation-collab-migrations-v1']).catch(() => undefined);
    client.release();
  }
}
