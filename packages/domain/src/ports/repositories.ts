import type { ChatMessage, TenantScope } from '@aura/contracts';

export interface ThreadRecord {
  id: string;
  tenantId: string;
  workspaceId: string;
  userId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface ThreadRepository {
  createThread(scope: TenantScope, title: string): Promise<ThreadRecord>;
  getThread(scope: TenantScope, threadId: string): Promise<ThreadRecord | null>;
  listThreads(scope: TenantScope): Promise<ThreadRecord[]>;
  appendMessage(scope: TenantScope, threadId: string, msg: ChatMessage): Promise<void>;
  getMessages(scope: TenantScope, threadId: string): Promise<ChatMessage[]>;
}

export interface EvidenceRepository {
  appendRecord(scope: TenantScope, record: Record<string, unknown>): Promise<void>;
  getRunWithAmendmentsAndSignoffs(
    scope: TenantScope,
    runId: string,
  ): Promise<{
    run: Record<string, unknown> | null;
    amendments: Record<string, unknown>[];
    signoffs: Record<string, unknown>[];
  }>;
  listRuns(scope: TenantScope, limit?: number): Promise<Record<string, unknown>[]>;
}

export interface SpendReservationRecord {
  id: string;
  tenantId: string;
  workspaceId: string;
  threadId: string;
  day: string;
  model: string;
  reservedUsd: number;
  actualUsd: number | null;
  status: 'reserved' | 'completed' | 'declined' | 'usage_unknown';
}

export interface SpendRepository {
  reserveWithinCaps(params: {
    scope: TenantScope;
    threadId: string;
    model: string;
    estimatedUsd: number;
    perChatCapUsd: number;
    perDayCapUsd: number;
  }): Promise<SpendReservationRecord>;

  settle(
    scope: TenantScope,
    reservationId: string,
    actualUsd: number | null,
    status: 'completed' | 'declined' | 'usage_unknown',
  ): Promise<void>;
}
