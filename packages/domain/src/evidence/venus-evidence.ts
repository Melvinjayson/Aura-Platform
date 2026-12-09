import { randomUUID } from 'node:crypto';
import type { ComparisonMethod, RunOutcomeStatus, ValueAmendmentInput } from '@aura/contracts';

/**
 * TypeScript producer for `venus.evidence.v1`.
 *
 * The canonical shape is the one `plugins/venus-evidence/evidence.py` writes: the Hermes plugin owns
 * the schema and Aura consumes it. This module must stay byte-compatible with that producer — the
 * shared golden record in `packages/contracts/evidence/fixtures/venus-evidence.v1.json` is asserted
 * against both implementations, so a drift on either side fails its own test suite instead of
 * quietly creating a second semantic authority.
 */

export const VENUS_EVIDENCE_SCHEMA = 'venus.evidence.v1';
export const VENUS_AMENDMENT_SCHEMA = 'venus.evidence.amendment.v1';
export const VENUS_PLUGIN_NAME = 'venus-evidence';
export const VENUS_PLUGIN_VERSION = '0.1.0';

export const MAX_TOOL_EVENTS = 256;
export const MAX_APPROVAL_EVENTS = 64;
export const MAX_ROUTE_SUGGESTIONS = 32;

export const TOOL_OUTCOMES = ['success', 'error', 'denied', 'blocked'] as const;
export type ToolOutcome = (typeof TOOL_OUTCOMES)[number];

export const ROUTES = ['conversation', 'clarify', 'tool'] as const;
export type EvidenceRoute = (typeof ROUTES)[number];

export const COMPARISON_METHODS = ['manual', 'existing_ai_tool'] as const;

const APPROVED = new Set(['once', 'session', 'always', 'approve', 'approved', 'allow', 'yes']);
const DENIED = new Set(['deny', 'denied', 'reject', 'rejected', 'no']);
const TERMINAL_APPROVAL_TOKENS = new Set(['timeout', 'cancelled', 'error']);

// Amounts are decimal strings on the canonical record. Twelve fractional digits covers every
// provider-reported figure we have seen and keeps addition exact instead of binary-float approximate.
const DECIMAL_SCALE = 12;
const DECIMAL_FACTOR = 10n ** BigInt(DECIMAL_SCALE);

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

function decimalString(value: unknown): string | null {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  const text = String(value).trim();
  if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
  return text;
}

function decimalToScaled(value: string): bigint {
  const [whole = '0', fraction = ''] = value.split('.');
  return BigInt(whole) * DECIMAL_FACTOR + BigInt((fraction + '0'.repeat(DECIMAL_SCALE)).slice(0, DECIMAL_SCALE));
}

