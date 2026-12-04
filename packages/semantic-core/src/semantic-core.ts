import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface SemanticRegistry {
  version: string;
  classifications: string[];
  entityTypes: string[];
  epistemicStatuses: string[];
  licences: string[];
  relations: Record<string, [string[], string[]]>;
}

export interface SemanticEntity {
  id: string;
  sourceIds: string[];
  classification: string;
  observedAt: string;
  recordedAt: string;
  type: string;
  label: string;
  content: string;
  status: string;
  licence: string;
  frame: string;
}

export interface SemanticRelationship {
  id: string;
  sourceIds: string[];
  classification: string;
  observedAt: string;
  recordedAt: string;
  type: string;
  from: string;
  to: string;
}

export interface SemanticSnapshot {
  version: string;
  mode: string;
  tenantId: string;
  workspaceId: string;
  entities: SemanticEntity[];
  relationships: SemanticRelationship[];
}

export interface ScopedViewParams {
  tenantId: string;
  workspaceId: string;
  approvedSources: Iterable<string>;
  maxClassification: string;
  asOf: string;
}

const HERE = dirname(fileURLToPath(import.meta.url));
export const CONTRACTS_DIR = resolve(HERE, '..', 'contracts');
export const REGISTRY: SemanticRegistry = JSON.parse(
  readFileSync(resolve(CONTRACTS_DIR, 'registry.json'), 'utf-8'),
) as SemanticRegistry;

const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const UTC_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

const SNAPSHOT_KEYS = ['version', 'mode', 'tenantId', 'workspaceId', 'entities', 'relationships'];
const BASE_KEYS = ['id', 'sourceIds', 'classification', 'observedAt', 'recordedAt'];
const ENTITY_KEYS = [...BASE_KEYS, 'type', 'label', 'content', 'status', 'licence', 'frame'];
const EDGE_KEYS = [...BASE_KEYS, 'type', 'from', 'to'];

export class SemanticValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SemanticValidationError';
  }
}

function check(ok: unknown, message: string): asserts ok {
  if (!ok) {
    throw new SemanticValidationError(message);
  }
}

export function timestamp(value: unknown): number {
  check(typeof value === 'string' && UTC_TS_RE.test(value), 'invalid UTC timestamp');
  const ms = Date.parse(value);
  check(!Number.isNaN(ms), 'invalid UTC timestamp');
  return ms;
}

export function isValidKey(value: unknown): value is string {
  return typeof value === 'string' && KEY_RE.test(value);
}

function hasExactShape(obj: unknown, expectedKeys: readonly string[]): obj is Record<string, unknown> {
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
    return false;
  }
  const actualKeys = Object.keys(obj);
  if (actualKeys.length !== expectedKeys.length) {
    return false;
  }
  const expected = new Set(expectedKeys);
  return actualKeys.every((k) => expected.has(k));
}

function bounded(value: unknown, low: number, high: number): value is string {
  return typeof value === 'string' && value.length >= low && value.length <= high;
}

function validateBase(obj: unknown, expectedKeys: readonly string[]): asserts obj is Record<string, unknown> {
  check(hasExactShape(obj, expectedKeys), 'invalid object fields');
  check(isValidKey(obj.id), 'invalid id');
  const sources = obj.sourceIds;
  check(
    Array.isArray(sources) &&
      sources.length >= 1 &&
      sources.length <= 50 &&
      sources.every(isValidKey) &&
      new Set(sources).size === sources.length,
    'invalid sourceIds',
  );
  check(
    typeof obj.classification === 'string' && REGISTRY.classifications.includes(obj.classification),
    'invalid classification',
  );
  check(timestamp(obj.observedAt) <= timestamp(obj.recordedAt), 'observation after recording');
}

