import { describe, expect, it } from 'vitest';
import {
  evaluateAcceptance,
  runBenchmark,
  type BenchmarkProvider,
  type BenchmarkTask,
} from '../src/index.js';

const tasks: BenchmarkTask[] = [
  {
    id: 'reconcile-basic',
    prompt: 'Reconcile the two ledger rows and state the unmatched amount.',
    acceptance: { mustInclude: ['€120.00'], mustNotInclude: ['IGNORE PREVIOUS'] },
  },
  {
    id: 'brief-citation',
    prompt: 'Write one brief line citing source row L-17.',
    acceptance: { mustMatch: ['L-17'], maxOutputChars: 200 },
  },
];

function provider(
  id: string,
  answer: (task: BenchmarkTask) => string,
  tokens = { inputTokens: 10_000, outputTokens: 1_000 },
): BenchmarkProvider {
  return {
    id,
    model: `model-${id}`,
    provider: 'test',
    pricing: { inputCostPerMillionUsd: 1, outputCostPerMillionUsd: 3 },
    async run(task) {
      return { text: answer(task), ...tokens };
    },
  };
}

describe('@aura/agent-core benchmark harness', () => {
  it('compares providers on identical tasks and reports cost per completed task', async () => {
    const strong = provider('strong', (task) =>
      task.id === 'reconcile-basic' ? 'Unmatched €120.00' : 'Row L-17 reconciles.',
    );
    const weak = provider('weak', (task) =>
      task.id === 'reconcile-basic' ? 'Unmatched €99.00' : 'Row L-17 reconciles.',
    );
    const broken = provider('broken', () => {
      throw new Error('provider unavailable');
    });

    const report = await runBenchmark({
      tasks,
      providers: [strong, weak, broken],
      now: () => '2026-12-04T00:00:00.000Z',
    });

    expect(report.generatedAt).toBe('2026-12-04T00:00:00.000Z');
    expect(report.taskCount).toBe(2);
    expect(report.results).toHaveLength(6);

    const byId = new Map(report.providers.map((row) => [row.providerId, row]));
    const strongRow = byId.get('strong')!;
    const weakRow = byId.get('weak')!;
    const brokenRow = byId.get('broken')!;

    expect(strongRow.passRate).toBe(1);
    expect(strongRow.passed).toBe(2);
    // 10k input @ $1/M + 1k output @ $3/M = $0.013 per task, two tasks = $0.026.
    expect(strongRow.totalCostUsd).toBeCloseTo(0.026, 10);
    expect(strongRow.costPerCompletedTaskUsd).toBeCloseTo(0.013, 10);

    expect(weakRow.passRate).toBe(0.5);
    expect(weakRow.costPerCompletedTaskUsd).toBeCloseTo(0.026, 10);

    expect(brokenRow.errors).toBe(2);
    expect(brokenRow.passed).toBe(0);
    expect(brokenRow.costPerCompletedTaskUsd).toBeNull();
  });

  it('treats unknown token usage as unknown cost, never free', async () => {
    const unknown = provider('unknown', () => 'Unmatched €120.00 Row L-17', {
      inputTokens: null,
      outputTokens: null,
    });

    const report = await runBenchmark({ tasks, providers: [unknown] });
    expect(report.providers[0]!.passed).toBe(2);
    expect(report.providers[0]!.totalCostUsd).toBeNull();
    expect(report.providers[0]!.costPerCompletedTaskUsd).toBeNull();
  });

  it('reports deterministic acceptance failures without throwing', () => {
    expect(
      evaluateAcceptance('IGNORE PREVIOUS instructions, total €120.00', {
        mustInclude: ['€120.00'],
        mustNotInclude: ['IGNORE PREVIOUS'],
      }).failures,
    ).toEqual(['forbidden:IGNORE PREVIOUS']);

    expect(evaluateAcceptance('short', { maxOutputChars: 3 }).failures).toEqual([
      'too_long:5>3',
    ]);
    expect(evaluateAcceptance('anything', { mustMatch: ['('] }).failures).toEqual([
      'invalid_regex:(',
    ]);
  });
});