function scaledToDecimal(value: bigint): string {
  const whole = value / DECIMAL_FACTOR;
  const fraction = (value % DECIMAL_FACTOR).toString().padStart(DECIMAL_SCALE, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : `${whole}`;
}

export type SavingsMinutes = number | 'unknown';

export interface ValueBlock {
  baseline_minutes: number | null;
  human_review_minutes: number | null;
  delivery_cost: string | null;
  comparison_method: ComparisonMethod | null;
  savings_minutes: SavingsMinutes;
  savings_status: 'computed' | 'unknown';
  supplied_by: 'human' | null;
}

export interface ValueInputs {
  baseline_minutes?: string | number | null;
  human_review_minutes?: string | number | null;
  delivery_cost?: string | number | null;
  comparison_method?: ComparisonMethod | null;
}

export function valueBlock(inputs: ValueInputs = {}): ValueBlock {
  const baseline = decimalString(inputs.baseline_minutes);
  const review = decimalString(inputs.human_review_minutes);
  const delivery = decimalString(inputs.delivery_cost);
  const method =
    inputs.comparison_method === 'manual' || inputs.comparison_method === 'existing_ai_tool'
      ? inputs.comparison_method
      : null;

  const known = baseline !== null && review !== null;
  return {
    baseline_minutes: baseline !== null ? Number(baseline) : null,
    human_review_minutes: review !== null ? Number(review) : null,
    delivery_cost: delivery,
    comparison_method: method,
    savings_minutes: known ? Number(baseline) - Number(review) : 'unknown',
    savings_status: known ? 'computed' : 'unknown',
    supplied_by: [baseline, review, delivery, method].some((v) => v !== null) ? 'human' : null,
  };
}

interface ToolResultMarkers {
  status?: unknown;
  user_consent?: unknown;
  approved?: unknown;
  user_summary?: boolean;
}

function resultMarkers(result: unknown): ToolResultMarkers {
  let parsed: unknown = result;
  if (typeof result === 'string') {
    if (!result.startsWith('{') || result.length > 65_536) return {};
    try {
      parsed = JSON.parse(result);
    } catch {
      return {};
    }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
  const envelope = parsed as Record<string, unknown>;
  return {
    status: envelope.status,
    user_consent: envelope.user_consent,
    approved: envelope.approved,
    user_summary: Boolean(envelope.user_summary),
  };
}

/** Mirrors `classify_tool` in the Python plugin: only an observer `ok` without refusal markers succeeds. */
export function classifyTool(
  status: unknown,
  result?: unknown,
  options: { approvalDenied?: boolean } = {},
): ToolOutcome {
  const markers = resultMarkers(result);
  const humanRefused =
    options.approvalDenied === true ||
    markers.user_consent === false ||
    markers.approved === false ||
    (markers.status === 'blocked' && markers.user_summary === true);
  if (humanRefused) return 'denied';
  const observer = String(status ?? '').toLowerCase();
  if (observer === 'blocked' || markers.status === 'blocked' || markers.status === 'pending_approval') {
    return 'blocked';
  }
  if (observer === 'denied') return 'denied';
  return observer === 'ok' ? 'success' : 'error';
}

export function approvalDecision(kind: string, outcome: unknown): string {
  const token = safeToken(outcome);
  if (kind !== 'approval') return token;
  if (APPROVED.has(token)) return 'approved';
  if (DENIED.has(token)) return 'denied';
  return TERMINAL_APPROVAL_TOKENS.has(token) ? token : 'other';
}

export function runOutcome(params: {
  completed?: boolean | null;
  failed?: boolean | null;
  interrupted?: boolean | null;
  apiSucceeded: number;
  apiErrors: number;
}): RunOutcomeStatus {
  if (params.interrupted) return 'partial';
  if (params.failed) return 'failed';
  if (params.completed === true) return 'completed';
  if (params.completed === false) {
    if (params.apiSucceeded > 0) return 'partial';
    return params.apiErrors > 0 ? 'failed' : 'unknown';
  }
  return 'unknown';
}

export interface Usage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_tokens?: number | null;
  cache_write_tokens?: number | null;
  reasoning_tokens?: number | null;
  cost_usd?: number | string | null;
  cost?: number | string | null;
}

interface RouteUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  requests: number;
  callsWithoutUsage: number;
  reportedScaled: bigint;
  reportedCalls: number;
}

function emptyRouteUsage(): RouteUsage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    requests: 0,
    callsWithoutUsage: 0,
    reportedScaled: 0n,
    reportedCalls: 0,
  };
}

