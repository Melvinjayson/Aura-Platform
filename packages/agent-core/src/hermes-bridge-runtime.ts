import type { AgentStreamEvent, AgentTurnRequest } from '@aura/contracts';
import type { AgentRuntimePort, AgentTurnOutcome, RuntimeCapabilities } from '@aura/domain';

export interface HermesBridgeOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
}

/**
 * Legacy/Fallback orchestration adapter that delegates turns to the canonical
 * Hermes Python gateway, enabling incremental migration and instant rollback.
 */
export class HermesBridgeRuntimeAdapter implements AgentRuntimePort {
  readonly engineId = 'hermes' as const;
  readonly capabilities: RuntimeCapabilities = {
    streaming: true,
    // The Python gateway does not expose a suspend/resume endpoint yet; see the bridge routes in
    // docs/architecture/MODULAR_MONOLITH_MIGRATION.md before advertising this.
    hitlSuspendResume: false,
    mcpTools: true,
    promptCacheStable: true,
  };

  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: HermesBridgeOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async streamTurn(
    request: AgentTurnRequest,
    onEvent: (event: AgentStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<AgentTurnOutcome> {
    const startedAt = Date.now();
    const response = await this.fetchImpl(`${this.options.baseUrl.replace(/\/+$/, '')}/v1/aura/turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal,
    });

    if (!response.ok) {
      throw new Error(`Hermes bridge failed with status ${response.status}`);
    }

    const data = (await response.json()) as {
      text: string;
      model: string;
      provider: string;
      inputTokens: number | null;
      outputTokens: number | null;
    };

    onEvent({ type: 'text_delta', delta: data.text });
    const durationMs = Date.now() - startedAt;
    onEvent({
      type: 'completed',
      runId: request.runId,
      engine: this.engineId,
      model: data.model,
      provider: data.provider,
      inputTokens: data.inputTokens,
      outputTokens: data.outputTokens,
      durationMs,
    });

    return {
      runId: request.runId,
      engine: this.engineId,
      status: 'completed',
      text: data.text,
      model: data.model,
      provider: data.provider,
      inputTokens: data.inputTokens,
      outputTokens: data.outputTokens,
      durationMs,
    };
  }

  async resumeApproval(params: {
    runId: string;
    requestId: string;
    approved: boolean;
    reason?: string;
  }): Promise<void> {
    const response = await this.fetchImpl(
      `${this.options.baseUrl.replace(/\/+$/, '')}/v1/aura/approval`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      },
    );
    if (!response.ok) {
      throw new Error(`Hermes bridge approval resume failed with status ${response.status}`);
    }
  }

  async health() {
    try {
      const res = await this.fetchImpl(`${this.options.baseUrl.replace(/\/+$/, '')}/health`, {
        signal: AbortSignal.timeout(2000),
      });
      return { ok: res.ok, engine: this.engineId, detail: `HTTP ${res.status}` };
    } catch (err) {
      return {
        ok: false,
        engine: this.engineId,
        detail: err instanceof Error ? err.message : 'unreachable',
      };
    }
  }
}
