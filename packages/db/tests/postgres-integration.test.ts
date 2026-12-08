import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import {
  createFinanceApprovalRecord,
  createFinanceBriefRecord,
  type FinanceBriefRecord,
} from '@aura/domain';
import {
  createPgliteDb,
  DrizzleFinanceBriefRepository,
  DrizzleIdentityRepository,
  loadMigrations,
  type PgliteDatabase,
} from '../src/index.js';

const ledgerCsv = [
  'id,date,description,amount',
  'L1,2026-01-01,Rent,-1000.00',
  'L2,2026-01-05,Client,500.00',
  'L3,2026-01-09,Unmatched,25.00',
].join('\n');
const bankCsv = [
  'id,date,description,amount',
  'B1,2026-01-02,Rent,-1000.00',
  'B2,2026-01-04,Client,500.00',
].join('\n');

function makeBrief(tenantId: string, workspaceId: string): FinanceBriefRecord {
  return createFinanceBriefRecord({
    tenantId,
    workspaceId,
    createdBy: 'user-1',
    baseCurrency: 'EUR',
    ledgerCsv,
    bankCsv,
    asOf: '2026-01-31T00:00:00.000Z',
    period: '2026-01',
  }).record;
}

describe('@aura/db embedded PostgreSQL (PGlite + pgvector)', () => {
  let dir: string;
  let embedded: PgliteDatabase;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'aura-pglite-'));
    embedded = await createPgliteDb({ dataDir: dir });
  }, 120_000);

  afterAll(async () => {
    await embedded?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('applies every migration file against a real SQL engine', async () => {
    const rows = await embedded.db.execute<{ version: string }>(
      sql`SELECT version FROM schema_migrations ORDER BY version`,
    );
    expect(rows.rows.map((row) => row.version)).toEqual(
      loadMigrations().map((migration) => migration.version),
    );
    expect(loadMigrations().map((migration) => migration.version)).toEqual([
      '0000_init',
      '0001_identity_and_finance',
    ]);

    const vector = await embedded.db.execute<{ extname: string }>(
      sql`SELECT extname FROM pg_extension WHERE extname = 'vector'`,
    );
    expect(vector.rows).toHaveLength(1);
  });

  it('resolves identity and workspace membership from stored rows', async () => {
    const identity = new DrizzleIdentityRepository(embedded.db);
    expect(await identity.countUsers()).toBe(0);

    const created = await identity.createUserWithWorkspace({
      email: 'Owner@Example.com',
      passwordHash: 'scrypt$placeholder',
      displayName: 'Owner',
      tenantId: 'tenant-a',
      workspaceId: 'ws-1',
      role: 'owner',
    });
    expect(created.user.email).toBe('owner@example.com');
    expect(created.membership.role).toBe('owner');

    expect((await identity.findUserByEmail('owner@example.com'))?.id).toBe(created.user.id);
    expect(await identity.getMembership(created.membership.id)).toMatchObject({
      tenantId: 'tenant-a',
      workspaceId: 'ws-1',
    });
    expect(await identity.findMembership(created.user.id, 'tenant-b', 'ws-1')).toBeNull();
    expect(await identity.countUsers()).toBe(1);
  });

  it('persists a brief once and isolates it by tenant', async () => {
    const briefs = new DrizzleFinanceBriefRepository(embedded.db);
    const scopeA = { tenantId: 'tenant-a', workspaceId: 'ws-1', userId: 'user-1', role: 'owner' as const };
    const scopeB = { tenantId: 'tenant-b', workspaceId: 'ws-1', userId: 'user-2', role: 'owner' as const };

    const record = makeBrief('tenant-a', 'ws-1');
    const first = await briefs.saveBrief(scopeA, record);
    expect(first.created).toBe(true);
    expect(first.record.brief_id).toBe(record.brief_id);

    const replay = await briefs.saveBrief(scopeA, record);
    expect(replay.created).toBe(false);
    expect(await briefs.listBriefs(scopeA)).toHaveLength(1);

    expect(await briefs.getBrief(scopeB, record.brief_id)).toBeNull();
    expect(await briefs.listBriefs(scopeB)).toHaveLength(0);
  });

  it('appends an ordered approval chain and refuses a forked sequence', async () => {
    const briefs = new DrizzleFinanceBriefRepository(embedded.db);
    const scope = { tenantId: 'tenant-a', workspaceId: 'ws-1', userId: 'user-1', role: 'owner' as const };
    const [brief] = await briefs.listBriefs(scope);
    expect(brief).toBeDefined();

    const first = createFinanceApprovalRecord({
      brief: brief!,
      priorApprovals: [],
      decision: 'needs_more',
      actor: 'user-1',
      note: 'Add the bank fee row',
    });
    const second = createFinanceApprovalRecord({
      brief: brief!,
      priorApprovals: [first],
      decision: 'approved',
      actor: 'user-2',
    });
    await briefs.appendApproval(scope, first);
    await briefs.appendApproval(scope, second);

    const approvals = await briefs.listApprovals(scope, brief!.brief_id);
    expect(approvals.map((approval) => approval.sequence)).toEqual([0, 1]);
    expect(approvals.map((approval) => approval.decision)).toEqual(['needs_more', 'approved']);

    await expect(briefs.appendApproval(scope, first)).rejects.toThrow();
  });

  it('keeps data after closing and reopening the data directory', async () => {
    const briefId = (await new DrizzleFinanceBriefRepository(embedded.db).listBriefs({
      tenantId: 'tenant-a',
      workspaceId: 'ws-1',
      userId: 'user-1',
      role: 'owner',
    }))[0]!.brief_id;

    await embedded.close();
    embedded = await createPgliteDb({ dataDir: dir });

    const scope = { tenantId: 'tenant-a', workspaceId: 'ws-1', userId: 'user-1', role: 'owner' as const };
    const reopened = await new DrizzleFinanceBriefRepository(embedded.db).getBrief(scope, briefId);
    expect(reopened?.brief_id).toBe(briefId);

    const identity = new DrizzleIdentityRepository(embedded.db);
    expect(await identity.findUserByEmail('owner@example.com')).not.toBeNull();
  }, 120_000);
});
