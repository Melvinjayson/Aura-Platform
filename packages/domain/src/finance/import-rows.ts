import { parseCsvRecords } from './csv.js';
import {
  CurrencySpec,
  MoneyError,
  parseDecimalToMinor,
  resolveCurrency,
} from './money.js';

export interface ImportedRow {
  id: string;
  /** ISO date (YYYY-MM-DD, UTC). */
  date: string;
  description: string;
  /** Integer minor units in the row's own currency. */
  amountMinor: number;
  currency: string;
  /** 1-based CSV line, for row-level provenance in a brief. */
  sourceLine: number;
}

export interface ImportColumns {
  id: string;
  date: string;
  description: string;
  amount: string;
  currency?: string;
}

export interface ImportOptions {
  columns: ImportColumns;
  /** Used when the file has no currency column. */
  currency?: string;
  currencies?: readonly CurrencySpec[];
}

export interface RejectedRow {
  sourceLine: number;
  id: string | null;
  reason: string;
}

export interface ImportResult {
  rows: ImportedRow[];
  rejected: RejectedRow[];
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isIsoDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

/**
 * Maps a ledger/bank CSV into typed rows. Bad rows are reported with their line number instead of
 * being dropped silently: an unreconciled payment the customer cannot see is the exact failure the
 * brief is supposed to expose.
 */
export function importRows(csvText: string, options: ImportOptions): ImportResult {
  const records = parseCsvRecords(csvText);
  const rows: ImportedRow[] = [];
  const rejected: RejectedRow[] = [];
  const seen = new Set<string>();

  records.forEach((record, index) => {
    const sourceLine = index + 2;
    if (Object.values(record).every((value) => value.length === 0)) return;

    const id = record[options.columns.id] ?? '';
    if (id.length === 0 || id.length > 128) {
      rejected.push({ sourceLine, id: id || null, reason: 'invalid_id' });
      return;
    }
    if (seen.has(id)) {
      rejected.push({ sourceLine, id, reason: 'duplicate_id' });
      return;
    }

    const date = record[options.columns.date] ?? '';
    if (!isIsoDate(date)) {
      rejected.push({ sourceLine, id, reason: 'invalid_date' });
      return;
    }

    const currency = (
      options.columns.currency ? (record[options.columns.currency] ?? '') : (options.currency ?? '')
    ).toUpperCase();
    try {
      resolveCurrency(currency, options.currencies);
    } catch (err) {
      rejected.push({
        sourceLine,
        id,
        reason: err instanceof MoneyError ? err.message : 'invalid_currency',
      });
      return;
    }

    let amountMinor: number;
    try {
      amountMinor = parseDecimalToMinor(
        record[options.columns.amount] ?? '',
        currency,
        options.currencies,
      );
    } catch (err) {
      rejected.push({
        sourceLine,
        id,
        reason: err instanceof MoneyError ? err.message : 'invalid_amount',
      });
      return;
    }

    seen.add(id);
    rows.push({
      id,
      date,
      description: record[options.columns.description] ?? '',
      amountMinor,
      currency,
      sourceLine,
    });
  });

  return { rows, rejected };
}
