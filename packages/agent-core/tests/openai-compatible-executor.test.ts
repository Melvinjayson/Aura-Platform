import { describe, expect, it } from 'vitest';
import type { EvaluatedRoute } from '@aura/domain';
import {
  createOpenAiCompatibleExecutor,
  iterateSseLines,
  ModelProviderError,
} from '../src/index.js';

const route: EvaluatedRoute = {
  tier: 'test',
  model: 'global.amazon.ergo-1.0',
  paid: false,
  provider: 'bedrock',
  label: 'Test · global.amazon.ergo-1.0',
  pricing: { inputCostPerMillionUsd: 1, outputCostPerMillionUsd: 3 },
};

function sseResponse(frames: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function chunk(delta: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { content: delta } }] })}\n\n`;
}

describe('@aura/agent-core OpenAI-compatible executor', () => {
  it('streams deltas and reports usage without binding Aura to a vendor SDK', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return sseResponse([
        chunk('Cash at bank '),
        chunk('is €42,000.'),
        `data: ${JSON.stringify({
          choices: [{ delta: {} }],
          usage: { prompt_tokens: 1_200, completion_tokens: 42 },
        })}\n\n`,
        'data: [DONE]\n\n',
      ]);
    }) as unknown as typeof fetch;

    const executor = createOpenAiCompatibleExecutor({
      baseUrl: 'https://bedrock-runtime.us-west-2.amazonaws.com/openai/v1/',
      apiKey: 'bedrock-key',
      maxTokens: 8192,
      tokenLimitParam: 'max_completion_tokens',
      reasoningEffort: 'high',
      fetchImpl: fakeFetch,
    });

    const deltas: string[] = [];
    const result = await executor({
      agent: {} as never,
      route,
      systemPrompt: 'stable system prompt',
      messages: [{ role: 'user', content: 'Summarise the cash position.' }],
      onDelta: (delta) => deltas.push(delta),
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(
      'https://bedrock-runtime.us-west-2.amazonaws.com/openai/v1/chat/completions',
    );
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer bedrock-key');
    const body = JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown>;
    expect(body.model).toBe('global.amazon.ergo-1.0');
    expect(body.stream).toBe(true);
    expect(body.stream_options).toEqual({ include_usage: true });
    expect(body.max_completion_tokens).toBe(8192);
    expect(body.reasoning_effort).toBe('high');
    expect((body.messages as Array<{ role: string }>)[0]!.role).toBe('system');

    expect(deltas.join('')).toBe('Cash at bank is €42,000.');
    expect(result).toEqual({
      text: 'Cash at bank is €42,000.',
      inputTokens: 1_200,
      outputTokens: 42,
    });
  });

  it('surfaces retryable provider failures as typed errors', async () => {
    const fakeFetch = (async () =>
      new Response('throttled', { status: 503 })) as unknown as typeof fetch;

    const executor = createOpenAiCompatibleExecutor({
      baseUrl: 'https://example.test/openai/v1',
      fetchImpl: fakeFetch,
    });

    await expect(
      executor({
        agent: {} as never,
        route,
        systemPrompt: 's',
        messages: [],
        onDelta: () => undefined,
      }),
    ).rejects.toMatchObject({ name: 'ModelProviderError', status: 503, retryable: true });
  });

  it('fails closed when a provider returns an empty stream', async () => {
    const fakeFetch = (async () =>
      sseResponse(['data: [DONE]\n\n'])) as unknown as typeof fetch;

    const executor = createOpenAiCompatibleExecutor({
      baseUrl: 'https://example.test/openai/v1',
      fetchImpl: fakeFetch,
    });

    await expect(
      executor({
        agent: {} as never,
        route,
        systemPrompt: 's',
        messages: [],
        onDelta: () => undefined,
      }),
    ).rejects.toBeInstanceOf(ModelProviderError);
  });

  it('reassembles SSE lines split across byte chunks', async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"a":'));
        controller.enqueue(encoder.encode('1}\r\ndata: {"b":2}\r\n'));
        controller.close();
      },
    });

    const lines: string[] = [];
    for await (const line of iterateSseLines(body)) lines.push(line);
    expect(lines).toEqual(['data: {"a":1}', 'data: {"b":2}']);
  });
});
