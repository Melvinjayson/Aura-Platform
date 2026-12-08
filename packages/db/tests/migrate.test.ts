import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { loadMigrations, MigrationError, runMigrations } from '../src/index.js';

class FakeClient {
  readonly applied = new Map<string, string>();
  failOn: string | null = null;
  readonly log: string[] = [];

  async query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }> {
    const normalised = sql.replace(/\s+/g, ' ').trim();
    this.log.push(normalised);

    if (this.failOn && normalised.includes(this.failOn)) {
      throw new Error('simulated database failure');
    }
    if (normalised.includes('FROM schema_migrations')) {
      return {
        rows: Array.from(this.applied, ([version, checksum]) => ({ version, checksum })) as T[],
      };
    }
    if (normalised.startsWith('INSERT INTO schema_migrations')) {
      this.applied.set(String(params?.[0]), String(params?.[1]));
    }
    return { rows: [] };
  }

  release(): void {
    // no-op
  }
}

function fakePool(client: FakeClient): pg.Pool {
  return { connect: async () => client } as unknown as pg.Pool;
}

const dirs: string[] = [];

function tempMigrations(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'aura-migrations-'));
  dirs.push(dir);
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('@aura/db migrations', () => {
  it('ships the initial schema and a stable checksum', () => {
    const files = loadMigrations();
    expect(files.map((file) => file.version)).toEqual(['0000_init', '0001_identity_and_finance']);
    expect(files[0]!.sql).toContain('CREATE TABLE IF NOT EXISTS threads');
    expect(files[0]!.sql).toContain('CREATE EXTENSION IF NOT EXISTS vector');
    expect(files[1]!.sql).toContain('CREATE TABLE IF NOT EXISTS users');
    expect(files[1]!.sql).toContain('CREATE TABLE IF NOT EXISTS tenant_memberships');
    expect(files[0]!.checksum).toMatch(/^[a-f0-9]{64}$/);
  });

  it('applies each migration once and records it', async () => {
    const dir = tempMigrations({
      '0001_one.sql': 'CREATE TABLE one (id int);',
      '0002_two.sql': 'CREATE TABLE two (id int);',
    });
    const client = new FakeClient();

    const first = await runMigrations(fakePool(client), { dir });
    expect(first).toEqual({ applied: ['0001_one', '0002_two'], skipped: [] });
    expect(client.applied.size).toBe(2);

    const second = await runMigrations(fakePool(client), { dir });
    expect(second).toEqual({ applied: [], skipped: ['0001_one', '0002_two'] });
  });

  it('refuses to re-run an edited migration', async () => {
    const dir = tempMigrations({ '0001_one.sql': 'CREATE TABLE one (id int);' });
    const client = new FakeClient();
    await runMigrations(fakePool(client), { dir });

    writeFileSync(join(dir, '0001_one.sql'), 'CREATE TABLE one (id bigint);');
    await expect(runMigrations(fakePool(client), { dir })).rejects.toBeInstanceOf(MigrationError);
  });

  it('rolls back a failing migration without recording it', async () => {
    const dir = tempMigrations({ '0001_broken.sql': 'CREATE TABLE broken (id int);' });
    const client = new FakeClient();
    client.failOn = 'CREATE TABLE broken';

    await expect(runMigrations(fakePool(client), { dir })).rejects.toThrow(
      'Migration 0001_broken failed',
    );
    expect(client.applied.size).toBe(0);
    expect(client.log).toContain('ROLLBACK');
  });
});
