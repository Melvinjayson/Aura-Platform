import { createHash, randomUUID } from 'node:crypto';
import { buildFinanceBrief, type FinanceBrief } from './brief.js';
import { importRows, type ImportColumns, type RejectedRow } from './import-rows.js';
import { reconcile, type ReconciliationResult } from './reconcile.js';
import { forecastCash, type ForecastInput, type ForecastResult } from './forecast.js';

/**
 * Auditable record of a deterministic finance run.
 *
 * The record is written to the same append-only evidence ledger as agent runs, under its own
 * versioned schema: there is one ledger authority, not a second database that can disagree with it.
 * `brief_id` is derived from the input fingerprint, so the same inputs cannot create two briefs,
 * while a changed byte in a CSV necessarily changes the id.
 */

export const FINANCE_BRIEF_SCHEMA = 'aura.finance.brief.v1';
export const FINANCE_APPROVAL_SCHEMA = 'aura.finance.approval.v1';
export const FINANCE_CALCULATION_VERSION = 'aura.finance/1.0.0';
export const FINANCE_PLUGIN_NAME = 'aura-finance';
export const FINANCE_PLUGIN_VERSION = '0.1.0';

export type FinanceDecision = 'approved' | 'rejected' | 'needs_more';

export interface FinanceBriefRecord {
  schema: typeof FINANCE_BRIEF_SCHEMA;
  brief_id: string;
  tenant_id: string;
  workspace_id: string;
  /** SHA-256 over the canonical input envelope; equal inputs produce equal fingerprints. */
  fingerprint: string;
  calculation_version: string;
  source: {
    ledger_sha256: string;
    bank_sha256: string;
    ledger_rows: number;
    bank_rows: number;
    ledger_rejected: number;
    bank_rejected: number;
    columns: { ledger: ImportColumns; bank: ImportColumns };
    currency: string;
    date_tolerance_days: number;
    amount_tolerance_minor: number;
    fx_rates: Record<string, number>;
  };
  forecast_inputs: ForecastInput | null;
  brief: FinanceBrief;
  reconciliation: ReconciliationResult;
  created_by: string;
  created_at: string;
  provenance: {
    source: 'deterministic_engine';
    plugin: typeof FINANCE_PLUGIN_NAME;
    plugin_version: string;
  };
}

export interface FinanceApprovalRecord {
  schema: typeof FINANCE_APPROVAL_SCHEMA;
  approval_id: string;
  brief_id: string;
  tenant_id: string;
  workspace_id: string;
  decision: FinanceDecision;
  actor: string;
  note: string;
  /** 0-based position in the approval chain. */
  sequence: number;
  /** Digest of the brief record as approved/rejected. */
  brief_digest: string;
  prev_approval_digest: string | null;
  /** Hash over this approval plus the previous link; verifying the chain detects edits/reordering. */
  chain_digest: string;
  recorded_at: string;
}

export interface FinanceForecastInput {
  openingBalanceMinor: number;
  monthlyNetFlowsMinor: number[];
}

export interface CreateFinanceBriefParams {
  tenantId: string;
  workspaceId: string;
  createdBy: string;
  baseCurrency: string;
  ledgerCsv: string;
  bankCsv: string;
  ledgerColumns?: Partial<ImportColumns>;
  bankColumns?: Partial<ImportColumns>;
  currency?: string;
  dateToleranceDays?: number;
  amountToleranceMinor?: number;
  fxRates?: Record<string, number>;
  forecast?: FinanceForecastInput;
  title?: string;
  period?: string;
  asOf?: string;
}

export interface FinanceBriefBuildResult {
  record: FinanceBriefRecord;
  rejected: { ledger: RejectedRow[]; bank: RejectedRow[] };
}

