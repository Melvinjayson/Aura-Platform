import { describe, expect, it } from 'vitest';
import {
  buildFinanceBrief,
  compareScenarios,
  formatMinor,
  forecastCash,
  importRows,
  parseCsvRecords,
  parseDecimalToMinor,
  reconcile,
  sumMinor,
  type ImportedRow,
} from '../src/index.js';

function row(
  id: string,
  date: string,
  amountMinor: number,
  currency = 'EUR',
  description = id,
  sourceLine = 1,
): ImportedRow {
  return { id, date, description, amountMinor, currency, sourceLine };
}

describe('@aura/domain finance — money', () => {
  it('parses grouped decimals exactly and round-trips the formatting', () => {
    expect(parseDecimalToMinor('1,234.56', 'EUR')).toBe(123_456);
    expect(parseDecimalToMinor('(42.10)', 'EUR')).toBe(-4_210);
    expect(parseDecimalToMinor('-42.1', 'EUR')).toBe(-4_210);
    expect(parseDecimalToMinor('100', 'JPY')).toBe(100);
    expect(formatMinor(123_456, 'EUR')).toBe('1234.56');
    expect(formatMinor(-4_210, 'EUR')).toBe('-42.10');
    expect(formatMinor(5, 'JPY')).toBe('5');
  });

  it('never drifts on repeated addition', () => {
    const cents = Array.from({ length: 10 }, () => parseDecimalToMinor('0.10', 'EUR'));
    expect(sumMinor(cents)).toBe(100);
    expect(formatMinor(sumMinor(cents), 'EUR')).toBe('1.00');
  });

  it('rejects precision loss and malformed amounts', () => {
    expect(() => parseDecimalToMinor('1.234', 'EUR')).toThrow('Too many decimal places');
    expect(() => parseDecimalToMinor('100.5', 'JPY')).toThrow('Too many decimal places');
    expect(() => parseDecimalToMinor('abc', 'EUR')).toThrow('Invalid amount');
    expect(() => parseDecimalToMinor('1.2.3', 'EUR')).toThrow();
    expect(() => parseDecimalToMinor('10', 'XXX')).toThrow('Unsupported currency');
  });
});

describe('@aura/domain finance — CSV and import', () => {
  it('handles quoted commas, escaped quotes and CRLF', () => {
    const records = parseCsvRecords(
      'id,amount,description\r\n1,"1,000.00","Client ""Acme"", invoice"\r\n2,20.00,Second\r\n',
    );
    expect(records).toHaveLength(2);
    expect(records[0]).toEqual({
      id: '1',
      amount: '1,000.00',
      description: 'Client "Acme", invoice',
    });
  });

  it('rejects unclosed quotes instead of shifting columns', () => {
    expect(() => parseCsvRecords('id,amount\n1,"10.00\n')).toThrow('Unclosed');
  });

  it('keeps bad rows as explicit rejections with line numbers', () => {
    const result = importRows(
      [
        'id,date,description,amount',
        'L1,2026-01-01,Rent,"-1,000.00"',
        'L1,2026-01-02,Duplicate,-10.00',
        'L2,2026-13-01,Bad date,-10.00',
        'L3,2026-01-03,Bad amount,-10.001',
        'L4,2026-01-04,Good,250.00',
      ].join('\n'),
      {
        columns: { id: 'id', date: 'date', description: 'description', amount: 'amount' },
        currency: 'EUR',
      },
    );

    expect(result.rows.map((entry) => entry.id)).toEqual(['L1', 'L4']);
    expect(result.rejected.map((entry) => entry.reason)).toEqual([
      'duplicate_id',
      'invalid_date',
      'Too many decimal places for EUR: -10.001 (max 2)',
    ]);
    expect(result.rows[0]!.amountMinor).toBe(-100_000);
  });
});

