import { describe, expect, it } from 'vitest';
import {
  FINANCE_CALCULATION_VERSION,
  canonicalJson,
  createFinanceApprovalRecord,
  createFinanceBriefRecord,
  digestRecord,
  verifyApprovalChain,
} from '../src/index.js';

const ledgerCsv = [
  'id,date,description,amount',
  'L1,2026-01-01,Rent,-1000.00',
  'L2,2026-01-05,Client,500.00',
  'L3,2026-01-09,Unmatched,25.00',
].join('\n');

const bankCsv = [
  'id,date,description,amount',
  'B1,2026-01-02,Rent,-1000.00',
  'B2,2026-01-04,Client,500.00',
].join('\n');

function build(ledger = ledgerCsv, bank = bankCsv) {
  return createFinanceBriefRecord({
    tenantId: 'tenant-a',
    workspaceId: 'ws-1',
    createdBy: 'user-1',
    baseCurrency: 'EUR',
    ledgerCsv: ledger,
    bankCsv: bank,
    asOf: '2026-01-31T00:00:00.000Z',
    period: '2026-01',
  });
}

describe('@aura/domain finance evidence', () => {
  it('derives the brief id from the inputs, so replay is deterministic', () => {
    const first = build().record;
    const second = build().record;

    expect(first.brief_id).toBe(second.brief_id);
    expect(first.fingerprint).toBe(second.fingerprint);
    expect(first.brief_id).toMatch(/^[a-f0-9]{64}$/);
    expect(first.calculation_version).toBe(FINANCE_CALCULATION_VERSION);
    expect(first.source.ledger_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(first.source.ledger_rows).toBe(3);
    expect(first.source.bank_rows).toBe(2);
  });

  it('changes the id when one byte of a source file changes', () => {
    const original = build().record;
    const edited = build(ledgerCsv.replace('25.00', '25.01')).record;

    expect(edited.brief_id).not.toBe(original.brief_id);
    expect(edited.source.ledger_sha256).not.toBe(original.source.ledger_sha256);
  });

  it('keeps calculation inputs and row references in the persisted record', () => {
    const record = build().record;
    const ledgerTotal = record.brief.figures.find((figure) => figure.id === 'ledger_total');

    expect(record.brief.sourceRowRefs).toEqual(['B1', 'B2', 'L1', 'L2', 'L3']);
    expect(ledgerTotal?.sourceRowRefs).toEqual(['L1', 'L2', 'L3']);
    expect(record.reconciliation.summary.matchedCount).toBe(2);
    expect(record.provenance).toEqual({
      source: 'deterministic_engine',
      plugin: 'aura-finance',
      plugin_version: '0.1.0',
    });
  });

  it('canonicalises key order before hashing', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, 4] } })).toBe('{"a":{"c":[3,4],"d":2},"b":1}');
    expect(digestRecord({ a: 1, b: 2 })).toBe(digestRecord({ b: 2, a: 1 }));
  });
});

describe('@aura/domain finance approvals', () => {
  it('links approvals by digest and sequence and verifies the chain', () => {
    const brief = build().record;
    const first = createFinanceApprovalRecord({
      brief,
      priorApprovals: [],
      decision: 'needs_more',
      actor: 'user-1',
      note: 'Add the missing bank fee row',
    });
    const second = createFinanceApprovalRecord({
      brief,
      priorApprovals: [first],
      decision: 'approved',
      actor: 'user-2',
    });

    expect(first.sequence).toBe(0);
    expect(first.prev_approval_digest).toBeNull();
    expect(second.sequence).toBe(1);
    expect(second.prev_approval_digest).toBe(first.chain_digest);
    expect(verifyApprovalChain(brief, [first, second])).toEqual({ valid: true, reasons: [] });
  });

  it('detects an edited approval and a broken link', () => {
    const brief = build().record;
    const approval = createFinanceApprovalRecord({
      brief,
      priorApprovals: [],
      decision: 'approved',
      actor: 'user-1',
    });

    const edited = { ...approval, decision: 'rejected' as const };
    expect(verifyApprovalChain(brief, [edited]).valid).toBe(false);

    const relinked = { ...approval, prev_approval_digest: '0'.repeat(64) };
    expect(verifyApprovalChain(brief, [relinked]).valid).toBe(false);

    const reorderedBrief = { ...brief, brief: { ...brief.brief, title: 'edited after approval' } };
    expect(verifyApprovalChain(reorderedBrief, [approval]).valid).toBe(false);
  });
});