/** Deterministic JSON: sorted object keys, so a digest never depends on insertion order. */
export function canonicalJson(value: unknown): string {
  const encode = (input: unknown): string => {
    if (input === null || typeof input === 'boolean' || typeof input === 'string') {
      return JSON.stringify(input);
    }
    if (typeof input === 'number') {
      if (!Number.isFinite(input)) throw new Error('Cannot canonicalise a non-finite number');
      return JSON.stringify(input);
    }
    if (Array.isArray(input)) {
      return `[${input.map(encode).join(',')}]`;
    }
    if (typeof input === 'object') {
      const entries = Object.entries(input as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${encode(item)}`).join(',')}}`;
    }
    throw new Error(`Cannot canonicalise ${typeof input}`);
  };
  return encode(value);
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function digestRecord(record: unknown): string {
  return sha256Hex(canonicalJson(record));
}

function normaliseCsv(csv: string): string {
  const withoutBom = csv.charCodeAt(0) === 0xfeff ? csv.slice(1) : csv;
  return withoutBom.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function sortRates(rates: Record<string, number> | undefined): Record<string, number> {
  return Object.fromEntries(
    Object.entries(rates ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

function fullColumns(partial: Partial<ImportColumns> | undefined): ImportColumns {
  return {
    id: partial?.id ?? 'id',
    date: partial?.date ?? 'date',
    description: partial?.description ?? 'description',
    amount: partial?.amount ?? 'amount',
    ...(partial?.currency ? { currency: partial.currency } : {}),
  };
}

export function computeFinanceFingerprint(
  params: Pick<
    CreateFinanceBriefParams,
    | 'baseCurrency'
    | 'ledgerCsv'
    | 'bankCsv'
    | 'ledgerColumns'
    | 'bankColumns'
    | 'currency'
    | 'dateToleranceDays'
    | 'amountToleranceMinor'
    | 'fxRates'
    | 'forecast'
  >,
): string {
  return digestRecord({
    currency: params.baseCurrency.toUpperCase(),
    ledger_sha256: sha256Hex(normaliseCsv(params.ledgerCsv)),
    bank_sha256: sha256Hex(normaliseCsv(params.bankCsv)),
    ledger_columns: fullColumns(params.ledgerColumns),
    bank_columns: fullColumns(params.bankColumns),
    default_currency: (params.currency ?? params.baseCurrency).toUpperCase(),
    date_tolerance_days: params.dateToleranceDays ?? 3,
    amount_tolerance_minor: params.amountToleranceMinor ?? 0,
    fx_rates: sortRates(params.fxRates),
    forecast: params.forecast
      ? {
          opening_balance_minor: params.forecast.openingBalanceMinor,
          monthly_net_flows_minor: params.forecast.monthlyNetFlowsMinor,
        }
      : null,
    calculation_version: FINANCE_CALCULATION_VERSION,
  });
}

/**
 * Runs the deterministic pipeline and returns the exact record that will be written to the ledger.
 * No model, clock or random value influences the numbers; only `created_at` is time-dependent.
 */
export function createFinanceBriefRecord(params: CreateFinanceBriefParams): FinanceBriefBuildResult {
  const fingerprint = computeFinanceFingerprint(params);
  const baseCurrency = params.baseCurrency.toUpperCase();
  const fallbackCurrency = (params.currency ?? params.baseCurrency).toUpperCase();
  const ledgerColumns = fullColumns(params.ledgerColumns);
  const bankColumns = fullColumns(params.bankColumns);

  const ledger = importRows(params.ledgerCsv, {
    columns: ledgerColumns,
    currency: fallbackCurrency,
  });
  const bank = importRows(params.bankCsv, {
    columns: bankColumns,
    currency: fallbackCurrency,
  });
  if (ledger.rows.length === 0 || bank.rows.length === 0) {
    throw new Error('No valid rows to reconcile');
  }

  const reconciliation = reconcile({
    ledger: ledger.rows,
    bank: bank.rows,
    baseCurrency,
    dateToleranceDays: params.dateToleranceDays,
    amountToleranceMinor: params.amountToleranceMinor,
    fxRates: params.fxRates,
  });

  let forecast: ForecastResult | undefined;
  if (params.forecast) {
    forecast = forecastCash({
      openingBalanceMinor: params.forecast.openingBalanceMinor,
      monthlyNetFlowsMinor: params.forecast.monthlyNetFlowsMinor,
      currency: baseCurrency,
    });
  }

  const brief = buildFinanceBrief({
    title: params.title ?? 'Finance and operations brief',
    period: params.period ?? 'current',
    asOf: params.asOf ?? new Date().toISOString(),
    reconciliation,
    forecast,
  });

  const record: FinanceBriefRecord = {
    schema: FINANCE_BRIEF_SCHEMA,
    brief_id: fingerprint,
    tenant_id: params.tenantId,
    workspace_id: params.workspaceId,
    fingerprint,
    calculation_version: FINANCE_CALCULATION_VERSION,
    source: {
      ledger_sha256: sha256Hex(normaliseCsv(params.ledgerCsv)),
      bank_sha256: sha256Hex(normaliseCsv(params.bankCsv)),
      ledger_rows: ledger.rows.length,
      bank_rows: bank.rows.length,
      ledger_rejected: ledger.rejected.length,
      bank_rejected: bank.rejected.length,
      columns: { ledger: ledgerColumns, bank: bankColumns },
      currency: baseCurrency,
      date_tolerance_days: reconciliation.dateToleranceDays,
      amount_tolerance_minor: reconciliation.amountToleranceMinor,
      fx_rates: sortRates(params.fxRates),
    },
    forecast_inputs: params.forecast
      ? {
          openingBalanceMinor: params.forecast.openingBalanceMinor,
          monthlyNetFlowsMinor: [...params.forecast.monthlyNetFlowsMinor],
          currency: baseCurrency,
        }
      : null,
    brief,
    reconciliation,
    created_by: params.createdBy,
    created_at: new Date().toISOString(),
    provenance: {
      source: 'deterministic_engine',
      plugin: FINANCE_PLUGIN_NAME,
      plugin_version: FINANCE_PLUGIN_VERSION,
    },
  };

  return { record, rejected: { ledger: ledger.rejected, bank: bank.rejected } };
}

export function createFinanceApprovalRecord(params: {
  brief: FinanceBriefRecord;
  priorApprovals: readonly FinanceApprovalRecord[];
  decision: FinanceDecision;
  actor: string;
  note?: string;
}): FinanceApprovalRecord {
  const approvalId = randomUUID().replace(/-/g, '');
  const recordedAt = new Date().toISOString();
  const briefDigest = digestRecord(params.brief);
  const previous = params.priorApprovals[params.priorApprovals.length - 1] ?? null;

  const body: Omit<FinanceApprovalRecord, 'chain_digest'> = {
    schema: FINANCE_APPROVAL_SCHEMA,
    approval_id: approvalId,
    brief_id: params.brief.brief_id,
    tenant_id: params.brief.tenant_id,
    workspace_id: params.brief.workspace_id,
    decision: params.decision,
    actor: params.actor,
    note: params.note ?? '',
    sequence: params.priorApprovals.length,
    brief_digest: briefDigest,
    prev_approval_digest: previous?.chain_digest ?? null,
    recorded_at: recordedAt,
  };

  return { ...body, chain_digest: digestRecord(body) };
}

export interface ApprovalChainCheck {
  valid: boolean;
  reasons: string[];
}

/** Recomputes every link, so a mutated or reordered approval record is detected. */
export function verifyApprovalChain(
  brief: FinanceBriefRecord,
  approvals: readonly FinanceApprovalRecord[],
): ApprovalChainCheck {
  const reasons: string[] = [];
  const briefDigest = digestRecord(brief);
  let previous: string | null = null;

  approvals.forEach((approval, index) => {
    if (approval.brief_id !== brief.brief_id) reasons.push(`approval ${index}: brief id mismatch`);
    if (approval.sequence !== index) reasons.push(`approval ${index}: sequence mismatch`);
    if (approval.brief_digest !== briefDigest) reasons.push(`approval ${index}: brief digest mismatch`);
    if (approval.prev_approval_digest !== previous) reasons.push(`approval ${index}: chain link mismatch`);
    const { chain_digest: recorded, ...body } = approval;
    if (digestRecord(body) !== recorded) reasons.push(`approval ${index}: approval digest mismatch`);
    previous = approval.chain_digest;
  });

  return { valid: reasons.length === 0, reasons };
}

export function isFinanceBriefRecord(value: unknown): value is FinanceBriefRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return record.schema === FINANCE_BRIEF_SCHEMA && typeof record.brief_id === 'string';
}

export function isFinanceApprovalRecord(value: unknown): value is FinanceApprovalRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return record.schema === FINANCE_APPROVAL_SCHEMA && typeof record.brief_id === 'string';
}
