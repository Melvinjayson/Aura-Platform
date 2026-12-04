import type { AgentStreamEvent, AgentTurnRequest, RuntimeEngineId } from '@aura/contracts';

export interface RuntimeCapabilities {
  streaming: boolean;
  hitlSuspendResume: boolean;
  mcpTools: boolean;
  promptCacheStable: boolean;
}

export interface AgentTurnOutcome {
  runId: string;
  engine: RuntimeEngineId;
  status: 'completed' | 'failed' | 'partial' | 'unknown';
  text: string;
  model: string;
  provider: string;
  inputTokens: number | null;
  outputTokens: number | null;
  durationMs: number;
}

/**
 * Framework-agnostic orchestration port so Mastra, Hermes, and future engines
 * remain replaceable without touching proprietary domain or API logic.
 */
export interface AgentRuntimePort {
  readonly engineId: RuntimeEngineId;
  readonly capabilities: RuntimeCapabilities;

  streamTurn(
    request: AgentTurnRequest,
    onEvent: (event: AgentStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<AgentTurnOutcome>;

  resumeApproval(params: {
    runId: string;
    requestId: string;
    approved: boolean;
    reason?: string;
  }): Promise<void>;

  health(): Promise<{ ok: boolean; engine: RuntimeEngineId; detail?: string }>;
}

export class AgentRuntimeRegistry {
  private readonly adapters = new Map<RuntimeEngineId, AgentRuntimePort>();

  constructor(
    private readonly defaultEngine: RuntimeEngineId = 'mastra',
    initialAdapters: AgentRuntimePort[] = [],
  ) {
    for (const adapter of initialAdapters) {
      this.register(adapter);
    }
  }

  register(adapter: AgentRuntimePort): void {
    this.adapters.set(adapter.engineId, adapter);
  }

  resolve(preferred?: RuntimeEngineId): AgentRuntimePort {
    const target = preferred ?? this.defaultEngine;
    const adapter = this.adapters.get(target);
    if (!adapter) {
      throw new Error(`Orchestration engine '${target}' is not registered`);
    }
    return adapter;
  }

  listEngines(): RuntimeEngineId[] {
    return Array.from(this.adapters.keys());
  }
}
