import type { MastraModelExecutor } from './mastra-runtime.js';

/**
 * Provider-neutral client for any endpoint that speaks the OpenAI Chat Completions API.
 *
 * This is the Aura seam for model independence, not an OpenAI dependency: the same adapter
 * reaches OpenRouter, a self-hosted vLLM/SGLang server running Amazon Ergo, Ollama, or
 * Bedrock's OpenAI-compatible runtime in `bedrock-runtime.<region>.amazonaws.com/openai/v1`.
 * Routing, budgeting and evidence stay in `@aura/domain`; this file only moves tokens.
 */
export class ModelProviderError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(message: string, status: number, retryable?: boolean) {
    super(message);
    this.name = 'ModelProviderError';
    this.status = status;
    this.retryable = retryable ?? (status === 0 || status === 429 || status >= 500);
  }
}

export type ReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface OpenAiCompatibleOptions {
  /** Origin including the API prefix, without a trailing slash. */
  baseUrl: string;
  apiKey?: string;
  /** Upper bound on generated tokens. Reasoning models need room for reasoning plus answer. */
  maxTokens?: number;
  /**
   * Bedrock's Ergö chat-completions examples use `max_completion_tokens`; most
   * OpenAI-compatible servers use `max_tokens`. Defaults to the latter.
   */
  tokenLimitParam?: 'max_tokens' | 'max_completion_tokens';
  reasoningEffort?: ReasoningEffort;
  temperature?: number;
  /** Ask the provider to include a final usage chunk. Disable for servers that reject it. */
  includeUsage?: boolean;
  extraHeaders?: Record<string, string>;
  fetchImpl?: typeof fetch;
}

interface OpenAiStreamChunk {
  choices?: Array<{ delta?: { content?: string | null } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || err.message === 'aborted');
}

/** Yields complete SSE lines from a byte stream, buffering partial lines across chunks. */
export async function* iterateSseLines(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (line.length > 0) yield line;
        newline = buffer.indexOf('\n');
      }
    }
    buffer += decoder.decode();
    if (buffer.trim().length > 0) yield buffer.trim();
  } finally {
    reader.releaseLock();
  }
}

export function createOpenAiCompatibleExecutor(
  options: OpenAiCompatibleOptions,
): MastraModelExecutor {
  const endpoint = `${options.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const doFetch = options.fetchImpl ?? fetch;

  return async ({ route, systemPrompt, messages, onDelta, signal }) => {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      ...options.extraHeaders,
    };
    if (options.apiKey) headers.authorization = `Bearer ${options.apiKey}`;

    const body: Record<string, unknown> = {
      model: route.model,
      messages: [{ role: 'system', content: systemPrompt }, ...messages],
      stream: true,
    };
    if (options.includeUsage !== false) body.stream_options = { include_usage: true };
    if (options.maxTokens !== undefined) {
      body[options.tokenLimitParam ?? 'max_tokens'] = options.maxTokens;
    }
    if (options.temperature !== undefined) body.temperature = options.temperature;
    if (options.reasoningEffort) body.reasoning_effort = options.reasoningEffort;

    let response: Response;
    try {
      response = await doFetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (isAbort(err)) throw err;
      throw new ModelProviderError(
        `Model provider request failed: ${errorMessage(err)}`,
        0,
        true,
      );
    }

    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 2_000);
      throw new ModelProviderError(
        `Model provider returned HTTP ${response.status}: ${detail}`,
        response.status,
      );
    }
    if (!response.body) {
      throw new ModelProviderError('Model provider returned an empty body', 0, true);
    }

    let text = '';
    let inputTokens: number | null = null;
    let outputTokens: number | null = null;

    for await (const line of iterateSseLines(response.body)) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload.length === 0) continue;
      if (payload === '[DONE]') break;

      let chunk: OpenAiStreamChunk;
      try {
        chunk = JSON.parse(payload) as OpenAiStreamChunk;
      } catch {
        // Keep-alive frames and provider comments are not JSON; they carry no content.
        continue;
      }

      const delta = chunk.choices?.[0]?.delta?.content;
      if (delta) {
        text += delta;
        onDelta(delta);
      }
      if (chunk.usage) {
        if (typeof chunk.usage.prompt_tokens === 'number') {
          inputTokens = chunk.usage.prompt_tokens;
        }
        if (typeof chunk.usage.completion_tokens === 'number') {
          outputTokens = chunk.usage.completion_tokens;
        }
      }
    }

    if (text.length === 0) {
      throw new ModelProviderError('Model provider stream produced no text', 0, true);
    }

    return { text, inputTokens, outputTokens };
  };
}
