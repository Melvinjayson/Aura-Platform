import { describe, expect, it } from 'vitest';
import {
  AgentRuntimeRegistry,
  assess,
  assertTenantScope,
  assertWithinCaps,
  calculateTokenCostUsd,
  createValueAmendment,
  estimateRouteCostUsd,
  evaluateRoute,
  findModelPrice,
  RouteRefused,
  RunAccumulator,
  signoffStatement,
  wrapRunEventEnvelope,
} from '../src/index.js';

describe('@aura/domain', () => {
  it('enforces fail-closed model routing until budget authorizer approves', () => {
    const config = {
      tiers: { default: 'anthropic/claude-sonnet-4' },
      testRouteModel: 'openrouter/free-model',
      testRouteEnabled: false,
    };

    expect(() => evaluateRoute({ config, tier: 'default' })).toThrow(RouteRefused);
    expect(() => evaluateRoute({ config, tier: 'test' })).toThrow('switched off');

    const paid = evaluateRoute({
      config,
      tier: 'default',
      budgetAuthorizer: () => true,
    });
    expect(paid.model).toBe('anthropic/claude-sonnet-4');
  });

  it('routes to a declared provider (Amazon Ergo on Bedrock) and prices it without weakening fail-closed policy', () => {
    const ergo = findModelPrice('global.amazon.ergo-1.0');
    expect(ergo).toBeDefined();

    const config = {
      defaultProvider: 'openrouter' as const,
      tiers: {
        reasoning: {
          model: ergo!.modelId,
          provider: ergo!.provider,
          pricing: ergo!,
        },
      },
    };

    expect(() => evaluateRoute({ config, tier: 'reasoning' })).toThrow(RouteRefused);

    const route = evaluateRoute({
      config,
      tier: 'reasoning',
      budgetAuthorizer: () => true,
    });
    expect(route.provider).toBe('bedrock');
    expect(route.model).toBe('global.amazon.ergo-1.0');
    expect(route.paid).toBe(true);
    // 20k input @ $1/M + 3k output @ $3/M
    expect(estimateRouteCostUsd(route, 20_000, 3_000)).toBeCloseTo(0.029, 10);
    // An unpriced route is unknown, not free.
    expect(estimateRouteCostUsd({}, 20_000, 3_000)).toBeNull();
  });

  it('enforces spend caps and calculates token cost', () => {
    const cost = calculateTokenCostUsd(
      { inputCostPerMillionUsd: 3, outputCostPerMillionUsd: 15 },
      1_000,
      500,
    );
    expect(cost).toBeCloseTo(0.0105, 6);
    expect(() =>
      assertWithinCaps({
        chatSpentUsd: 0.9,
        daySpentUsd: 0.9,
        estimatedUsd: 0.2,
        perChatCapUsd: 1.0,
        perDayCapUsd: 5.0,
      }),
    ).toThrow('exceed');
  });

  it('grades live venus-evidence runs and detects post-signoff tampering', () => {
    const acc = new RunAccumulator('sess-1');
    acc.addApiSuccess({
      model: 'm1',
      provider: 'openrouter',
      usage: { input_tokens: 100, output_tokens: 50 },
    });
    const raw = acc.finalize({
      completed: true,
      durationMs: 1200,
      tenantId: 't1',
      workspaceId: 'w1',
    });
    const envRecord = wrapRunEventEnvelope(raw, { VENUS_EVIDENCE_ENV: 'live' });

    const preSignoff = assess(envRecord);
    expect(preSignoff.grade).toBe('runtime_evidence');
    expect(preSignoff.timeSavedMinutes.scored).toBe(false);

    const amendment = createValueAmendment({
      runRecordId: String(raw.record_id),
      sessionId: 'sess-1',
      existingAmendments: [],
      input: { baselineMinutes: 30, humanReviewMinutes: 5, comparisonMethod: 'manual' },
    });
    const signoff = signoffStatement(envRecord, [amendment], {
      verdict: 'accept',
      reviewer: 'melvin',
    });

    const ready = assess(envRecord, [amendment], [signoff]);
    expect(ready.grade).toBe('value_claim_ready');
    expect(ready.timeSavedMinutes).toEqual({ value: 25, scored: true, reason: null });

    // Tamper with record after signoff -> hash mismatch
    const tampered = { ...envRecord, outcome: { status: 'failed', duration_ms: 1200 } };
    const failed = assess(tampered, [amendment], [signoff]);
    expect(failed.captureGaps).toContain('signoff_hash_mismatch');
    expect(failed.grade).not.toBe('value_claim_ready');
  });

  it('enforces tenant isolation and runtime registry resolution', () => {
    expect(() =>
      assertTenantScope(
        { tenantId: 't1', workspaceId: 'w1', userId: 'u1', role: 'member' },
        { tenantId: 't2', workspaceId: 'w1' },
      ),
    ).toThrow('Cross-tenant');

    const registry = new AgentRuntimeRegistry('mastra');
    expect(() => registry.resolve('hermes')).toThrow("Orchestration engine 'hermes'");
  });
});