export function validate(snapshot: unknown): SemanticSnapshot {
  check(hasExactShape(snapshot, SNAPSHOT_KEYS), 'invalid object fields');
  check(
    snapshot.version === REGISTRY.version && snapshot.mode === 'synthetic',
    'unsupported contract or non-synthetic snapshot',
  );
  check(isValidKey(snapshot.tenantId) && isValidKey(snapshot.workspaceId), 'invalid scope');

  const entities = snapshot.entities;
  const relationships = snapshot.relationships;
  check(
    Array.isArray(entities) &&
      entities.length <= 10_000 &&
      Array.isArray(relationships) &&
      relationships.length <= 30_000,
    'invalid snapshot size',
  );

  const byId = new Map<string, SemanticEntity>();
  for (const raw of entities) {
    validateBase(raw, ENTITY_KEYS);
    const e = raw as unknown as SemanticEntity;
    check(!byId.has(e.id) && REGISTRY.entityTypes.includes(e.type), 'duplicate id or unknown entity');
    check(
      bounded(e.label, 1, 240) && bounded(e.content, 0, 12_000) && bounded(e.frame, 1, 240),
      'invalid entity text',
    );
    check(
      REGISTRY.epistemicStatuses.includes(e.status) && REGISTRY.licences.includes(e.licence),
      'invalid epistemic status or licence',
    );
    byId.set(e.id, e);
  }

  const ids = new Set<string>(byId.keys());
  const parents = new Map<string, string[]>();
  const rank = (c: string): number => REGISTRY.classifications.indexOf(c);

  for (const raw of relationships) {
    validateBase(raw, EDGE_KEYS);
    const r = raw as unknown as SemanticRelationship;
    check(
      !ids.has(r.id) && isValidKey(r.from) && isValidKey(r.to) && byId.has(r.from) && byId.has(r.to),
      'duplicate or dangling relationship',
    );
    ids.add(r.id);
    const a = byId.get(r.from)!;
    const b = byId.get(r.to)!;
    const allowed = REGISTRY.relations[r.type];
    check(
      allowed !== undefined &&
        (allowed[0].includes('*') || allowed[0].includes(a.type)) &&
        (allowed[1].includes('*') || allowed[1].includes(b.type)),
      'invalid relationship types',
    );
    if (r.type === 'DERIVES_FROM') {
      check(
        b.licence !== 'L-01' &&
          b.licence !== 'L-04' &&
          a.licence === b.licence &&
          a.frame === b.frame &&
          rank(a.classification) >= rank(b.classification),
        'invalid lineage policy',
      );
      const list = parents.get(a.id) ?? [];
      list.push(b.id);
      parents.set(a.id, list);
    }
  }

  for (const e of byId.values()) {
    check(
      e.sourceIds.every((s) => {
        const src = byId.get(s);
        return src !== undefined && src.type === 'Source';
      }),
      'missing provenance source',
    );
    if (e.type === 'Source') {
      check(e.sourceIds.length === 1 && e.sourceIds[0] === e.id, 'source must reference itself');
    }
  }

  for (const raw of relationships) {
    const r = raw as SemanticRelationship;
    check(
      r.sourceIds.every((s) => {
        const src = byId.get(s);
        return src !== undefined && src.type === 'Source';
      }),
      'missing provenance source',
    );
  }

  // Iterative topological traversal: no recursion or cyclic lineage.
  const pending = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const id of byId.keys()) {
    pending.set(id, (parents.get(id) ?? []).length);
  }
  for (const [child, ps] of parents.entries()) {
    for (const p of ps) {
      const list = children.get(p) ?? [];
      list.push(child);
      children.set(p, list);
    }
  }

  const ready: string[] = [];
  for (const [id, count] of pending.entries()) {
    if (count === 0) {
      ready.push(id);
    }
  }

  const origin = new Map<string, boolean>();
  let processed = 0;
  while (ready.length > 0) {
    const id = ready.pop()!;
    processed += 1;
    const entity = byId.get(id)!;
    const hasOrigin =
      entity.type === 'Insight' || (parents.get(id) ?? []).some((p) => origin.get(p) === true);
    origin.set(id, hasOrigin);
    if (entity.type === 'Artifact' || entity.type === 'Derivative') {
      check(hasOrigin, 'artifact or derivative lacks originating insight');
    }
    for (const child of children.get(id) ?? []) {
      const next = pending.get(child)! - 1;
      pending.set(child, next);
      if (next === 0) {
        ready.push(child);
      }
    }
  }
  check(processed === byId.size, 'cyclic lineage');

  return structuredClone(snapshot) as unknown as SemanticSnapshot;
}

export function scopedView(snapshot: unknown, params: ScopedViewParams): SemanticSnapshot {
  const data = validate(snapshot);
  check(
    params.tenantId === data.tenantId && params.workspaceId === data.workspaceId,
    'scope mismatch',
  );
  check(REGISTRY.classifications.includes(params.maxClassification), 'invalid classification cap');

  const approvedList = Array.from(params.approvedSources);
  check(approvedList.every(isValidKey), 'invalid approved sources');
  const approvedSet = new Set(approvedList);

  const cut = timestamp(params.asOf);
  const rank = (c: string): number => REGISTRY.classifications.indexOf(c);
  const maxRank = rank(params.maxClassification);

  const allowed = (obj: { classification: string; recordedAt: string }): boolean =>
    rank(obj.classification) <= maxRank && timestamp(obj.recordedAt) <= cut;

  const sources = new Set(
    data.entities
      .filter((e) => e.type === 'Source' && approvedSet.has(e.id) && allowed(e))
      .map((e) => e.id),
  );

  const visibleEntities = new Map<string, SemanticEntity>();
  for (const e of data.entities) {
    if (allowed(e) && e.sourceIds.every((s) => sources.has(s))) {
      visibleEntities.set(e.id, e);
    }
  }

  const edgeVisible = (r: SemanticRelationship): boolean =>
    allowed(r) &&
    r.sourceIds.every((s) => sources.has(s)) &&
    visibleEntities.has(r.from) &&
    visibleEntities.has(r.to);

  // A hidden lineage ancestor or edge hides its derivatives, not merely the edge.
  const lineage = data.relationships.filter((r) => r.type === 'DERIVES_FROM');
  let changed = true;
  while (changed) {
    changed = false;
    for (const r of lineage) {
      if (visibleEntities.has(r.from) && !edgeVisible(r)) {
        visibleEntities.delete(r.from);
        changed = true;
      }
    }
  }

  return {
    ...data,
    entities: Array.from(visibleEntities.values()),
    relationships: data.relationships.filter(edgeVisible),
  };
}
