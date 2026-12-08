import { BadRequestException, Body, Controller, Post, UseGuards } from '@nestjs/common';
import type { TenantScope } from '@aura/contracts';
import {
  buildFinanceBrief,
  forecastCash,
  importRows,
  reconcile,
  type ImportColumns,
} from '@aura/domain';
import { CurrentScope, TenantScopeGuard } from '../auth/tenant-scope.guard.js';

const MAX_CSV_BYTES = 2 * 1024 * 1024;
const MAX_ROWS = 20_000;

interface ReconcileBody {
  baseCurrency?: unknown;
  ledgerCsv?: unknown;
  bankCsv?: unknown;
  ledgerColumns?: unknown;
  bankColumns?: unknown;
  currency?: unknown;
  dateToleranceDays?: unknown;
  amountToleranceMinor?: unknown;
  fxRates?: unknown;
  includeBrief?: unknown;
  title?: unknown;
  period?: unknown;
  asOf?: unknown;
  openingBalanceMinor?: unknown;
  monthlyNetFlowsMinor?: unknown;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new BadRequestException(`${field} is required`);
  }
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new BadRequestException(`${field} must be a string`);
  return value;
}

function optionalInteger(
  value: unknown,
  field: string,
  min = Number.MIN_SAFE_INTEGER,
): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || (value as number) < min) {
    throw new BadRequestException(`${field} must be an integer >= ${min}`);
  }
  return value as number;
}

function columns(value: unknown): ImportColumns {
  const input = (value ?? {}) as Record<string, unknown>;
  const currency = optionalString(input.currency, 'columns.currency');
  return {
    id: optionalString(input.id, 'columns.id') ?? 'id',
    date: optionalString(input.date, 'columns.date') ?? 'date',
    description: optionalString(input.description, 'columns.description') ?? 'description',
    amount: optionalString(input.amount, 'columns.amount') ?? 'amount',
    ...(currency ? { currency } : {}),
  };
}

function fxRates(value: unknown): Record<string, number> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('fxRates must be an object of currency to rate');
  }
  const rates: Record<string, number> = {};
  for (const [code, rate] of Object.entries(value as Record<string, unknown>)) {
    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
      throw new BadRequestException(`fxRates.${code} must be a positive number`);
    }
    rates[code] = rate;
  }
  return rates;
}

/**
 * Deterministic finance endpoints. No model is called here: the numbers are computed, not generated,
 * which is what makes the brief reproducible and the evidence meaningful.
 */
@Controller('v1/finance')
@UseGuards(TenantScopeGuard)
export class FinanceController {
  @Post('reconcile')
  reconcile(@CurrentScope() _scope: TenantScope, @Body() rawBody: unknown) {
    const body = (rawBody ?? {}) as ReconcileBody;
    const baseCurrency = requireString(body.baseCurrency, 'baseCurrency').toUpperCase();
    const ledgerCsv = requireString(body.ledgerCsv, 'ledgerCsv');
    const bankCsv = requireString(body.bankCsv, 'bankCsv');

    if (Buffer.byteLength(ledgerCsv) > MAX_CSV_BYTES || Buffer.byteLength(bankCsv) > MAX_CSV_BYTES) {
      throw new BadRequestException('CSV input exceeds 2 MiB');
    }

    const fallbackCurrency = optionalString(body.currency, 'currency')?.toUpperCase() ?? baseCurrency;
    const ledger = importRows(ledgerCsv, {
      columns: columns(body.ledgerColumns),
      currency: fallbackCurrency,
    });
    const bank = importRows(bankCsv, {
      columns: columns(body.bankColumns),
      currency: fallbackCurrency,
    });

    if (ledger.rows.length > MAX_ROWS || bank.rows.length > MAX_ROWS) {
      throw new BadRequestException('Too many rows');
    }
    if (ledger.rows.length === 0 || bank.rows.length === 0) {
      throw new BadRequestException({
        message: 'No valid rows to reconcile',
        ledgerRejected: ledger.rejected,
        bankRejected: bank.rejected,
      });
    }

    const result = reconcile({
      ledger: ledger.rows,
      bank: bank.rows,
      baseCurrency,
      dateToleranceDays: optionalInteger(body.dateToleranceDays, 'dateToleranceDays', 0),
      amountToleranceMinor: optionalInteger(body.amountToleranceMinor, 'amountToleranceMinor', 0),
      fxRates: fxRates(body.fxRates),
    });

    if (body.includeBrief !== true) {
      return { reconciliation: result, rejected: { ledger: ledger.rejected, bank: bank.rejected } };
    }

    const openingBalanceMinor = optionalInteger(body.openingBalanceMinor, 'openingBalanceMinor');
    const flows = body.monthlyNetFlowsMinor;
    let forecast;
    if (openingBalanceMinor !== undefined || flows !== undefined) {
      if (openingBalanceMinor === undefined || !Array.isArray(flows)) {
        throw new BadRequestException(
          'openingBalanceMinor and monthlyNetFlowsMinor are required together',
        );
      }
      if (flows.length === 0 || flows.length > 60 || !flows.every((flow) => Number.isInteger(flow))) {
        throw new BadRequestException('monthlyNetFlowsMinor must be 1–60 integer minor units');
      }
      forecast = forecastCash({
        openingBalanceMinor,
        monthlyNetFlowsMinor: flows as number[],
        currency: baseCurrency,
      });
    }

    return {
      reconciliation: result,
      rejected: { ledger: ledger.rejected, bank: bank.rejected },
      brief: buildFinanceBrief({
        title: optionalString(body.title, 'title') ?? 'Finance and operations brief',
        period: optionalString(body.period, 'period') ?? 'current',
        asOf: optionalString(body.asOf, 'asOf') ?? new Date().toISOString(),
        reconciliation: result,
        forecast,
      }),
    };
  }
}
