import { randomUUID } from 'node:crypto';
import type { ComparisonMethod, RunOutcomeStatus, ValueAmendmentInput } from '@aura/contracts';

export const VENUS_EVIDENCE_SCHEMA = 'venus.evidence.v1';
export const VENUS_AMENDMENT_SCHEMA = 'venus.evidence.amendment.v1';
export const VENUS_PLUGIN_NAME = 'venus-evidence';
export const VENUS_PLUGIN_VERSION = '0.1.0';

export const MAX_TOOL_EVENTS = 256;
export const MAX_APPROVAL_EVENTS = 64;

export function safeName(value: unknown, limit = 128): string {
  // eslint-disable-next-line no-control-regex
  return String(value ?? '').replace(/[\x00-\x1f\x7f]+/g, '').slice(0, limit);
}

export function safeToken(value: unknown, limit = 32): string {
  const token = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.:-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, limit);
  return token || 'other';
}

export function utcIso(epochMs?: number): string {
  const date = epochMs !== undefined ? new Date(epochMs) : new Date();
  return date.toISOString();
}

export interface ValueBlock {
  baseline_minutes: string | null;
  human_review_minutes: string | null;
  delivery_cost: string | null;
  comparison_method: ComparisonMethod | null;
  savings_minutes: string | null;
  savings_status: 'known' | 'unknown';
}

