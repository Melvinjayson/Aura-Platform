import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { VenusEvidenceSchema } from '@aura/contracts';
import { describe, expect, it } from 'vitest';
import { RunAccumulator } from '../src/index.js';

/**
 * Cross-runtime contract parity for `venus.evidence.v1`.
 *
 * `plugins/venus-evidence/evidence.py` (Hermes) owns the schema. This test builds the same run with
 * the TypeScript producer and compares it to the shared golden record that
 * `tests/plugins/test_venus_evidence_parity.py` asserts against the Python producer. A drift on
 * either side fails its own suite, so neither runtime can become a second semantic authority.
 *
 * Regenerate deliberately after an agreed schema change:
 *   UPDATE_VENUS_FIXTURE=1 pnpm --filter @aura/domain test
 */

const fixtureUrl = new URL('../../contracts/evidence/venus-evidence.v1.json', import.meta.url);
const fixturePath = fileURLToPath(fixtureUrl);
const updateFixture = process.env.UPDATE_VENUS_FIXTURE === '1';

function buildCanonicalRecord(): Record<string, unknown> {
  const acc = new RunAccumulator('sess-parity-1', {
    recordId: '0123456789abcdef0123456789abcdef',
    startedAt: '2026-01-01T00:00:00.000Z',
  });

  acc.addApiSuccess({
    model: 'claude-opus-4-8',
    provider: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    apiDuration: 0.25,
    platform: 'cli',
    usage: {
      input_tokens: 1000,
      output_tokens: 200,
      cache_read_tokens: 300,
      cache_write_tokens: 0,
      reasoning_tokens: 0,
      cost_usd: '0.0123',
    },
  });
  acc.addApiError({ apiDuration: 0.5, retryable: true });
  acc.addTool({ tool: 'read_file', status: 'ok', result: '{"content": "x"}', duration_ms: 12 });
  acc.addApproval({ kind: 'approval', outcome: 'deny', wait_ms: 250 });
  acc.addTool({
    tool: 'terminal',
    status: 'error',
    result: JSON.stringify({ status: 'blocked', user_summary: 'You denied it' }),
    duration_ms: 40,
  });
  acc.addRouteSuggestion({
    route: 'tool',
    confidence: 0.72,
    source: 'heuristic',
    at: '2026-01-01T00:00:01.000Z',
  });

  return acc.finalize({
    completed: true,
    exitReason: 'completed',
    durationMs: 1200,
    endedAt: '2026-01-01T00:00:01.200Z',
    recordedAt: '2026-01-01T00:00:01.200Z',
    taskId: 'task-1',
    turnId: 'turn-1',
    valueInputs: {
      baseline_minutes: '60',
      human_review_minutes: '10',
      delivery_cost: '12.50',
      comparison_method: 'manual',
    },
  });
}

describe('venus.evidence.v1 contract parity', () => {
  it('emits the shared canonical record', () => {
    const record = buildCanonicalRecord();
    if (updateFixture) {
      writeFileSync(fixturePath, `${JSON.stringify(record, null, 2)}\n`);
    }
    const expected = JSON.parse(readFileSync(fixturePath, 'utf8')) as Record<string, unknown>;
    expect(record).toEqual(expected);
  });

  it('accepts the canonical record under the shared schema', () => {
    const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
    const parsed = VenusEvidenceSchema.safeParse(fixture);
    expect(parsed.success ? null : parsed.error.issues).toBeNull();
  });

  it('rejects a record that drifts from the canonical shape', () => {
    const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as Record<string, unknown>;
    // A missing captured metric, an unknown tool outcome, and a stray field are exactly the drift
    // that produced two incompatible "v1" shapes before this gate existed.
    const missing = structuredClone(fixture);
    delete (missing.outcome as Record<string, unknown>).duration_ms;
    expect(VenusEvidenceSchema.safeParse(missing).success).toBe(false);

    const unknownOutcome = structuredClone(fixture);
    (unknownOutcome.tools as { calls: Array<Record<string, unknown>> }).calls[0]!.outcome = 'ok';
    expect(VenusEvidenceSchema.safeParse(unknownOutcome).success).toBe(false);

    const extra = { ...structuredClone(fixture), api_model: 'drifted-field' };
    expect(VenusEvidenceSchema.safeParse(extra).success).toBe(false);
  });

  it('keeps unknown cost and value unknown rather than zero', () => {
    const acc = new RunAccumulator('sess-parity-unknown', {
      recordId: 'fedcba9876543210fedcba9876543210',
      startedAt: '2026-01-01T00:00:00.000Z',
    });
    acc.addApiSuccess({ model: 'm', provider: 'p', usage: null });
    const record = acc.finalize({
      completed: true,
      durationMs: 10,
      endedAt: '2026-01-01T00:00:00.010Z',
      recordedAt: '2026-01-01T00:00:00.010Z',
    });
    const parsed = VenusEvidenceSchema.parse(record);
    expect(parsed.cost).toEqual({ amount_usd: null, status: 'unknown', source: 'missing_usage' });
    expect(parsed.tokens.complete).toBe(false);
    expect(parsed.value.savings_minutes).toBe('unknown');
    expect(parsed.value.savings_status).toBe('unknown');
  });
});
