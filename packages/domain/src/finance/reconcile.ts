import type { ImportedRow } from './import-rows.js';
import { resolveCurrency, sumMinor } from './money.js';

export type ReconciliationExceptionCode =
  | 'unmatched_ledger'
  | 'unmatched_bank'
  | 'missing_fx'
  | 'duplicate_candidate';

export interface ReconciliationException {
  code: ReconciliationExceptionCode;
  rowIds: string[];
  detail: string;
}

export interface MatchedPair {
  ledgerId: string;
  bankId: string;
  currency: string;
  ledgerAmountMinor: number;
  bankAmountMinor: number;
  /** Ledger amount converted to the base currency. */
  baseAmountMinor: number;
  dateDeltaDays: number;
  exact: boolean;
  sourceLines: { ledger: number; bank: number };
}

export interface ReconcileOptions {
  ledger: readonly ImportedRow[];
  bank: readonly ImportedRow[];
  baseCurrency: string;
  /** Allowed difference in posting dates. Defaults to 3 days. */
  dateToleranceDays?: number;
  /** Allowed difference in amounts, in minor units. Defaults to 0. */
  amountToleranceMinor?: number;
  /** Units of base currency per one unit of the foreign currency. */
  fxRates?: Readonly<Record<string, number>>;
}

export interface ReconciliationResult {
  baseCurrency: string;
  dateToleranceDays: number;
  amountToleranceMinor: number;
  matched: MatchedPair[];
  unmatchedLedger: ImportedRow[];
  unmatchedBank: ImportedRow[];
  exceptions: ReconciliationException[];
  summary: {
    ledgerCount: number;
    bankCount: number;
    matchedCount: number;
    matchedAmountMinor: number;
    unmatchedLedgerAmountMinor: number;
    unmatchedBankAmountMinor: number;
  };
}

const DAY_MS = 86_400_000;

