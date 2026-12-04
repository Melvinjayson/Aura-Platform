import { Agent } from '@mastra/core/agent';
import type { AgentStreamEvent, AgentTurnRequest } from '@aura/contracts';
import type {
  AgentRuntimePort,
  AgentTurnOutcome,
  EvaluatedRoute,
  RuntimeCapabilities,
} from '@aura/domain';
import { buildPromptCacheSafeMessages } from './prompt-cache.js';

export type MastraModelExecutor = (params: {
  agent: Agent;
  route: EvaluatedRoute;
  systemPrompt: string;
  messages: Array<{ role: 'user' | 'assistant' | 'system' | 'tool'; content: string }>;
  onDelta: (delta: string) => void;
  signal?: AbortSignal;
}) => Promise<{ text: string; inputTokens: number | null; outputTokens: number | null }>;

export interface MastraRuntimeOptions {
  resolveRoute: (request: AgentTurnRequest) => EvaluatedRoute;
  executor?: MastraModelExecutor;
}

/**
 * Primary TypeScript orchestration adapter backed by Mastra.
 * Keeps proprietary routing, spend, and semantic context rules outside Mastra.
 */
export class MastraRuntimeAdapter implements AgentRuntimePort {
  readonly engineId = 'mastra' as const;
  readonly capabilities: RuntimeCapabilities = {
    streaming: true,
    hitlSuspendResume: true,
    mcpTools: true,
    promptCacheStable: true,
  };

  private readonly pendingApprovals = new Map<
    string,
    { resolve: (approved: boolean) => void }
  >();

  constructor(private readonly options: MastraRuntimeOptions) {}

  async streamTurn(
    request: AgentTurnRequest,
    onEvent: (event: AgentStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<AgentTurnOutcome> {
    const startedAt = Date.now();
    const route = this.options.resolveRoute(request);
    const { systemPrompt, messages } = buildPromptCacheSafeMessages(request);

    // Mastra Agent instance encapsulates instructions + model identity.
    const agent = new Agent({
      name: `aura-${request.scope.workspaceId}`,
      instructions: systemPrompt,
      model: route.model as unknown as ConstructorParameters<typeof Agent>[0]['model'],
    });

    if (!this.options.executor) {
      throw new Error(
        `No MastraModelExecutor configured for live model '${route.model}'. Configure an LLM provider adapter.`,
      );
    }

    const result = await this.options.executor({
      agent,
      route,
      systemPrompt,
      messages,
      onDelta: (delta) => onEvent({ type: 'text_delta', delta }),
      signal,
    });

    const durationMs = Date.now() - startedAt;
    onEvent({
      type: 'completed',
      runId: request.runId,
      engine: this.engineId,
      model: route.model,
      provider: route.provider,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      durationMs,
    });

    return {
      runId: request.runId,
      engine: this.engineId,
      status: 'completed',
      text: result.text,
      model: route.model,
      provider: route.provider,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      durationMs,
    };
  }

  async resumeApproval(params: {
    runId: string;
    requestId: string;
    approved: boolean;
  }): Promise<void> {
    const pending = this.pendingApprovals.get(`${params.runId}:${params.requestId}`);
    if (pending) {
      this.pendingApprovals.delete(`${params.runId}:${params.requestId}`);
      pending.resolve(params.approved);
    }
  }

  async health() {
    return { ok: true, engine: this.engineId, detail: 'Mastra TypeScript runtime ready' };
  }
}
