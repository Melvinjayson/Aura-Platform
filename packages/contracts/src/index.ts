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