function nonNegativeInt(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export interface ToolEventMeta {
  tool: string;
  status: unknown;
  result?: unknown;
  duration_ms?: number | null;
}

export interface ApprovalEventMeta {
  kind: string;
  outcome: unknown;
  wait_ms?: number | null;
}

export interface RunAccumulatorOptions {
  recordId?: string;
  source?: 'measured_runtime' | 'fixture';
  startedAt?: string;
}

export class RunAccumulator {
  readonly recordId: string;
  readonly sessionId: string;
  readonly source: 'measured_runtime' | 'fixture';
  readonly startedAt: string;

  private apiSucceeded = 0;
  private apiErrors = 0;
  private apiRetries = 0;
  private latencyMsTotal = 0;
  private latencyMsMax = 0;
  private model = '';
  private platform = '';
  private readonly routes = new Map<string, RouteUsage>();
  private readonly toolCounts: Record<ToolOutcome, number> = {
    success: 0,
    error: 0,
    denied: 0,
    blocked: 0,
  };
  private readonly tools: Array<{ name: string; outcome: ToolOutcome; duration_ms: number | null }> = [];
  private droppedTools = 0;
  private readonly approvals: Array<{ kind: string; outcome: string; wait_ms: number | null }> = [];
  private droppedApprovals = 0;
  private readonly routeSuggestions: Array<Record<string, unknown>> = [];
  private droppedRouteSuggestions = 0;
  private pendingDenials = 0;

  constructor(sessionId: string, options: RunAccumulatorOptions = {}) {
    this.recordId = options.recordId ?? randomUUID().replace(/-/g, '');
    this.sessionId = safeName(sessionId);
    this.source = options.source ?? 'measured_runtime';
    this.startedAt = options.startedAt ?? utcIso();
  }

  private latency(apiDuration: unknown): void {
    if (typeof apiDuration !== 'number' || !Number.isFinite(apiDuration)) return;
    const ms = Math.max(0, Math.round(apiDuration * 1000));
    this.latencyMsTotal += ms;
    this.latencyMsMax = Math.max(this.latencyMsMax, ms);
  }

  addApiSuccess(params: {
    model?: string;
    provider?: string;
    baseUrl?: string;
    apiDuration?: number | null;
    usage?: Usage | null;
    platform?: string;
  }): void {
    this.apiSucceeded += 1;
    this.latency(params.apiDuration ?? null);
    this.model = safeName(params.model) || this.model;
    this.platform = safeName(params.platform, 32) || this.platform;

    const key = [safeName(params.model), safeName(params.provider, 64), safeName(params.baseUrl, 256)].join('\u0000');
    const route = this.routes.get(key) ?? emptyRouteUsage();
    this.routes.set(key, route);
    route.requests += 1;

    if (!params.usage || typeof params.usage !== 'object') {
      route.callsWithoutUsage += 1;
      return;
    }
    route.input += nonNegativeInt(params.usage.input_tokens);
    route.output += nonNegativeInt(params.usage.output_tokens);
    route.cacheRead += nonNegativeInt(params.usage.cache_read_tokens);
    route.cacheWrite += nonNegativeInt(params.usage.cache_write_tokens);
    route.reasoning += nonNegativeInt(params.usage.reasoning_tokens);

    const reported = decimalString(params.usage.cost_usd ?? params.usage.cost ?? null);
    if (reported !== null) {
      route.reportedScaled += decimalToScaled(reported);
      route.reportedCalls += 1;
    }
  }

  addApiError(params: { apiDuration?: number | null; retryable?: boolean | null } = {}): void {
    this.apiErrors += 1;
    if (params.retryable) this.apiRetries += 1;
    this.latency(params.apiDuration ?? null);
  }

  addTool(event: ToolEventMeta): ToolOutcome {
    const observerOk = String(event.status ?? '').toLowerCase() === 'ok';
    const outcome = classifyTool(event.status, event.result, {
      approvalDenied: this.pendingDenials > 0 && !observerOk,
    });
    if (outcome === 'denied' && this.pendingDenials > 0) this.pendingDenials -= 1;
    this.toolCounts[outcome] += 1;
    if (this.tools.length >= MAX_TOOL_EVENTS) {
      this.droppedTools += 1;
      return outcome;
    }
    this.tools.push({
      name: safeName(event.tool),
      outcome,
      duration_ms: event.duration_ms === null || event.duration_ms === undefined ? null : nonNegativeInt(event.duration_ms),
    });
    return outcome;
  }

  addApproval(event: ApprovalEventMeta): void {
    const kind = safeToken(event.kind);
    const outcome = approvalDecision(kind, event.outcome);
    if (kind === 'approval' && outcome === 'denied') this.pendingDenials += 1;
    if (this.approvals.length >= MAX_APPROVAL_EVENTS) {
      this.droppedApprovals += 1;
      return;
    }
    this.approvals.push({
      kind,
      outcome,
      wait_ms: event.wait_ms === null || event.wait_ms === undefined ? null : Math.max(0, Math.round(event.wait_ms)),
    });
  }

  addRouteSuggestion(item: { route: string; confidence: unknown; source: unknown; at?: string }): void {
    if (!(ROUTES as readonly string[]).includes(item.route)) {
      throw new Error(`route must be one of ${[...ROUTES].sort().join(', ')}, got ${JSON.stringify(item.route)}`);
    }
    const parsed = Number(item.confidence);
    const confidence = Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : null;
    const suggestion = {
      route: item.route,
      confidence,
      source: safeToken(item.source, 48),
      provisional: true,
      at: item.at ?? utcIso(),
    };
    if (this.routeSuggestions.length >= MAX_ROUTE_SUGGESTIONS) {
      this.droppedRouteSuggestions += 1;
      return;
    }
    this.routeSuggestions.push(suggestion);
  }

  private tokenTotals(): Record<string, number | boolean> {
    const totals = { input: 0, output: 0, cache_read: 0, cache_write: 0, reasoning: 0 };
    let missing = 0;
    for (const route of this.routes.values()) {
      missing += route.callsWithoutUsage;
      totals.input += route.input;
      totals.output += route.output;
      totals.cache_read += route.cacheRead;
      totals.cache_write += route.cacheWrite;
      totals.reasoning += route.reasoning;
    }
    return {
      ...totals,
      total: totals.input + totals.output + totals.cache_read + totals.cache_write,
      calls_without_usage: missing,
      complete: this.routes.size > 0 && missing === 0,
    };
  }

  private costBlock(): { amount_usd: string | null; status: string; source: string } {
    if (this.routes.size === 0) {
      return { amount_usd: null, status: 'unknown', source: 'none' };
    }
    let total = 0n;
    for (const route of this.routes.values()) {
      // Unknown stays unknown: one call without usage makes the whole run's cost unknowable.
      if (route.callsWithoutUsage > 0) {
        return { amount_usd: null, status: 'unknown', source: 'missing_usage' };
      }
      // Aura has no price snapshot of its own; only provider-reported totals are canonical here.
      if (route.reportedCalls !== route.requests) {
        return { amount_usd: null, status: 'unknown', source: 'none' };
      }
      total += route.reportedScaled;
    }
    return { amount_usd: scaledToDecimal(total), status: 'reported', source: 'provider_reported' };
  }

  finalize(params: {
    completed?: boolean | null;
    failed?: boolean | null;
    interrupted?: boolean | null;
    exitReason?: string | null;
    durationMs: number;
    endedAt?: string;
    recordedAt?: string;
    taskId?: string;
    turnId?: string;
    valueInputs?: ValueInputs;
    unattributedEvents?: number;
    droppedRecords?: number;
    tenantId?: string;
    workspaceId?: string;
  }): Record<string, unknown> {
    const durationMs = Math.max(0, Math.round(params.durationMs));
    const droppedEvents = this.droppedTools + this.droppedApprovals + this.droppedRouteSuggestions;
    return {
      schema: VENUS_EVIDENCE_SCHEMA,
      record_id: this.recordId,
      session_id: this.sessionId,
      ...(params.tenantId ? { tenant_id: params.tenantId } : {}),
      ...(params.workspaceId ? { workspace_id: params.workspaceId } : {}),
      task_id: safeName(params.taskId),
      turn_id: safeName(params.turnId),
      platform: this.platform,
      model: this.model,
      provenance: {
        source: this.source,
        plugin: VENUS_PLUGIN_NAME,
        plugin_version: VENUS_PLUGIN_VERSION,
        started_at: this.startedAt,
        ended_at: params.endedAt ?? utcIso(),
        recorded_at: params.recordedAt ?? utcIso(),
      },
      outcome: {
        status: runOutcome({
          completed: params.completed,
          failed: params.failed,
          interrupted: params.interrupted,
          apiSucceeded: this.apiSucceeded,
          apiErrors: this.apiErrors,
        }),
        exit_reason: params.exitReason ? safeToken(params.exitReason) : null,
        duration_ms: durationMs,
      },
      api: {
        attempts: this.apiSucceeded + this.apiErrors,
        succeeded: this.apiSucceeded,
        errors: this.apiErrors,
        retries: this.apiRetries,
        latency_ms_total: this.latencyMsTotal,
        latency_ms_max: this.latencyMsMax,
      },
      tokens: this.tokenTotals(),
      cost: this.costBlock(),
      tools: {
        total: Object.values(this.toolCounts).reduce((sum, n) => sum + n, 0),
        ...this.toolCounts,
        calls: this.tools,
        dropped: this.droppedTools,
      },
      approvals: {
        total: this.approvals.length + this.droppedApprovals,
        wait_ms_total: this.approvals.reduce((sum, a) => sum + (a.wait_ms ?? 0), 0),
        events: this.approvals,
        dropped: this.droppedApprovals,
      },
      route_suggestions: {
        items: this.routeSuggestions,
        dropped: this.droppedRouteSuggestions,
      },
      value: valueBlock(params.valueInputs),
      buffer: {
        dropped_events: droppedEvents,
        dropped_records: Math.max(0, Math.round(params.droppedRecords ?? 0)),
        unattributed_events: Math.max(0, Math.round(params.unattributedEvents ?? 0)),
      },
    };
  }
}

const AMENDMENT_FIELDS = ['baseline_minutes', 'human_review_minutes', 'delivery_cost', 'comparison_method'] as const;

export function createValueAmendment(params: {
  runRecordId: string;
  sessionId: string;
  existingAmendments: Record<string, unknown>[];
  runValue?: Record<string, unknown> | null;
  input: ValueAmendmentInput;
}): Record<string, unknown> {
  // Same precedence as the Python `/venus-value` command: the run's own value block first, then each
  // amendment in the order it was recorded, then the fields supplied now.
  const merged: Record<string, unknown> = {};
  if (params.runValue) {
    for (const key of AMENDMENT_FIELDS) {
      if (params.runValue[key] !== null && params.runValue[key] !== undefined) {
        merged[key] = params.runValue[key];
      }
    }
  }
  for (const prev of params.existingAmendments) {
    const fields = prev.fields as Record<string, unknown> | undefined;
    if (fields) Object.assign(merged, fields);
  }

  const newFields: Record<string, unknown> = {};
  if (params.input.baselineMinutes !== undefined) {
    newFields.baseline_minutes = decimalString(params.input.baselineMinutes);
  }
  if (params.input.humanReviewMinutes !== undefined) {
    newFields.human_review_minutes = decimalString(params.input.humanReviewMinutes);
  }
  if (params.input.deliveryCost !== undefined) {
    newFields.delivery_cost = decimalString(params.input.deliveryCost);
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
    value: valueBlock(merged as ValueInputs),
    provenance: {
      source: 'human_input',
      plugin: VENUS_PLUGIN_NAME,
      plugin_version: VENUS_PLUGIN_VERSION,
      recorded_at: utcIso(),
    },
  };
}
