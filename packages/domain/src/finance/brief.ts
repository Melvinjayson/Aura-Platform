import type { ForecastResult } from './forecast.js';
import type { ReconciliationResult } from './reconcile.js';

export interface BriefFigure {
  id: string;
  label: string;
  valueMinor: number;
  currency: string;
  /** Row ids from the source CSVs, so every number can be traced back. */
  sourceRowRefs: string[];
}

export interface FinanceBrief {
  title: string;
  period: string;
  asOf: string;
  currency: string;
  figures: BriefFigure[];
  exceptions: ReconciliationResult['exceptions'];
  sourceRowRefs: string[];
}

export interface BuildFinanceBriefParams {
  title: string;
  period: string;
  asOf: string;
  reconciliation: ReconciliationResult;
  forecast?: ForecastResult;
}

function union(...lists: Array<readonly string[]>): string[] {
  return Array.from(new Set(lists.flat())).sort();
}

/**
 * Assembles the brief from computed figures only. The generator has no model dependency and no
 * free-text arithmetic: if a number is in the brief, it came from a typed calculation with row
 * references attached.
 */
export function buildFinanceBrief(params: BuildFinanceBriefParams): FinanceBrief {
  const { reconciliation, forecast } = params;
  const currency = reconciliation.baseCurrency;

  const matchedLedgerRefs = reconciliation.matched.map((pair) => pair.ledgerId);
  const matchedBankRefs = reconciliation.matched.map((pair) => pair.bankId);
  const unmatchedLedgerRefs = reconciliation.unmatchedLedger.map((row) => row.id);
  const unmatchedBankRefs = reconciliation.unmatchedBank.map((row) => row.id);

  const ledgerTotal =
    reconciliation.summary.matchedAmountMinor +
    reconciliation.summary.unmatchedLedgerAmountMinor;

  const figures: BriefFigure[] = [
    {
      id: 'ledger_total',
      label: 'Ledger total',
      valueMinor: ledgerTotal,
      currency,
      sourceRowRefs: union(matchedLedgerRefs, unmatchedLedgerRefs),
    },
    {
      id: 'matched_total',
      label: 'Reconciled total',
      valueMinor: reconciliation.summary.matchedAmountMinor,
      currency,
      sourceRowRefs: union(matchedLedgerRefs, matchedBankRefs),
    },
    {
      id: 'unmatched_ledger_total',
      label: 'Unmatched ledger total',
      valueMinor: reconciliation.summary.unmatchedLedgerAmountMinor,
      currency,
      sourceRowRefs: unmatchedLedgerRefs,
    },
    {
      id: 'unmatched_bank_total',
      label: 'Unmatched bank total',
      valueMinor: reconciliation.summary.unmatchedBankAmountMinor,
      currency,
      sourceRowRefs: unmatchedBankRefs,
    },
  ];

  if (forecast) {
    figures.push(
      {
        id: 'forecast_end_balance',
        label: 'Forecast closing balance',
        valueMinor: forecast.endBalanceMinor,
        currency: forecast.currency,
        sourceRowRefs: [],
      },
      {
        id: 'forecast_lowest_balance',
        label: 'Forecast lowest balance',
        valueMinor: forecast.lowest.closingBalanceMinor,
        currency: forecast.currency,
        sourceRowRefs: [],
      },
    );
  }

  const sourceRowRefs = union(
    matchedLedgerRefs,
    matchedBankRefs,
    unmatchedLedgerRefs,
    unmatchedBankRefs,
  );

  return {
    title: params.title,
    period: params.period,
    asOf: params.asOf,
    currency,
    figures,
    exceptions: reconciliation.exceptions,
    sourceRowRefs,
  };
}
