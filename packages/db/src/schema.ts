import {
  customType,
  doublePrecision,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const vector = customType<{ data: number[]; driverData: string }>({
  dataType() {
    return 'vector(1536)';
  },
  toDriver(value: number[]): string {
    return `[${value.join(',')}]`;
  },
  fromDriver(value: string): number[] {
    return value
      .replace(/^\[|\]$/g, '')
      .split(',')
      .filter(Boolean)
      .map(Number);
  },
});

export const threads = pgTable(
  'threads',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id').notNull(),
    userId: text('user_id').notNull(),
    title: text('title').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('threads_scope_idx').on(t.tenantId, t.workspaceId, t.updatedAt)],
);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id').notNull(),
    threadId: uuid('thread_id')
      .notNull()
      .references(() => threads.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    content: text('content').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('messages_thread_scope_idx').on(t.tenantId, t.workspaceId, t.threadId, t.createdAt)],
);

/**
 * Append-only ledger for venus.evidence.v1, venus.evidence.amendment.v1, in-toto sign-offs, and
 * aura.finance.{brief,approval}.v1. One ledger authority, so agent and finance evidence cannot drift.
 */
export const evidenceLedger = pgTable(
  'evidence_ledger',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id').notNull(),
    runId: text('run_id').notNull(),
    recordKind: text('record_kind').notNull(), // 'run' | 'amendment' | 'signoff'
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('evidence_run_scope_idx').on(t.tenantId, t.workspaceId, t.runId, t.createdAt)],
);

export const spendLedger = pgTable(
  'spend_ledger',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id').notNull(),
    threadId: text('thread_id').notNull(),
    day: text('day').notNull(),
    model: text('model').notNull(),
    reservedUsd: doublePrecision('reserved_usd').notNull(),
    actualUsd: doublePrecision('actual_usd'),
    status: text('status').notNull(), // 'reserved' | 'completed' | 'declined' | 'usage_unknown'
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('spend_scope_day_idx').on(t.tenantId, t.workspaceId, t.day)],
);

export const memoryChunks = pgTable(
  'memory_chunks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id').notNull(),
    threadId: text('thread_id'),
    content: text('content').notNull(),
    embedding: vector('embedding'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('memory_scope_idx').on(t.tenantId, t.workspaceId)],
);

/** Private-preview identity. The server resolves scope from these rows, never from headers. */
export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    displayName: text('display_name').notNull(),
    status: text('status').notNull().default('active'), // 'active' | 'disabled'
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('users_email_idx').on(t.email)],
);

export const tenantMemberships = pgTable(
  'tenant_memberships',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id').notNull(),
    role: text('role').notNull().default('member'), // owner | admin | member | viewer
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('tenant_memberships_identity_idx').on(t.userId, t.tenantId, t.workspaceId),
    index('tenant_memberships_user_idx').on(t.userId),
  ],
);
