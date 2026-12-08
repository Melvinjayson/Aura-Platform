import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { TenantScope } from '@aura/contracts';
import {
  isFinanceApprovalRecord,
  isFinanceBriefRecord,
  type FinanceApprovalRecord,
  type FinanceBriefRecord,
  type FinanceBriefRepository,
} from '@aura/domain';
import * as schema from './schema.js';
import type { AuraDb } from './repositories.js';

/**
 * Finance records share `evidence_ledger` with agent runs. `run_id` is the deterministic brief id
 * and `record_kind` separates the brief from its append-only approval history.
 */
export class DrizzleFinanceBriefRepository implements FinanceBriefRepository {
  constructor(private readonly db: AuraDb) {}

  async saveBrief(
    scope: TenantScope,
    record: FinanceBriefRecord,
  ): Promise<{ created: boolean; record: FinanceBriefRecord }> {
    const inserted = await this.db
      .insert(schema.evidenceLedger)
      .values({
        tenantId: scope.tenantId,
        workspaceId: scope.workspaceId,
        runId: record.brief_id,
        recordKind: 'finance_brief',
        payload: record as unknown as Record<string, unknown>,
      })
      .onConflictDoNothing()
      .returning({ id: schema.evidenceLedger.id });

    const stored = await this.getBrief(scope, record.brief_id);
    if (!stored) throw new Error('Finance brief was not persisted');
    return { created: inserted.length > 0, record: stored };
  }

  async getBrief(scope: TenantScope, briefId: string): Promise<FinanceBriefRecord | null> {
    const [row] = await this.db
      .select()
      .from(schema.evidenceLedger)
      .where(
        and(
          eq(schema.evidenceLedger.tenantId, scope.tenantId),
          eq(schema.evidenceLedger.workspaceId, scope.workspaceId),
          eq(schema.evidenceLedger.recordKind, 'finance_brief'),
          eq(schema.evidenceLedger.runId, briefId),
        ),
      )
      .limit(1);
    return row && isFinanceBriefRecord(row.payload) ? row.payload : null;
  }

  async listBriefs(scope: TenantScope, limit = 50): Promise<FinanceBriefRecord[]> {
    const rows = await this.db
      .select()
      .from(schema.evidenceLedger)
      .where(
        and(
          eq(schema.evidenceLedger.tenantId, scope.tenantId),
          eq(schema.evidenceLedger.workspaceId, scope.workspaceId),
          eq(schema.evidenceLedger.recordKind, 'finance_brief'),
        ),
      )
      .orderBy(desc(schema.evidenceLedger.createdAt))
      .limit(limit);
    const briefs: FinanceBriefRecord[] = [];
    for (const row of rows) {
      if (isFinanceBriefRecord(row.payload)) briefs.push(row.payload);
    }
    return briefs;
  }

  async appendApproval(scope: TenantScope, record: FinanceApprovalRecord): Promise<void> {
    await this.db.insert(schema.evidenceLedger).values({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      runId: record.brief_id,
      recordKind: 'finance_approval',
      payload: record as unknown as Record<string, unknown>,
    });
  }

  async listApprovals(scope: TenantScope, briefId: string): Promise<FinanceApprovalRecord[]> {
    const rows = await this.db
      .select()
      .from(schema.evidenceLedger)
      .where(
        and(
          eq(schema.evidenceLedger.tenantId, scope.tenantId),
          eq(schema.evidenceLedger.workspaceId, scope.workspaceId),
          eq(schema.evidenceLedger.recordKind, 'finance_approval'),
          eq(schema.evidenceLedger.runId, briefId),
        ),
      )
      .orderBy(asc(sql`(payload->>'sequence')::int`));
    const approvals: FinanceApprovalRecord[] = [];
    for (const row of rows) {
      if (isFinanceApprovalRecord(row.payload)) approvals.push(row.payload);
    }
    return approvals;
  }
}
