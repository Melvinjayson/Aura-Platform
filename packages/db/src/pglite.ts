import { drizzle } from 'drizzle-orm/pglite';
import * as schema from './schema.js';
import { runMigrationsOnClient, type MigrationQueryClient } from './migrate.js';
import type { AuraDb } from './repositories.js';

export interface PgliteDatabase {
  db: AuraDb;
  close: () => Promise<void>;
  /** `true` when a filesystem directory was used, so data survives a process restart. */
  persistent: boolean;
}

/**
 * Embedded PostgreSQL + pgvector for environments without a database server.
 *
 * This is the same SQL engine and the same migrations as the Compose path, not an in-memory fake:
 * it exists so a private preview and integration tests can prove persistence, constraints and
 * migration behaviour on a host that cannot run Docker. The deployment path remains PostgreSQL.
 *
 * The driver is imported dynamically so a server-backed deployment never pays for loading the WASM
 * engine, and the vector extension is loaded only in this mode.
 */
export async function createPgliteDb(options: {
  dataDir?: string;
  migrate?: boolean;
  log?: (message: string) => void;
} = {}): Promise<PgliteDatabase> {
  const [{ PGlite }, { vector }] = await Promise.all([
    import('@electric-sql/pglite'),
    import('@electric-sql/pglite-pgvector'),
  ]);

  const persistent = Boolean(options.dataDir && options.dataDir !== 'memory');
  const client = persistent
    ? new PGlite(options.dataDir!, { extensions: { vector } })
    : new PGlite({ extensions: { vector } });

  await client.waitReady;

  if (options.migrate !== false) {
    const migrationClient = {
      query: ((sql: string, params?: unknown[]) =>
        client.query(sql, params)) as unknown as MigrationQueryClient['query'],
      exec: (sql: string) => client.exec(sql),
      release: () => {},
    } as MigrationQueryClient;
    await runMigrationsOnClient(migrationClient, {
      log: options.log,
      // A single embedded connection needs no cross-process lock.
      advisoryLock: false,
    });
  }

  const db = drizzle(client, { schema }) as unknown as AuraDb;
  return { db, close: () => client.close(), persistent };
}