describe('@aura/domain finance — reconciliation', () => {
  const ledger = [
    row('L1', '2026-01-01', -10_000, 'EUR', 'Rent', 2),
    row('L2', '2026-01-05', 5_000, 'EUR', 'Client payment', 3),
    row('L3', '2026-01-09', 2_500, 'EUR', 'Unmatched invoice', 4),
  ];
  const bank = [
    row('B1', '2026-01-02', -10_000, 'EUR', 'Rent DD', 2),
    row('B2', '2026-01-04', 5_000, 'EUR', 'Transfer in', 3),
    row('B3', '2026-01-20', 999, 'EUR', 'Bank fee', 4),
  ];

  it('matches within tolerance, reports exceptions and totals deterministically', () => {
    const result = reconcile({ ledger, bank, baseCurrency: 'EUR' });

    expect(result.matched).toEqual([
      {
        ledgerId: 'L1',
        bankId: 'B1',
        currency: 'EUR',
        ledgerAmountMinor: -10_000,
        bankAmountMinor: -10_000,
        baseAmountMinor: -10_000,
        dateDeltaDays: 1,
        exact: false,
        sourceLines: { ledger: 2, bank: 2 },
      },
      {
        ledgerId: 'L2',
        bankId: 'B2',
        currency: 'EUR',
        ledgerAmountMinor: 5_000,
        bankAmountMinor: 5_000,
        baseAmountMinor: 5_000,
        dateDeltaDays: 1,
        exact: false,
        sourceLines: { ledger: 3, bank: 3 },
      },
    ]);
    expect(result.unmatchedLedger.map((entry) => entry.id)).toEqual(['L3']);
    expect(result.unmatchedBank.map((entry) => entry.id)).toEqual(['B3']);
    expect(result.summary).toEqual({
      ledgerCount: 3,
      bankCount: 3,
      matchedCount: 2,
      matchedAmountMinor: -5_000,
      unmatchedLedgerAmountMinor: 2_500,
      unmatchedBankAmountMinor: 999,
    });
    expect(result.exceptions.map((entry) => entry.code)).toEqual([
      'unmatched_bank',
      'unmatched_ledger',
    ]);

    const shuffled = reconcile({ ledger, bank: [bank[2]!, bank[0]!, bank[1]!], baseCurrency: 'EUR' });
    expect(shuffled.matched).toEqual(result.matched);
  });

  it('fails closed on missing FX and flags duplicate ledger candidates', () => {
    const withUsd = [...ledger, row('L4', '2026-01-06', 7_000, 'USD', 'US client', 5)];
    const duplicated = [...withUsd, row('L5', '2026-01-06', 7_000, 'USD', 'US client', 6)];
    const result = reconcile({ ledger: duplicated, bank, baseCurrency: 'EUR' });

    expect(result.exceptions.some((entry) => entry.code === 'missing_fx')).toBe(true);
    expect(
      result.exceptions.find((entry) => entry.code === 'duplicate_candidate')?.rowIds,
    ).toEqual(['L4', 'L5']);
    expect(result.unmatchedLedger.map((entry) => entry.id)).toEqual(['L3', 'L4', 'L5']);
  });

  it('converts foreign rows when a rate is supplied', () => {
    const ledgerWithUsd = [row('L4', '2026-01-06', 7_000, 'USD', 'US client', 5)];
    const bankWithEur = [row('B4', '2026-01-06', 6_440, 'EUR', 'USD settlement', 5)];
    const result = reconcile({
      ledger: ledgerWithUsd,
      bank: bankWithEur,
      baseCurrency: 'EUR',
      fxRates: { USD: 0.92 },
    });
    expect(result.matched).toHaveLength(1);
    expect(result.matched[0]!.baseAmountMinor).toBe(6_440);
    expect(result.exceptions.some((entry) => entry.code === 'missing_fx')).toBe(false);
  });
});

describe('@aura/domain finance — forecast and brief', () => {
  const opening = 100_000;
  const flows = [-120_000, 50_000, 10_000];

  it('computes the lowest point, not just the end balance', () => {
    const forecast = forecastCash({
      openingBalanceMinor: opening,
      monthlyNetFlowsMinor: flows,
      currency: 'EUR',
    });
    expect(forecast.points.map((point) => point.closingBalanceMinor)).toEqual([
      -20_000, 30_000, 40_000,
    ]);
    expect(forecast.lowest.month).toBe(1);
    expect(forecast.endBalanceMinor).toBe(40_000);
  });

  it('ranks scenarios deterministically', () => {
    const comparison = compareScenarios([
      {
        id: 'hire',
        label: 'Hire one person',
        input: { openingBalanceMinor: opening, monthlyNetFlowsMinor: [-120_000, 50_000, 10_000], currency: 'EUR' },
      },
      {
        id: 'hold',
        label: 'No change',
        input: { openingBalanceMinor: opening, monthlyNetFlowsMinor: [-80_000, 50_000, 10_000], currency: 'EUR' },
      },
    ]);
    expect(comparison.bestId).toBe('hold');
    expect(comparison.worstId).toBe('hire');
    expect(comparison.outcomes).toHaveLength(2);
  });

  it('builds a brief whose figures all carry source row references', () => {
    const reconciliation = reconcile({
      ledger: [
        row('L1', '2026-01-01', -10_000, 'EUR', 'Rent', 2),
        row('L2', '2026-01-05', 5_000, 'EUR', 'Client payment', 3),
        row('L3', '2026-01-09', 2_500, 'EUR', 'Unmatched invoice', 4),
      ],
      bank: [
        row('B1', '2026-01-02', -10_000, 'EUR', 'Rent DD', 2),
        row('B2', '2026-01-04', 5_000, 'EUR', 'Transfer in', 3),
      ],
      baseCurrency: 'EUR',
    });
    const forecast = forecastCash({
      openingBalanceMinor: opening,
      monthlyNetFlowsMinor: flows,
      currency: 'EUR',
    });
    const brief = buildFinanceBrief({
      title: 'Weekly finance and operations brief',
      period: '2026-01',
      asOf: '2026-01-31T00:00:00Z',
      reconciliation,
      forecast,
    });

    const ledgerTotal = brief.figures.find((figure) => figure.id === 'ledger_total');
    expect(ledgerTotal?.valueMinor).toBe(-2_500);
    expect(ledgerTotal?.sourceRowRefs).toEqual(['L1', 'L2', 'L3']);
    expect(brief.sourceRowRefs).toEqual(['B1', 'B2', 'L1', 'L2', 'L3']);
    expect(brief.figures.find((figure) => figure.id === 'forecast_lowest_balance')?.valueMinor).toBe(
      -20_000,
    );
  });
});
