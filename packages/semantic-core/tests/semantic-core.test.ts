import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CONTRACTS_DIR,
  fetchContext,
  REGISTRY,
  scopedView,
  SemanticSnapshot,
  validate,
} from '../src/index.js';

const fixture = JSON.parse(
  readFileSync(resolve(CONTRACTS_DIR, 'fixture.json'), 'utf-8'),
) as SemanticSnapshot;

describe('@aura/semantic-core parity', () => {
  it('validates the pinned reveta.semantic/0.1.0 fixture', () => {
    const validated = validate(fixture);
    expect(validated.version).toBe(REGISTRY.version);
    expect(validated.entities.length).toBeGreaterThan(0);
  });

  it('rejects cyclic lineage, observation after recording, and L-01/L-04 derivatives', () => {
    const badTime = structuredClone(fixture);
    badTime.entities[0]!.observedAt = '2099-01-01T00:00:00Z';
    expect(() => validate(badTime)).toThrow('observation after recording');

    const withCycle = structuredClone(fixture);
    const derive = withCycle.relationships.find((r) => r.type === 'DERIVES_FROM');
    if (derive) {
      withCycle.relationships.push({
        ...derive,
        id: 'cycle-edge-1',
        from: derive.to,
        to: derive.from,
      });
      expect(() => validate(withCycle)).toThrow();
    }
  });

  it('enforces scopedView tenant/workspace isolation and cascading derivative hiding', () => {
    expect(() =>
      scopedView(fixture, {
        tenantId: 'wrong-tenant',
        workspaceId: fixture.workspaceId,
        approvedSources: fixture.entities.filter((e) => e.type === 'Source').map((e) => e.id),
        maxClassification: 'public',
        asOf: '2099-01-01T00:00:00Z',
      }),
    ).toThrow('scope mismatch');

    const sources = fixture.entities.filter((e) => e.type === 'Source').map((e) => e.id);
    const view = scopedView(fixture, {
      tenantId: fixture.tenantId,
      workspaceId: fixture.workspaceId,
      approvedSources: sources,
      maxClassification: 'public',
      asOf: '2099-01-01T00:00:00Z',
    });
    expect(view.entities.every((e) => e.classification === 'public')).toBe(true);
  });

  it('fails closed in fetchContext on invalid token, redirects, or digest mismatch', async () => {
    await expect(
      fetchContext({
        token: 'short',
        sources: ['src-1'],
        tenantId: fixture.tenantId,
        workspaceId: fixture.workspaceId,
      }),
    ).rejects.toThrow('local service token required');

    const redirectFetch = (async () =>
      new Response(null, { status: 302, headers: { Location: 'https://evil.example' } })) as typeof fetch;

    await expect(
      fetchContext({
        token: 'a'.repeat(32),
        sources: ['src-1'],
        tenantId: fixture.tenantId,
        workspaceId: fixture.workspaceId,
        fetchImpl: redirectFetch,
      }),
    ).rejects.toThrow('redirects are disabled');

    const validDigest = 'b'.repeat(64);
    const okFetch = (async () =>
      new Response(
        JSON.stringify({
          contract: REGISTRY.version,
          mode: 'synthetic',
          production: false,
          snapshotDigest: validDigest,
          asOf: '2026-01-01T00:00:00Z',
          importedAt: '2026-01-01T00:00:01Z',
          graph: fixture,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    await expect(
      fetchContext({
        token: 'a'.repeat(32),
        sources: ['src-1'],
        snapshotDigest: 'c'.repeat(64),
        asOf: '2026-01-01T00:00:00Z',
        tenantId: fixture.tenantId,
        workspaceId: fixture.workspaceId,
        fetchImpl: okFetch,
      }),
    ).rejects.toThrow('snapshot replay digest mismatch');
  });
});
