import { createHash } from 'node:crypto';
import { safeName, safeToken, utcIso, VENUS_PLUGIN_NAME, VENUS_PLUGIN_VERSION } from '../evidence/venus-evidence.js';

export const RUN_EVENT_SCHEMA_VERSION = 'venus.run_event.v1';
export const PROVENANCE_FACET_SCHEMA = 'venus.provenance_facet.v1';
export const EVIDENCE_FACET_SCHEMA = 'venus.evidence_facet.v1';
export const STATEMENT_TYPE = 'https://in-toto.io/Statement/v1';
export const SIGNOFF_PREDICATE = 'reveta.dev/venus-signoff/v1';

export const ENVIRONMENTS = ['fixture', 'local', 'preview', 'live'] as const;
export type EvidenceEnvironment = (typeof ENVIRONMENTS)[number];

export const EVIDENCE_LABELS = ['measured', 'estimated', 'user_reported', 'unknown'] as const;
export type EvidenceLabel = (typeof EVIDENCE_LABELS)[number];

export const VERDICTS = ['accept', 'reject', 'needs_more'] as const;
export type SignoffVerdict = (typeof VERDICTS)[number];

export const GRADES = ['not_evidence', 'runtime_evidence', 'value_claim_ready'] as const;
export type EvidenceGrade = (typeof GRADES)[number];

export const RUNTIME_METRICS = [
  'outcome',
  'duration_ms',
  'api_attempts',
  'tokens_total',
  'tool_calls',
  'approvals',
] as const;

export interface Score {
  value: number | null;
  scored: boolean;
  reason: string | null;
}

export function scoreOf(value: number): Score {
  return { value, scored: true, reason: null };
}

export function scoreUnscored(reason: string): Score {
  return { value: null, scored: false, reason };
}

export function totalScores(scores: Iterable<Score>): {
  sum: number | null;
  count: number;
  skipped: number;
  mean: number | null;
} {
  const values: number[] = [];
  let skipped = 0;
  for (const s of scores) {
    if (s.scored && s.value !== null) {
      values.push(s.value);
    } else {
      skipped += 1;
    }
  }
  const sum = values.length > 0 ? values.reduce((a, b) => a + b, 0) : null;
  return {
    sum,
    count: values.length,
    skipped,
    mean: sum !== null ? sum / values.length : null,
  };
}

