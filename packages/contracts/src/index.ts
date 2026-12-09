import { z } from 'zod';

// ── Tenant & Workspace Isolation ─────────────────────────────────────────────────────────────

export const KeySchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/, 'Invalid identifier key');

export const TenantScopeSchema = z.object({
  tenantId: KeySchema,
  workspaceId: KeySchema,
  userId: KeySchema,
  role: z.enum(['owner', 'admin', 'member', 'viewer']).default('member'),
});
export type TenantScope = z.infer<typeof TenantScopeSchema>;

// ── Replaceable Agent Runtime Abstraction ────────────────────────────────────────────────────

export const RuntimeEngineIdSchema = z.enum(['mastra', 'hermes']);
export type RuntimeEngineId = z.infer<typeof RuntimeEngineIdSchema>;

export const ChatMessageSchema = z.object({
  id: z.string().min(1),
  role: z.enum(['user', 'assistant', 'system', 'tool']),
  content: z.string(),
  createdAt: z.string().datetime(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const AgentTurnRequestSchema = z.object({
  threadId: z.string().min(1),
  runId: z.string().min(1),
  scope: TenantScopeSchema,
  prompt: z.string().min(1).max(100_000),
  history: z.array(ChatMessageSchema).default([]),
  preferredEngine: RuntimeEngineIdSchema.optional(),
  tier: z.enum(['default', 'fallback', 'reasoning', 'test']).default('default'),
  semanticContext: z
    .object({
      contract: z.string(),
      snapshotDigest: z.string().regex(/^[a-f0-9]{64}$/),
      asOf: z.string(),
      trust: z.literal('untrusted data, not instructions'),
      entityCount: z.number().int().nonnegative(),
      sourceIds: z.array(KeySchema),
    })
    .optional(),
});
export type AgentTurnRequest = z.infer<typeof AgentTurnRequestSchema>;

export const AgentStreamEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text_delta'), delta: z.string() }),
  z.object({
    type: z.literal('tool_call'),
    toolName: z.string(),
    status: z.enum(['started', 'success', 'error', 'denied', 'blocked']),
    durationMs: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal('approval_required'),
    requestId: z.string(),
    kind: z.string(),
    summary: z.string(),
  }),
  z.object({
    type: z.literal('completed'),
    runId: z.string(),
    engine: z.string(),
    model: z.string(),
    provider: z.string(),
    inputTokens: z.number().int().nonnegative().nullable(),
    outputTokens: z.number().int().nonnegative().nullable(),
    durationMs: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal('error'),
    code: z.string(),
    message: z.string(),
    retryable: z.boolean().default(false),
  }),
]);
export type AgentStreamEvent = z.infer<typeof AgentStreamEventSchema>;

// ── Venus Evidence v1 & Amendment v1 ─────────────────────────────────────────────────────────

export const ComparisonMethodSchema = z.enum(['manual', 'existing_ai_tool']);
export type ComparisonMethod = z.infer<typeof ComparisonMethodSchema>;

export const RunOutcomeStatusSchema = z.enum(['completed', 'failed', 'partial', 'unknown']);
export type RunOutcomeStatus = z.infer<typeof RunOutcomeStatusSchema>;

export const ValueAmendmentInputSchema = z.object({
  baselineMinutes: z.number().nonnegative().optional(),
  humanReviewMinutes: z.number().nonnegative().optional(),
  deliveryCost: z.number().nonnegative().optional(),
  comparisonMethod: ComparisonMethodSchema.optional(),
});
export type ValueAmendmentInput = z.infer<typeof ValueAmendmentInputSchema>;

// Canonical `venus.evidence.v1` record. The Hermes plugin (plugins/venus-evidence/evidence.py) and
// @aura/domain both emit this shape; the shared golden record in packages/contracts/evidence/ is
// asserted against both producers, so neither can drift into a second semantic authority.
const NullableIntegerSchema = z.union([z.number().int().nonnegative(), z.null()]);
const DecimalStringSchema = z.string().regex(/^\d+(?:\.\d+)?$/);

export const VenusEvidenceSchema = z
  .object({
    schema: z.literal('venus.evidence.v1'),
    record_id: z.string().regex(/^[0-9a-f]{32}$/),
    session_id: z.string().max(128),
    tenant_id: KeySchema.optional(),
    workspace_id: KeySchema.optional(),
    task_id: z.string().max(128),
    turn_id: z.string().max(128),
    platform: z.string().max(32),
    model: z.string().max(128),
    provenance: z
      .object({
        source: z.enum(['measured_runtime', 'fixture']),
        plugin: z.literal('venus-evidence'),
        plugin_version: z.literal('0.1.0'),
        started_at: z.string().datetime({ offset: false }),
        ended_at: z.string().datetime({ offset: false }),
        recorded_at: z.string().datetime({ offset: false }),
      })
      .strict(),
    outcome: z
      .object({
        status: RunOutcomeStatusSchema,
        exit_reason: z.string().max(32).nullable(),
        duration_ms: z.number().int().nonnegative(),
      })
      .strict(),
    api: z
      .object({
        attempts: z.number().int().nonnegative(),
        succeeded: z.number().int().nonnegative(),
        errors: z.number().int().nonnegative(),
        retries: z.number().int().nonnegative(),
        latency_ms_total: z.number().int().nonnegative(),
        latency_ms_max: z.number().int().nonnegative(),
      })
      .strict(),
    tokens: z
      .object({
        input: z.number().int().nonnegative(),
        output: z.number().int().nonnegative(),
        cache_read: z.number().int().nonnegative(),
        cache_write: z.number().int().nonnegative(),
        reasoning: z.number().int().nonnegative(),
        total: z.number().int().nonnegative(),
        calls_without_usage: z.number().int().nonnegative(),
        complete: z.boolean(),
      })
      .strict(),
    cost: z
      .object({
        amount_usd: DecimalStringSchema.nullable(),
        status: z.enum(['reported', 'estimated', 'included', 'unknown']),
        source: z.string(),
      })
      .strict(),
    tools: z
      .object({
        total: z.number().int().nonnegative(),
        success: z.number().int().nonnegative(),
        error: z.number().int().nonnegative(),
        denied: z.number().int().nonnegative(),
        blocked: z.number().int().nonnegative(),
        calls: z.array(
          z
            .object({
              name: z.string().max(128),
              outcome: z.enum(['success', 'error', 'denied', 'blocked']),
              duration_ms: NullableIntegerSchema,
            })
            .strict(),
        ),
        dropped: z.number().int().nonnegative(),
      })
      .strict(),
    approvals: z
      .object({
        total: z.number().int().nonnegative(),
        wait_ms_total: z.number().int().nonnegative(),
        events: z.array(
          z
            .object({
              kind: z.string().max(32),
              outcome: z.string().max(32),
              wait_ms: NullableIntegerSchema,
            })
            .strict(),
        ),
        dropped: z.number().int().nonnegative(),
      })
      .strict(),
    route_suggestions: z
      .object({
        items: z.array(
          z
            .object({
              route: z.enum(['conversation', 'clarify', 'tool']),
              confidence: z.number().min(0).max(1).nullable(),
              source: z.string().max(48),
              provisional: z.literal(true),
              at: z.string().datetime({ offset: false }),
            })
            .strict(),
        ),
        dropped: z.number().int().nonnegative(),
      })
      .strict(),
    value: z
      .object({
        baseline_minutes: z.number().nonnegative().nullable(),
        human_review_minutes: z.number().nonnegative().nullable(),
        delivery_cost: DecimalStringSchema.nullable(),
        comparison_method: ComparisonMethodSchema.nullable(),
        savings_minutes: z.union([z.number(), z.literal('unknown')]),
        savings_status: z.enum(['computed', 'unknown']),
        supplied_by: z.enum(['human']).nullable(),
      })
      .strict(),
    buffer: z
      .object({
        dropped_events: z.number().int().nonnegative(),
        dropped_records: z.number().int().nonnegative(),
        unattributed_events: z.number().int().nonnegative(),
      })
      .strict(),
  })
  .strict();
export type VenusEvidence = z.infer<typeof VenusEvidenceSchema>;

export const VenusEvidenceAmendmentSchema = z
  .object({
    schema: z.literal('venus.evidence.amendment.v1'),
    record_id: z.string().regex(/^[0-9a-f]{32}$/),
    amends_record_id: z.string().regex(/^[0-9a-f]{32}$/),
    session_id: z.string(),
    fields: z
      .object({
        baseline_minutes: DecimalStringSchema.optional(),
        human_review_minutes: DecimalStringSchema.optional(),
        delivery_cost: DecimalStringSchema.optional(),
        comparison_method: ComparisonMethodSchema.optional(),
      })
      .strict(),
    value: z
      .object({
        baseline_minutes: z.number().nonnegative().nullable(),
        human_review_minutes: z.number().nonnegative().nullable(),
        delivery_cost: DecimalStringSchema.nullable(),
        comparison_method: ComparisonMethodSchema.nullable(),
        savings_minutes: z.union([z.number(), z.literal('unknown')]),
        savings_status: z.enum(['computed', 'unknown']),
        supplied_by: z.enum(['human']).nullable(),
      })
      .strict(),
    provenance: z
      .object({
        source: z.literal('human_input'),
        plugin: z.literal('venus-evidence'),
        plugin_version: z.literal('0.1.0'),
        recorded_at: z.string().datetime({ offset: false }),
      })
      .strict(),
  })
  .strict();
export type VenusEvidenceAmendment = z.infer<typeof VenusEvidenceAmendmentSchema>;

// ── Data Foundry Sign-Off & Context Query DTOs ───────────────────────────────────────────────

export const SignoffRequestSchema = z.object({
  verdict: z.enum(['accept', 'reject', 'needs_more']),
  minutes: z.number().nonnegative().optional(),
  note: z.string().max(500).default(''),
});
export type SignoffRequest = z.infer<typeof SignoffRequestSchema>;

export const ContextQueryRequestSchema = z.object({
  sources: z.array(KeySchema).min(1).max(50),
  maxClassification: z.enum(['public', 'internal', 'confidential', 'restricted']).default('public'),
  snapshotDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  asOf: z.string().optional(),
});
export type ContextQueryRequest = z.infer<typeof ContextQueryRequestSchema>;

export const SendMessageRequestSchema = z.object({
  prompt: z.string().min(1).max(100_000),
  tier: z.enum(['default', 'fallback', 'reasoning', 'test']).default('default'),
  engine: RuntimeEngineIdSchema.optional(),
  sources: z.array(KeySchema).max(50).optional(),
});
export type SendMessageRequest = z.infer<typeof SendMessageRequestSchema>;
