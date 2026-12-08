import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

/**
 * Forward-only, checksummed SQL migrations.
 *
 * The runner deliberately does not use an ORM migration framework: the schema is small, and the
 * demo must be able to bootstrap a fresh pgvector database with `docker compose up` and no extra
 * tooling. A changed checksum for an applied version is an error, not a silent re-run.
 */

export const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

const MIGRATION_RE = /^\d{4}_[a-z0-9_]+\.sql$/;
const ADVISORY_LOCK_KEY = 4_929_001;

export class MigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationError';
  }
}

export interface MigrationFile {
  version: string;
  path: string;
  sql: string;
  checksum: string;
}

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

export function checksum(sql: string): string {
  return createHash('sha256').update(sql, 'utf8').digest('hex');
}

export function loadMigrations(dir: string = MIGRATIONS_DIR): MigrationFile[] {
  const names = readdirSync(dir)
    .filter((name) => MIGRATION_RE.test(name))
    .sort();

  if (names.length === 0) throw new MigrationError(`No migrations found in ${dir}`);

  return names.map((name) => {
    const path = join(dir, name);
    const sql = readFileSync(path, 'utf8');
    return { version: name.replace(/\.sql$/, ''), path, sql, checksum: checksum(sql) };
  });
}

export interface MigrationQueryClient {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /** Simple-query path for multi-statement migration files (PGlite). */
  exec?(sql: string): Promise<unknown>;
  release(): void;
}

export async function runMigrationsOnClient(
  client: MigrationQueryClient,
  options: {
    dir?: string;
    log?: (message: string) => void;
    advisoryLock?: boolean;
  } = {},
): Promise<MigrationResult> {
  const migrations = loadMigrations(options.dir);
  const useLock = options.advisoryLock ?? true;

  try {
    if (useLock) await client.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK_KEY]);
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         version text PRIMARY KEY,
         checksum text NOT NULL,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`,
    );

    const { rows } = await client.query<{ version: string; checksum: string }>(
      'SELECT version, checksum FROM schema_migrations',
    );
    const recorded = new Map(rows.map((row) => [row.version, row.checksum]));

    const applied: string[] = [];
    const skipped: string[] = [];

    for (const migration of migrations) {
      const previous = recorded.get(migration.version);
      if (previous !== undefined) {
        if (previous !== migration.checksum) {
          throw new MigrationError(
            `Checksum mismatch for ${migration.version}: already applied as ${previous}, ` +
              `file is now ${migration.checksum}. Add a new migration instead of editing history.`,
          );
        }
        skipped.push(migration.version);
        continue;
      }

      await client.query('BEGIN');
      try {
        // PGlite's extended protocol rejects multi-statement strings, so use exec when available.
        if (client.exec) await client.exec(migration.sql);
        else await client.query(migration.sql);
        await client.query(
          'INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)',
          [migration.version, migration.checksum],
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        const reason = err instanceof Error ? err.message : String(err);
        throw new MigrationError(`Migration ${migration.version} failed: ${reason}`);
      }

      applied.push(migration.version);
      options.log?.(`migrated ${migration.version}`);
    }

    return { applied, skipped };
  } finally {
    if (useLock) await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]);
    client.release();
  }
}

export async function runMigrations(
  pool: pg.Pool,
  options: { dir?: string; log?: (message: string) => void } = {},
): Promise<MigrationResult> {
  const pooled = await pool.connect();
  const client = {
    query: (sql: string, params?: unknown[]) =>
      pooled.query(sql, params as never[]) as unknown as Promise<{
        rows: Record<string, unknown>[];
      }>,
    release: () => pooled.release(),
  } as unknown as MigrationQueryClient;
  return await runMigrationsOnClient(client, options);
}

/**
 * One-shot bootstrap for containers and local dev: opens its own pool, migrates, closes it.
 * The API calls this only when `AURA_AUTO_MIGRATE=1`, so a database shared with other services is
 * never migrated implicitly.
 */
export async function migrateDatabase(
  databaseUrl: string,
  log: (message: string) => void = () => {},
): Promise<MigrationResult> {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
  try {
    return await runMigrations(pool, { log });
  } finally {
    await pool.end();
  }
}
