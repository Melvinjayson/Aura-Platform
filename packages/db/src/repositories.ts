import { and, desc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import pg from 'pg';
import type { ChatMessage, TenantScope } from '@aura/contracts';
import {
  assertWithinCaps,
  extractEvidenceRunId,
  type EvidenceRepository,
  type SpendRepository,
  type SpendReservationRecord,
  type ThreadRecord,
  type ThreadRepository,
} from '@aura/domain';
import * as schema from './schema.js';

export type AuraDb = PgDatabase<any, typeof schema>;

export function createPoolAndDb(databaseUrl: string): { pool: pg.Pool; db: AuraDb } {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const db = drizzle(pool, { schema });
  return { pool, db };
}

export class DrizzleThreadRepository implements ThreadRepository {
  constructor(private readonly db: AuraDb) {}

  async createThread(scope: TenantScope, title: string): Promise<ThreadRecord> {
    const [row] = await this.db
      .insert(schema.threads)
      .values({
        tenantId: scope.tenantId,
        workspaceId: scope.workspaceId,
        userId: scope.userId,
        title,
      })
      .returning();
    return {
      id: row!.id,
      tenantId: row!.tenantId,
      workspaceId: row!.workspaceId,
      userId: row!.userId,
      title: row!.title,
      createdAt: row!.createdAt.toISOString(),
      updatedAt: row!.updatedAt.toISOString(),
    };
  }

  async getThread(scope: TenantScope, threadId: string): Promise<ThreadRecord | null> {
    const [row] = await this.db
      .select()
      .from(schema.threads)
      .where(
        and(
          eq(schema.threads.id, threadId),
          eq(schema.threads.tenantId, scope.tenantId),
          eq(schema.threads.workspaceId, scope.workspaceId),
        ),
      )
      .limit(1);
    if (!row) return null;
    return {
      id: row.id,
      tenantId: row.tenantId,
      workspaceId: row.workspaceId,
      userId: row.userId,
      title: row.title,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async listThreads(scope: TenantScope): Promise<ThreadRecord[]> {
    const rows = await this.db
      .select()
      .from(schema.threads)
      .where(
        and(
          eq(schema.threads.tenantId, scope.tenantId),
          eq(schema.threads.workspaceId, scope.workspaceId),
        ),
      )
      .orderBy(desc(schema.threads.updatedAt))
      .limit(100);
    return rows.map((row) => ({
      id: row.id,
      tenantId: row.tenantId,
      workspaceId: row.workspaceId,
      userId: row.userId,
      title: row.title,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  async appendMessage(scope: TenantScope, threadId: string, msg: ChatMessage): Promise<void> {
    await this.db.insert(schema.messages).values({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      threadId,
      role: msg.role,
      content: msg.content,
      createdAt: new Date(msg.createdAt),
    });
  }

  async getMessages(scope: TenantScope, threadId: string): Promise<ChatMessage[]> {
    const rows = await this.db
      .select()
      .from(schema.messages)
      .where(
        and(
          eq(schema.messages.threadId, threadId),
          eq(schema.messages.tenantId, scope.tenantId),
          eq(schema.messages.workspaceId, scope.workspaceId),
        ),
      )
      .orderBy(schema.messages.createdAt);
    return rows.map((r) => ({
      id: r.id,
      role: r.role as ChatMessage['role'],
      content: r.content,
      createdAt: r.createdAt.toISOString(),
    }));
  }
}

export class DrizzleEvidenceRepository implements EvidenceRepository {
  constructor(private readonly db: AuraDb) {}

  async appendRecord(scope: TenantScope, record: Record<string, unknown>): Promise<void> {
    const schemaId = String(record.schema ?? '');
    const recordKind =
      record._type === 'https://in-toto.io/Statement/v1'
        ? 'signoff'
        : schemaId === 'venus.evidence.amendment.v1'
          ? 'amendment'
          : 'run';
    const runId = extractEvidenceRunId(record);
    await this.db.insert(schema.evidenceLedger).values({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      runId,
      recordKind,
      payload: record,
    });
  }

  async getRunWithAmendmentsAndSignoffs(scope: TenantScope, runId: string) {
    const rows = await this.db
      .select()
      .from(schema.evidenceLedger)
      .where(
        and(
          eq(schema.evidenceLedger.tenantId, scope.tenantId),
          eq(schema.evidenceLedger.workspaceId, scope.workspaceId),
          eq(schema.evidenceLedger.runId, runId),
        ),
      )
      .orderBy(schema.evidenceLedger.createdAt);

    let run: Record<string, unknown> | null = null;
    const amendments: Record<string, unknown>[] = [];
    const signoffs: Record<string, unknown>[] = [];
    for (const row of rows) {
      if (row.recordKind === 'run') run = row.payload;
      else if (row.recordKind === 'amendment') amendments.push(row.payload);
      else if (row.recordKind === 'signoff') signoffs.push(row.payload);
    }
    return { run, amendments, signoffs };
  }

  async listRuns(scope: TenantScope, limit = 50): Promise<Record<string, unknown>[]> {
    const rows = await this.db
      .select()
      .from(schema.evidenceLedger)
      .where(
        and(
          eq(schema.evidenceLedger.tenantId, scope.tenantId),
          eq(schema.evidenceLedger.workspaceId, scope.workspaceId),
          eq(schema.evidenceLedger.recordKind, 'run'),
        ),
      )
      .orderBy(desc(schema.evidenceLedger.createdAt))
      .limit(limit);
    return rows.map((r) => r.payload);
  }
}

export class DrizzleSpendRepository implements SpendRepository {
  constructor(private readonly db: AuraDb) {}

  async reserveWithinCaps(params: {
    scope: TenantScope;
    threadId: string;
    model: string;
    estimatedUsd: number;
    perChatCapUsd: number;
    perDayCapUsd: number;
  }): Promise<SpendReservationRecord> {
    const day = new Date().toISOString().slice(0, 10);
    return await this.db.transaction(async (tx) => {
      const [chatAgg] = await tx
        .select({
          total: sql<number>`coalesce(sum(coalesce(${schema.spendLedger.actualUsd}, ${schema.spendLedger.reservedUsd})), 0)`,
        })
        .from(schema.spendLedger)
        .where(
          and(
            eq(schema.spendLedger.tenantId, params.scope.tenantId),
            eq(schema.spendLedger.workspaceId, params.scope.workspaceId),
            eq(schema.spendLedger.threadId, params.threadId),
          ),
        );

      const [dayAgg] = await tx
        .select({
          total: sql<number>`coalesce(sum(coalesce(${schema.spendLedger.actualUsd}, ${schema.spendLedger.reservedUsd})), 0)`,
        })
        .from(schema.spendLedger)
        .where(
          and(
            eq(schema.spendLedger.tenantId, params.scope.tenantId),
            eq(schema.spendLedger.workspaceId, params.scope.workspaceId),
            eq(schema.spendLedger.day, day),
          ),
        );

      assertWithinCaps({
        chatSpentUsd: Number(chatAgg?.total ?? 0),
        daySpentUsd: Number(dayAgg?.total ?? 0),
        estimatedUsd: params.estimatedUsd,
        perChatCapUsd: params.perChatCapUsd,
        perDayCapUsd: params.perDayCapUsd,
      });

      const [inserted] = await tx
        .insert(schema.spendLedger)
        .values({
          tenantId: params.scope.tenantId,
          workspaceId: params.scope.workspaceId,
          threadId: params.threadId,
          day,
          model: params.model,
          reservedUsd: params.estimatedUsd,
          status: 'reserved',
        })
        .returning();

      return {
        id: inserted!.id,
        tenantId: inserted!.tenantId,
        workspaceId: inserted!.workspaceId,
        threadId: inserted!.threadId,
        day: inserted!.day,
        model: inserted!.model,
        reservedUsd: inserted!.reservedUsd,
        actualUsd: inserted!.actualUsd,
        status: inserted!.status as SpendReservationRecord['status'],
      };
    });
  }

  async settle(
    scope: TenantScope,
    reservationId: string,
    actualUsd: number | null,
    status: 'completed' | 'declined' | 'usage_unknown',
  ): Promise<void> {
    await this.db
      .update(schema.spendLedger)
      .set({ actualUsd, status })
      .where(
        and(
          eq(schema.spendLedger.id, reservationId),
          eq(schema.spendLedger.tenantId, scope.tenantId),
          eq(schema.spendLedger.workspaceId, scope.workspaceId),
        ),
      );
  }
}