export function resolveEnvironment(
  source: string,
  env: Record<string, string | undefined> = {},
): { environment: EvidenceEnvironment; decidedBy: string } {
  if (source === 'fixture') {
    return { environment: 'fixture', decidedBy: 'evidence_source' };
  }
  const explicit = (env.VENUS_EVIDENCE_ENV ?? '').trim().toLowerCase();
  if (explicit) {
    const resolved = (ENVIRONMENTS as readonly string[]).includes(explicit)
      ? (explicit as EvidenceEnvironment)
      : 'local';
    return { environment: resolved, decidedBy: 'VENUS_EVIDENCE_ENV' };
  }
  if ((env.IS_PULL_REQUEST ?? '').trim().toLowerCase() === 'true') {
    return { environment: 'preview', decidedBy: 'IS_PULL_REQUEST' };
  }
  if (env.RENDER) {
    return { environment: 'live', decidedBy: 'RENDER' };
  }
  return { environment: 'local', decidedBy: 'default' };
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = sortKeysDeep((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalSha256(value: unknown): string {
  const text = JSON.stringify(sortKeysDeep(value));
  return createHash('sha256').update(text, 'utf-8').digest('hex');
}

export function runIdOf(record: Record<string, unknown>): string {
  const run = record.run as Record<string, unknown> | undefined;
  if (run && typeof run.runId === 'string') {
    return run.runId;
  }
  return String(record.record_id ?? '');
}

export function extractEvidenceRunId(record: Record<string, unknown>): string {
  if (typeof record.amends_record_id === 'string' && record.amends_record_id) {
    return record.amends_record_id;
  }
  if (Array.isArray(record.subject)) {
    for (const item of record.subject as Array<Record<string, unknown>>) {
      if (
        typeof item?.name === 'string' &&
        item.name.startsWith('venus-run/') &&
        !item.name.endsWith('/amendments')
      ) {
        return item.name.slice('venus-run/'.length);
      }
    }
  }
  return runIdOf(record);
}

export function wrapRunEventEnvelope(
  body: Record<string, unknown>,
  env: Record<string, string | undefined> = {},
): Record<string, unknown> {
  const prov = (body.provenance as Record<string, unknown>) ?? {};
  const outcome = (body.outcome as Record<string, unknown>) ?? {};
  const status = String(outcome.status ?? 'unknown');
  const eventType =
    status === 'completed' ? 'COMPLETE' : status === 'failed' ? 'FAIL' : 'ABORT';
  const { environment, decidedBy } = resolveEnvironment(String(prov.source ?? ''), env);
  const gitCommit = safeToken(env.RENDER_GIT_COMMIT ?? env.GIT_COMMIT ?? '', 40);
  const shortCommit = gitCommit !== 'other' ? gitCommit.slice(0, 7) : 'unknown';

  const api = (body.api as Record<string, unknown>) ?? {};
  const tokens = (body.tokens as Record<string, unknown>) ?? {};
  const tools = (body.tools as Record<string, unknown>) ?? {};
  const approvals = (body.approvals as Record<string, unknown>) ?? {};
  const cost = (body.cost as Record<string, unknown>) ?? {};
  const value = (body.value as Record<string, unknown>) ?? {};

  const metric = (val: unknown, label: EvidenceLabel, source: string) => ({
    value: label === 'unknown' ? null : val,
    label,
    source,
  });
  const known = (val: unknown) => metric(val, val != null ? 'measured' : 'unknown', 'observer_hooks');

  const costStatus = String(cost.status ?? 'unknown');
  const costLabel: EvidenceLabel =
    costStatus === 'reported' || costStatus === 'actual'
      ? 'measured'
      : costStatus === 'estimated' || costStatus === 'included'
        ? 'estimated'
        : 'unknown';

  const humanMin = (k: string) => {
    const n = value[k] != null ? Number(value[k]) : NaN;
    return Number.isFinite(n) && n >= 0
      ? metric(n, 'user_reported', 'human_input')
      : metric(null, 'unknown', 'none');
  };

  return {
    ...body,
    schema_version: RUN_EVENT_SCHEMA_VERSION,
    eventType,
    eventTime: prov.ended_at ?? utcIso(),
    producer: `${VENUS_PLUGIN_NAME}/${VENUS_PLUGIN_VERSION}+${shortCommit}`,
    job: { namespace: 'reveta.venus', name: 'aura.run_conversation' },
    run: {
      runId: body.record_id,
      facets: {
        provenance: {
          _schema: PROVENANCE_FACET_SCHEMA,
          environment,
          decided_by: decidedBy,
          source: prov.source ?? null,
          git_commit: shortCommit,
        },
        evidence: {
          _schema: EVIDENCE_FACET_SCHEMA,
          metrics: {
            outcome: known(status !== 'unknown' ? status : null),
            duration_ms: known(outcome.duration_ms ?? null),
            api_attempts: known(api.attempts ?? null),
            api_errors: known(api.errors ?? null),
            tokens_total: known(tokens.complete === true ? tokens.total ?? null : null),
            tool_calls: known(tools.total ?? null),
            approvals: known(approvals.total ?? null),
            approval_wait_ms: known(approvals.wait_ms_total ?? null),
            cost_usd: metric(
              costLabel === 'unknown' ? null : (cost.amount_usd ?? null),
              cost.amount_usd == null ? 'unknown' : costLabel,
              String(cost.source ?? 'none'),
            ),
            baseline_minutes: humanMin('baseline_minutes'),
            human_review_minutes: humanMin('human_review_minutes'),
          },
        },
      },
    },
  };
}

export function signoffStatement(
  record: Record<string, unknown>,
  amendments: Record<string, unknown>[],
  params: { verdict: SignoffVerdict; reviewer: string; minutes?: number; note?: string },
): Record<string, unknown> {
  const runId = runIdOf(record);
  return {
    _type: STATEMENT_TYPE,
    subject: [
      { name: `venus-run/${runId}`, digest: { sha256: canonicalSha256(record) } },
      { name: `venus-run/${runId}/amendments`, digest: { sha256: canonicalSha256(amendments) } },
    ],
    predicateType: SIGNOFF_PREDICATE,
    predicate: {
      verdict: params.verdict,
      reviewer: safeName(params.reviewer, 128) || 'unknown',
      minutes: params.minutes !== undefined ? String(params.minutes) : null,
      note: safeName(params.note ?? '', 500),
      signed_at: utcIso(),
    },
  };
}

export function signoffMatches(
  statement: Record<string, unknown>,
  record: Record<string, unknown>,
  amendments: Record<string, unknown>[],
): boolean {
  const runId = runIdOf(record);
  const subjects = (statement.subject as Array<Record<string, unknown>>) ?? [];
  const digests = new Map<string, unknown>();
  for (const s of subjects) {
    const digest = s.digest as Record<string, unknown> | undefined;
    if (typeof s.name === 'string' && digest) {
      digests.set(s.name, digest.sha256);
    }
  }
  return (
    digests.get(`venus-run/${runId}`) === canonicalSha256(record) &&
    digests.get(`venus-run/${runId}/amendments`) === canonicalSha256(amendments)
  );
}

export interface FoundryAssessment {
  runId: string;
  environment: EvidenceEnvironment | null;
  eventType: string | null;
  grade: EvidenceGrade;
  completenessPct: number;
  captureGaps: string[];
  timeSavedMinutes: Score;
  signoff: { verdict: SignoffVerdict; matches: boolean } | null;
}

export function assess(
  record: Record<string, unknown>,
  amendments: Record<string, unknown>[] = [],
  signoffs: Record<string, unknown>[] = [],
): FoundryAssessment {
  const run = (record.run as Record<string, unknown>) ?? {};
  const facets = (run.facets as Record<string, unknown>) ?? {};
  const provFacet = (facets.provenance as Record<string, unknown>) ?? {};
  const env = (ENVIRONMENTS as readonly string[]).includes(String(provFacet.environment))
    ? (provFacet.environment as EvidenceEnvironment)
    : null;

  const evidenceFacet = (facets.evidence as Record<string, unknown>) ?? {};
  const metrics = structuredClone(
    (evidenceFacet.metrics as Record<string, { value: unknown; label: EvidenceLabel; source: string }>) ?? {},
  );

  for (const amend of amendments) {
    const fields = (amend.fields as Record<string, unknown>) ?? {};
    for (const key of ['baseline_minutes', 'human_review_minutes'] as const) {
      if (fields[key] !== undefined) {
        const n = Number(fields[key]);
        if (Number.isFinite(n) && n >= 0) {
          metrics[key] = { value: n, label: 'user_reported', source: 'human_input' };
        }
      }
    }
  }

  const latestSignoff = signoffs.length > 0 ? signoffs[signoffs.length - 1]! : null;
  const signoffPred = latestSignoff
    ? ((latestSignoff.predicate as Record<string, unknown>) ?? {})
    : null;
  const signoffInfo =
    latestSignoff && signoffPred
      ? {
          verdict: signoffPred.verdict as SignoffVerdict,
          minutes: signoffPred.minutes != null ? Number(signoffPred.minutes) : null,
          matches: signoffMatches(latestSignoff, record, amendments),
        }
      : null;

  if (
    signoffInfo &&
    signoffInfo.matches &&
    signoffInfo.verdict === 'accept' &&
    signoffInfo.minutes !== null &&
    Number.isFinite(signoffInfo.minutes) &&
    metrics.human_review_minutes?.label !== 'user_reported'
  ) {
    metrics.human_review_minutes = {
      value: signoffInfo.minutes,
      label: 'user_reported',
      source: 'signoff',
    };
  }

  const eventType = typeof record.eventType === 'string' ? record.eventType : null;
  const buffer = (record.buffer as Record<string, unknown>) ?? {};
  const gaps: string[] = [];
  if (eventType !== 'COMPLETE' && eventType !== 'FAIL') gaps.push('no_terminal_event');
  if (buffer.unattributed_events) gaps.push('unattributed_human_input');
  if (buffer.dropped_records) gaps.push('dropped_records');
  if ((metrics.cost_usd?.label ?? 'unknown') === 'unknown') gaps.push('cost_unknown');
  if (metrics.baseline_minutes?.label !== 'user_reported') gaps.push('no_baseline');
  if (metrics.human_review_minutes?.label !== 'user_reported') gaps.push('no_review_minutes');
  if (env === null) gaps.push('no_provenance');
  if (signoffInfo && !signoffInfo.matches) gaps.push('signoff_hash_mismatch');

  let grade: EvidenceGrade = 'not_evidence';
  const runtimeComplete =
    env === 'live' &&
    (eventType === 'COMPLETE' || eventType === 'FAIL') &&
    RUNTIME_METRICS.every((m) => (metrics[m]?.label ?? 'unknown') !== 'unknown') &&
    !gaps.includes('unattributed_human_input') &&
    !gaps.includes('dropped_records');

  if (runtimeComplete) {
    const accepted =
      signoffInfo !== null && signoffInfo.matches && signoffInfo.verdict === 'accept';
    if (
      eventType === 'COMPLETE' &&
      accepted &&
      !gaps.includes('no_baseline') &&
      !gaps.includes('no_review_minutes')
    ) {
      grade = 'value_claim_ready';
    } else {
      grade = 'runtime_evidence';
    }
  }

  const metricValues = Object.values(metrics);
  const knownCount = metricValues.filter((m) => m.label !== 'unknown').length;
  const completenessPct =
    metricValues.length > 0 ? Math.round((100 * knownCount) / metricValues.length) : 0;

  const timeSavedMinutes =
    grade === 'value_claim_ready'
      ? scoreOf(
          Number(metrics.baseline_minutes!.value) - Number(metrics.human_review_minutes!.value),
        )
      : scoreUnscored(`grade is ${grade}`);

  return {
    runId: runIdOf(record),
    environment: env,
    eventType,
    grade,
    completenessPct,
    captureGaps: gaps,
    timeSavedMinutes,
    signoff: signoffInfo
      ? { verdict: signoffInfo.verdict, matches: signoffInfo.matches }
      : null,
  };
}