export function valueBlock(inputs: Partial<{
  baseline_minutes: string | number | null;
  human_review_minutes: string | number | null;
  delivery_cost: string | number | null;
  comparison_method: ComparisonMethod | null;
}> = {}): ValueBlock {
  const toOptNum = (v: unknown): number | null => {
    if (v === null || v === undefined) return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const base = toOptNum(inputs.baseline_minutes);
  const review = toOptNum(inputs.human_review_minutes);
  const delivery = toOptNum(inputs.delivery_cost);
  const method =
    inputs.comparison_method === 'manual' || inputs.comparison_method === 'existing_ai_tool'
      ? inputs.comparison_method
      : null;

  const hasSavings = base !== null && review !== null;
  return {
    baseline_minutes: base !== null ? String(base) : null,
    human_review_minutes: review !== null ? String(review) : null,
    delivery_cost: delivery !== null ? String(delivery) : null,
    comparison_method: method,
    savings_minutes: hasSavings ? String(base - review) : null,
    savings_status: hasSavings ? 'known' : 'unknown',
  };
}

export interface ToolEventMeta {
  tool: string;
  status: 'success' | 'error' | 'denied' | 'blocked';
  duration_ms: number | null;
}

export interface ApprovalEventMeta {
  kind: string;
  outcome: 'approved' | 'denied' | 'other';
  wait_ms: number | null;
}

export class RunAccumulator {
  readonly recordId: string;
  readonly sessionId: string;
  readonly source: 'measured_runtime' | 'fixture';
  readonly startedAt: string;

  private apiAttempts = 0;
  private apiErrors = 0;
  private tokensComplete = true;
  private inputTokens = 0;
  private outputTokens = 0;
  private model = '';
  private provider = '';
  private costUsd: number | null = null;
  private costStatus: 'reported' | 'estimated' | 'included' | 'unknown' = 'unknown';
  private costSource = 'none';
  private tools: ToolEventMeta[] = [];
  private droppedTools = 0;
  private approvals: ApprovalEventMeta[] = [];
  private droppedApprovals = 0;

  constructor(
    sessionId: string,
    options: { recordId?: string; source?: 'measured_runtime' | 'fixture'; startedAt?: string } = {},
  ) {
    this.recordId = options.recordId ?? randomUUID().replace(/-/g, '');
    this.sessionId = sessionId;
    this.source = options.source ?? 'measured_runtime';
    this.startedAt = options.startedAt ?? utcIso();
  }

  addApiSuccess(params: {
    model?: string;
    provider?: string;
    inputTokens?: number | null;
    outputTokens?: number | null;
    costUsd?: number | null;
    costStatus?: 'reported' | 'estimated' | 'included' | 'unknown';
    costSource?: string;
  }): void {
    this.apiAttempts += 1;
    if (params.model) this.model = safeName(params.model);
    if (params.provider) this.provider = safeName(params.provider);
    if (params.inputTokens != null && params.outputTokens != null) {
      this.inputTokens += Math.max(0, Math.floor(params.inputTokens));
      this.outputTokens += Math.max(0, Math.floor(params.outputTokens));
    } else {
      this.tokensComplete = false;
    }
    if (params.costUsd != null && params.costStatus && params.costStatus !== 'unknown') {
      this.costUsd = (this.costUsd ?? 0) + params.costUsd;
      this.costStatus = params.costStatus;
      this.costSource = params.costSource ?? 'provider';
    }
  }

  addApiError(): void {
    this.apiAttempts += 1;
    this.apiErrors += 1;
  }

  addTool(event: ToolEventMeta): void {
    if (this.tools.length >= MAX_TOOL_EVENTS) {
      this.droppedTools += 1;
      return;
    }
    this.tools.push({
      tool: safeName(event.tool),
      status: event.status,
      duration_ms: event.duration_ms,
    });
  }

  addApproval(event: ApprovalEventMeta): void {
    if (this.approvals.length >= MAX_APPROVAL_EVENTS) {
      this.droppedApprovals += 1;
      return;
    }
    this.approvals.push({
      kind: safeToken(event.kind),
      outcome: event.outcome,
      wait_ms: event.wait_ms,
    });
  }

  finalize(params: {
    status: RunOutcomeStatus;
    durationMs: number;
    endedAt?: string;
    tenantId?: string;
    workspaceId?: string;
  }): Record<string, unknown> {
    const totalTokens = this.tokensComplete ? this.inputTokens + this.outputTokens : null;
    const waitMsTotal = this.approvals.reduce((sum, a) => sum + (a.wait_ms ?? 0), 0);

    return {
      schema: VENUS_EVIDENCE_SCHEMA,
      record_id: this.recordId,
      session_id: this.sessionId,
      ...(params.tenantId ? { tenant_id: params.tenantId } : {}),
      ...(params.workspaceId ? { workspace_id: params.workspaceId } : {}),
      outcome: {
        status: params.status,
        duration_ms: Math.max(0, Math.round(params.durationMs)),
      },
      api: {
        attempts: this.apiAttempts,
        errors: this.apiErrors,
        model: this.model || null,
        provider: this.provider || null,
      },
      tokens: {
        complete: this.tokensComplete && this.apiAttempts > 0,
        input: this.tokensComplete ? this.inputTokens : null,
        output: this.tokensComplete ? this.outputTokens : null,
        total: totalTokens,
      },
      cost: {
        amount_usd: this.costUsd,
        status: this.costStatus,
        source: this.costSource,
      },
      tools: {
        total: this.tools.length + this.droppedTools,
        events: this.tools,
      },
      approvals: {
        total: this.approvals.length + this.droppedApprovals,
        wait_ms_total: waitMsTotal,
        events: this.approvals,
      },
      buffer: {
        dropped_records: this.droppedTools + this.droppedApprovals,
        unattributed_events: 0,
      },
      value: valueBlock(),
      provenance: {
        source: this.source,
        plugin: VENUS_PLUGIN_NAME,
        plugin_version: VENUS_PLUGIN_VERSION,
        started_at: this.startedAt,
        ended_at: params.endedAt ?? utcIso(),
      },
    };
  }
}

export function createValueAmendment(params: {
  runRecordId: string;
  sessionId: string;
  existingAmendments: Record<string, unknown>[];
  input: ValueAmendmentInput;
}): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const prev of params.existingAmendments) {
    const fields = prev.fields as Record<string, unknown> | undefined;
    if (fields) {
      Object.assign(merged, fields);
    }
  }
  const newFields: Record<string, unknown> = {};
  if (params.input.baselineMinutes !== undefined) {
    newFields.baseline_minutes = String(params.input.baselineMinutes);
  }
  if (params.input.humanReviewMinutes !== undefined) {
    newFields.human_review_minutes = String(params.input.humanReviewMinutes);
  }
  if (params.input.deliveryCost !== undefined) {
    newFields.delivery_cost = String(params.input.deliveryCost);
  }
  if (params.input.comparisonMethod !== undefined) {
    newFields.comparison_method = params.input.comparisonMethod;
  }
  Object.assign(merged, newFields);

  return {
    schema: VENUS_AMENDMENT_SCHEMA,
    record_id: randomUUID().replace(/-/g, ''),
    amends_record_id: params.runRecordId,
    session_id: params.sessionId,
    fields: newFields,
    value: valueBlock(merged),
    provenance: {
      source: 'human_input',
      plugin: VENUS_PLUGIN_NAME,
      plugin_version: VENUS_PLUGIN_VERSION,
      recorded_at: utcIso(),
    },
  };
}
