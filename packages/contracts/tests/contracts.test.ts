import { describe, expect, it } from 'vitest';
import {
  AgentTurnRequestSchema,
  ContextQueryRequestSchema,
  TenantScopeSchema,
  ValueAmendmentInputSchema,
} from '../src/index.js';

describe('@aura/contracts', () => {
  it('validates tenant scope and rejects invalid keys', () => {
    const ok = TenantScopeSchema.parse({
      tenantId: 'demo-tenant',
      workspaceId: 'demo-workspace',
      userId: 'user-1',
    });
    expect(ok.role).toBe('member');
    expect(() =>
      TenantScopeSchema.parse({ tenantId: '../bad', workspaceId: 'ws', userId: 'u1' }),
    ).toThrow();
  });

  it('validates context query replay parameters', () => {
    const parsed = ContextQueryRequestSchema.parse({
      sources: ['src-1'],
      maxClassification: 'internal',
      snapshotDigest: 'a'.repeat(64),
      asOf: '2026-01-01T00:00:00Z',
    });
    expect(parsed.sources).toEqual(['src-1']);
  });

  it('validates turn requests and value amendments', () => {
    const req = AgentTurnRequestSchema.parse({
      threadId: 'thr-1',
      runId: 'run-1',
      scope: { tenantId: 't1', workspaceId: 'w1', userId: 'u1' },
      prompt: 'Summarize evidence',
    });
    expect(req.tier).toBe('default');

    const amend = ValueAmendmentInputSchema.parse({
      baselineMinutes: 45,
      humanReviewMinutes: 5,
      comparisonMethod: 'manual',
    });
    expect(amend.baselineMinutes).toBe(45);
  });
});
