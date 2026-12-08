import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { AppModule } from '../src/app.module.js';

describe('@aura/api Modular Monolith E2E', () => {
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    process.env.AURA_TEST_MODEL_ROUTE = '1';
    process.env.VENUS_EVIDENCE_ENV = 'live';
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.listen(0);
    baseUrl = await app.getUrl();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('enforces tenant headers, runs a turn, amends value, and signs off via Data Foundry', async () => {
    const unauth = await fetch(`${baseUrl}/v1/threads`);
    expect(unauth.status).toBe(401);

    const tenantA = {
      'Content-Type': 'application/json',
      'x-aura-tenant-id': 'tenant-a',
      'x-aura-workspace-id': 'ws-1',
      'x-aura-user-id': 'user-1',
    };
    const tenantB = {
      'Content-Type': 'application/json',
      'x-aura-tenant-id': 'tenant-b',
      'x-aura-workspace-id': 'ws-1',
      'x-aura-user-id': 'user-2',
    };

    const threadRes = await fetch(`${baseUrl}/v1/threads`, {
      method: 'POST',
      headers: tenantA,
      body: JSON.stringify({ title: 'Phase 1 Gate Test' }),
    });
    expect(threadRes.status).toBe(201);
    const thread = (await threadRes.json()) as { id: string };

    // Cross-tenant access must fail without confirming that the thread exists
    const crossRes = await fetch(`${baseUrl}/v1/threads/${thread.id}/messages`, {
      headers: tenantB,
    });
    expect(crossRes.status).toBe(404);
    const crossBody = await crossRes.text();
    expect(crossBody).not.toContain('tenant-a');
    expect(crossBody).not.toContain('ws-1');

    // Stream a turn on test tier
    const streamRes = await fetch(`${baseUrl}/v1/threads/${thread.id}/messages/stream`, {
      method: 'POST',
      headers: tenantA,
      body: JSON.stringify({ prompt: 'Verify evidence pipeline', tier: 'test', engine: 'mastra' }),
    });
    expect(streamRes.status).toBe(201);
    const sseText = await streamRes.text();
    expect(sseText).toContain('text_delta');

    // List recorded evidence runs
    const runsRes = await fetch(`${baseUrl}/v1/evidence/runs`, { headers: tenantA });
    const runs = (await runsRes.json()) as Array<{ record_id: string }>;
    expect(runs.length).toBe(1);
    const runId = runs[0]!.record_id;

    // Amend value + sign off
    const amendRes = await fetch(`${baseUrl}/v1/evidence/runs/${runId}/value`, {
      method: 'POST',
      headers: tenantA,
      body: JSON.stringify({ baselineMinutes: 40, humanReviewMinutes: 10, comparisonMethod: 'manual' }),
    });
    expect(amendRes.status).toBe(201);

    const signoffRes = await fetch(`${baseUrl}/v1/foundry/runs/${runId}/signoff`, {
      method: 'POST',
      headers: tenantA,
      body: JSON.stringify({ verdict: 'accept', note: 'Verified in Phase 1 gate' }),
    });
    expect(signoffRes.status).toBe(201);

    const assessRes = await fetch(`${baseUrl}/v1/foundry/runs/${runId}/assess`, { headers: tenantA });
    const assessment = (await assessRes.json()) as { grade: string; timeSavedMinutes: { value: number } };
    expect(assessment.grade).toBe('value_claim_ready');
    expect(assessment.timeSavedMinutes.value).toBe(30);

    // Deterministic finance reconciliation + brief (no model involved)
    const financeRes = await fetch(`${baseUrl}/v1/finance/reconcile`, {
      method: 'POST',
      headers: tenantA,
      body: JSON.stringify({
        baseCurrency: 'EUR',
        ledgerCsv:
          'id,date,description,amount\nL1,2026-01-01,Rent,-1000.00\nL2,2026-01-05,Client,500.00\nL3,2026-01-09,Unmatched,25.00',
        bankCsv:
          'id,date,description,amount\nB1,2026-01-02,Rent,-1000.00\nB2,2026-01-04,Client,500.00\nB3,2026-01-20,Fee,9.99',
        includeBrief: true,
        openingBalanceMinor: 100000,
        monthlyNetFlowsMinor: [-120000, 50000],
        period: '2026-01',
      }),
    });
    expect(financeRes.status).toBe(201);
    const finance = (await financeRes.json()) as {
      reconciliation: { summary: { matchedCount: number; unmatchedLedgerAmountMinor: number } };
      brief: { figures: Array<{ id: string; valueMinor: number; sourceRowRefs: string[] }> };
    };
    expect(finance.reconciliation.summary.matchedCount).toBe(2);
    expect(finance.reconciliation.summary.unmatchedLedgerAmountMinor).toBe(2500);
    const ledgerTotal = finance.brief.figures.find((figure) => figure.id === 'ledger_total');
    expect(ledgerTotal?.valueMinor).toBe(-47500);
    expect(ledgerTotal?.sourceRowRefs).toEqual(['L1', 'L2', 'L3']);
  });
});