function daysBetween(a: string, b: string): number {
  return Math.abs((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS);
}

function convertToBase(
  row: ImportedRow,
  baseCurrency: string,
  fxRates: Readonly<Record<string, number>>,
): { baseAmountMinor: number; missingFx: boolean } {
  if (row.currency === baseCurrency) return { baseAmountMinor: row.amountMinor, missingFx: false };
  const rate = fxRates[row.currency];
  if (rate === undefined || !Number.isFinite(rate) || rate <= 0) {
    return { baseAmountMinor: 0, missingFx: true };
  }
  const converted = row.amountMinor * rate;
  const rounded = Math.sign(converted) * Math.round(Math.abs(converted));
  return { baseAmountMinor: rounded, missingFx: false };
}

function duplicateKey(row: ImportedRow): string {
  return `${row.currency}|${row.amountMinor}|${row.date}|${row.description.trim().toLowerCase()}`;
}

/**
 * Deterministic reconciliation: same inputs always produce the same pairs, regardless of row order.
 * Matching is amount-first, then date distance, then id, so a shuffled bank export cannot change
 * the result. Anything that cannot be reconciled becomes an explicit exception, never a silent
 * omission.
 */
export function reconcile(options: ReconcileOptions): ReconciliationResult {
  const baseCurrency = resolveCurrency(options.baseCurrency).code;
  const dateToleranceDays = options.dateToleranceDays ?? 3;
  const amountToleranceMinor = options.amountToleranceMinor ?? 0;
  const fxRates = options.fxRates ?? {};

  if (!Number.isInteger(dateToleranceDays) || dateToleranceDays < 0) {
    throw new Error('dateToleranceDays must be a non-negative integer');
  }
  if (!Number.isInteger(amountToleranceMinor) || amountToleranceMinor < 0) {
    throw new Error('amountToleranceMinor must be a non-negative integer');
  }

  const ledgerBase = options.ledger.map((row) => ({
    row,
    ...convertToBase(row, baseCurrency, fxRates),
  }));
  const bankBase = options.bank.map((row) => ({
    row,
    ...convertToBase(row, baseCurrency, fxRates),
  }));

  const exceptions: ReconciliationException[] = [];
  for (const entry of [...ledgerBase, ...bankBase]) {
    if (entry.missingFx) {
      exceptions.push({
        code: 'missing_fx',
        rowIds: [entry.row.id],
        detail: `No ${entry.row.currency}/${baseCurrency} rate supplied`,
      });
    }
  }

  const usedBank = new Set<string>();
  const matched: MatchedPair[] = [];
  const unmatchedLedger: ImportedRow[] = [];

  for (const entry of ledgerBase) {
    if (entry.missingFx) {
      unmatchedLedger.push(entry.row);
      continue;
    }

    let best: { row: ImportedRow; baseAmountMinor: number; amountDelta: number; dateDelta: number } | null =
      null;

    for (const candidate of bankBase) {
      if (candidate.missingFx || usedBank.has(candidate.row.id)) continue;
      const amountDelta = Math.abs(entry.baseAmountMinor - candidate.baseAmountMinor);
      if (amountDelta > amountToleranceMinor) continue;
      const dateDelta = daysBetween(entry.row.date, candidate.row.date);
      if (dateDelta > dateToleranceDays) continue;

      if (
        best === null ||
        amountDelta < best.amountDelta ||
        (amountDelta === best.amountDelta &&
          (dateDelta < best.dateDelta ||
            (dateDelta === best.dateDelta && candidate.row.id < best.row.id)))
      ) {
        best = {
          row: candidate.row,
          baseAmountMinor: candidate.baseAmountMinor,
          amountDelta,
          dateDelta,
        };
      }
    }

    if (best === null) {
      unmatchedLedger.push(entry.row);
      continue;
    }

    usedBank.add(best.row.id);
    matched.push({
      ledgerId: entry.row.id,
      bankId: best.row.id,
      currency: entry.row.currency,
      ledgerAmountMinor: entry.row.amountMinor,
      bankAmountMinor: best.row.amountMinor,
      baseAmountMinor: entry.baseAmountMinor,
      dateDeltaDays: best.dateDelta,
      exact: best.amountDelta === 0 && best.dateDelta === 0,
      sourceLines: { ledger: entry.row.sourceLine, bank: best.row.sourceLine },
    });
  }

  const unmatchedBank = bankBase
    .filter((entry) => !usedBank.has(entry.row.id))
    .map((entry) => entry.row);

  for (const row of unmatchedLedger) {
    exceptions.push({
      code: 'unmatched_ledger',
      rowIds: [row.id],
      detail: `No bank line within ${dateToleranceDays} day(s) and ${amountToleranceMinor} minor unit(s)`,
    });
  }
  for (const row of unmatchedBank) {
    exceptions.push({
      code: 'unmatched_bank',
      rowIds: [row.id],
      detail: 'No ledger line matched this bank transaction',
    });
  }

  const byKey = new Map<string, ImportedRow[]>();
  for (const row of options.ledger) {
    const key = duplicateKey(row);
    const list = byKey.get(key) ?? [];
    list.push(row);
    byKey.set(key, list);
  }
  for (const group of byKey.values()) {
    if (group.length > 1) {
      exceptions.push({
        code: 'duplicate_candidate',
        rowIds: group.map((row) => row.id).sort(),
        detail: `${group.length} ledger rows share the same date, amount and description`,
      });
    }
  }

  exceptions.sort((a, b) => {
    const byCode = a.code.localeCompare(b.code);
    return byCode !== 0 ? byCode : a.rowIds.join(',').localeCompare(b.rowIds.join(','));
  });

  const matchedBase = matched.map((pair) => pair.baseAmountMinor);
  const unmatchedLedgerBase = unmatchedLedger.map(
    (row) => convertToBase(row, baseCurrency, fxRates).baseAmountMinor,
  );
  const unmatchedBankBase = unmatchedBank.map(
    (row) => convertToBase(row, baseCurrency, fxRates).baseAmountMinor,
  );

  return {
    baseCurrency,
    dateToleranceDays,
    amountToleranceMinor,
    matched,
    unmatchedLedger,
    unmatchedBank,
    exceptions,
    summary: {
      ledgerCount: options.ledger.length,
      bankCount: options.bank.length,
      matchedCount: matched.length,
      matchedAmountMinor: sumMinor(matchedBase),
      unmatchedLedgerAmountMinor: sumMinor(unmatchedLedgerBase),
      unmatchedBankAmountMinor: sumMinor(unmatchedBankBase),
    },
  };
}
