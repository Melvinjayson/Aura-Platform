import { calculateTokenCostUsd, type TokenPricingRate } from '@aura/domain';

/**
 * Provider-neutral benchmark harness.
 *
 * Aura only adopts a model (including Amazon Ergo) after it beats or matches incumbents on
 * *identical* tasks, evidence and acceptance criteria. This file is that contract:
 * every provider receives the same prompt, the same deterministic acceptance checks and the
 * same cost accounting, and the headline number is **cost per completed task**, not the
 * sticker price per million tokens.
 */

export interface BenchmarkAcceptance {
  /** Exact substrings the answer must contain (case-sensitive). */
  mustInclude?: string[];
  /** Exact substrings the answer must not contain. */
  mustNotInclude?: string[];
  /** JavaScript regular-expression sources the answer must match. */
  mustMatch?: string[];
  /** Reject runaway answers. */
  maxOutputChars?: number;
}

export interface BenchmarkTask {
  id: string;
  prompt: string;
  acceptance: BenchmarkAcceptance;
  /** Relative importance. Defaults to 1. */
  weight?: number;
}

export interface BenchmarkProviderOutput {
  text: string;
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface BenchmarkProvider {
  /** Stable identifier used in reports, e.g. `ergo-bedrock-us`. */
  id: string;
  model: string;
  provider: string;
  pricing: TokenPricingRate;
  run(task: BenchmarkTask, signal?: AbortSignal): Promise<BenchmarkProviderOutput>;
}

export interface BenchmarkTaskResult {
  providerId: string;
  taskId: string;
  passed: boolean;
  failures: string[];
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  error?: string;
}

export interface BenchmarkProviderSummary {
  providerId: string;
  model: string;
  provider: string;
  tasks: number;
  passed: number;
  failed: number;
  errors: number;
  passRate: number;
  totalCostUsd: number | null;
  costPerCompletedTaskUsd: number | null;
  meanLatencyMs: number;
  p95LatencyMs: number;
}

export interface BenchmarkReport {
  generatedAt: string;
  taskCount: number;
  results: BenchmarkTaskResult[];
  providers: BenchmarkProviderSummary[];
}

export interface RunBenchmarkOptions {
  tasks: readonly BenchmarkTask[];
  providers: readonly BenchmarkProvider[];
  signal?: AbortSignal;
  now?: () => string;
}

export function evaluateAcceptance(
  text: string,
  acceptance: BenchmarkAcceptance,
): { passed: boolean; failures: string[] } {
  const failures: string[] = [];
  for (const expected of acceptance.mustInclude ?? []) {
    if (!text.includes(expected)) failures.push(`missing:${expected}`);
  }
  for (const forbidden of acceptance.mustNotInclude ?? []) {
    if (text.includes(forbidden)) failures.push(`forbidden:${forbidden}`);
  }
  for (const source of acceptance.mustMatch ?? []) {
    let matched = false;
    try {
      matched = new RegExp(source).test(text);
    } catch {
      failures.push(`invalid_regex:${source}`);
      continue;
    }
    if (!matched) failures.push(`no_match:${source}`);
  }
  if (acceptance.maxOutputChars !== undefined && text.length > acceptance.maxOutputChars) {
    failures.push(`too_long:${text.length}>${acceptance.maxOutputChars}`);
  }
  return { passed: failures.length === 0, failures };
}

function percentile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1));
  return sorted[index]!;
}

function assertUnique(values: readonly string[], label: string): void {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) throw new Error(`Duplicate ${label}: ${value}`);
    seen.add(value);
  }
}

export async function runBenchmark(options: RunBenchmarkOptions): Promise<BenchmarkReport> {
  const { tasks, providers, signal } = options;
  if (tasks.length === 0) throw new Error('Benchmark needs at least one task');
  if (providers.length === 0) throw new Error('Benchmark needs at least one provider');
  assertUnique(
    tasks.map((task) => task.id),
    'task id',
  );
  assertUnique(
    providers.map((provider) => provider.id),
    'provider id',
  );

  const results: BenchmarkTaskResult[] = [];

  // Sequential on purpose: concurrent providers would contend for the same endpoint and make
  // latency and cost-per-task comparisons dishonest.
  for (const provider of providers) {
    for (const task of tasks) {
      if (signal?.aborted) throw new Error('Benchmark aborted');
      const startedAt = Date.now();
      try {
        const output = await provider.run(task, signal);
        const latencyMs = Date.now() - startedAt;
        const { passed, failures } = evaluateAcceptance(output.text, task.acceptance);
        const costUsd =
          output.inputTokens === null || output.outputTokens === null
            ? null
            : calculateTokenCostUsd(provider.pricing, output.inputTokens, output.outputTokens);
        results.push({
          providerId: provider.id,
          taskId: task.id,
          passed,
          failures,
          latencyMs,
          inputTokens: output.inputTokens,
          outputTokens: output.outputTokens,
          costUsd,
        });
      } catch (err) {
        results.push({
          providerId: provider.id,
          taskId: task.id,
          passed: false,
          failures: ['provider_error'],
          latencyMs: Date.now() - startedAt,
          inputTokens: null,
          outputTokens: null,
          costUsd: null,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  const summaries: BenchmarkProviderSummary[] = providers.map((provider) => {
    const rows = results.filter((row) => row.providerId === provider.id);
    const weights = new Map(tasks.map((task) => [task.id, task.weight ?? 1]));
    let weightTotal = 0;
    let weightPassed = 0;
    let passed = 0;
    let errors = 0;
    let costTotal = 0;
    let costKnown = true;
    const latencies: number[] = [];

    for (const row of rows) {
      const weight = weights.get(row.taskId) ?? 1;
      weightTotal += weight;
      if (row.passed) {
        passed += 1;
        weightPassed += weight;
      }
      if (row.error) errors += 1;
      if (row.costUsd === null) costKnown = false;
      else costTotal += row.costUsd;
      if (!row.error) latencies.push(row.latencyMs);
    }

    latencies.sort((a, b) => a - b);
    const totalCostUsd = costKnown ? costTotal : null;
    const meanLatencyMs =
      latencies.length === 0
        ? 0
        : latencies.reduce((sum, value) => sum + value, 0) / latencies.length;

    return {
      providerId: provider.id,
      model: provider.model,
      provider: provider.provider,
      tasks: rows.length,
      passed,
      failed: rows.length - passed,
      errors,
      passRate: weightTotal === 0 ? 0 : weightPassed / weightTotal,
      totalCostUsd,
      costPerCompletedTaskUsd:
        totalCostUsd === null || passed === 0 ? null : totalCostUsd / passed,
      meanLatencyMs,
      p95LatencyMs: percentile(latencies, 0.95),
    };
  });

  return {
    generatedAt: (options.now ?? (() => new Date().toISOString()))(),
    taskCount: tasks.length,
    results,
    providers: summaries,
  };
}
