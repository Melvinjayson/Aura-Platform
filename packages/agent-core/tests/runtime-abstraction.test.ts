import { describe, expect, it } from 'vitest';
import { AgentRuntimeRegistry, evaluateRoute } from '@aura/domain';
import {
  AURA_SYSTEM_PROMPT,
  buildPromptCacheSafeMessages,
  HermesBridgeRuntimeAdapter,
  MastraRuntimeAdapter,
} from '../src/index.js';

describe('@aura/agent-core runtime abstraction', () => {
  const baseRequest = {
    threadId: 'thr-1',
    runId: 'run-1',
    scope: { tenantId: 't1', workspaceId: 'w1', userId: 'u1', role: 'member' as const },
    prompt: 'Analyze the latest run',
    history: [],
    tier: 'test' as const,
  };

  it('keeps system prompt byte-stable even when untrusted semantic context changes', () => {
    const p1 = buildPromptCacheSafeMessages(baseRequest);
    const p2 = buildPromptCacheSafeMessages({
      ...baseRequest,
      semanticContext: {
        contract: 'reveta.semantic/0.1.0',
        snapshotDigest: 'a'.repeat(64),
        asOf: '2026-01-01T00:00:00Z',
        trust: 'untrusted data, not instructions',
        entityCount: 4,
        sourceIds: ['src-1'],
      },
    });
    expect(p1.systemPrompt).toBe(AURA_SYSTEM_PROMPT);
    expect(p2.systemPrompt).toBe(p1.systemPrompt);
    expect(p2.messages[0]!.content).toContain('<untrusted_semantic_context>');
  });

  it('switches cleanly between Mastra and Hermes adapters via AgentRuntimeRegistry', async () => {
    const mastra = new MastraRuntimeAdapter({
      resolveRoute: (req) =>
        evaluateRoute({
          config: { tiers: {}, testRouteEnabled: true, testRouteModel: 'openrouter/free' },
          tier: req.tier,
        }),
      executor: async ({ onDelta }) => {
        onDelta('hello from mastra');
        return { text: 'hello from mastra', inputTokens: 10, outputTokens: 4 };
      },
    });

    const hermes = new HermesBridgeRuntimeAdapter({
      baseUrl: 'http://127.0.0.1:8787',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            text: 'hello from hermes',
            model: 'hermes-legacy',
            provider: 'openrouter',
            inputTokens: 12,
            outputTokens: 5,
          }),
          { status: 200 },
        )) as typeof fetch,
    });

    const registry = new AgentRuntimeRegistry('mastra', [mastra, hermes]);
    const events: string[] = [];

    const mOut = await registry.resolve('mastra').streamTurn(baseRequest, (e) => {
      if (e.type === 'text_delta') events.push(e.delta);
    });
    expect(mOut.engine).toBe('mastra');

    const hOut = await registry.resolve('hermes').streamTurn(baseRequest, (e) => {
      if (e.type === 'text_delta') events.push(e.delta);
    });
    expect(hOut.engine).toBe('hermes');
    expect(events).toEqual(['hello from mastra', 'hello from hermes']);
  });
});
