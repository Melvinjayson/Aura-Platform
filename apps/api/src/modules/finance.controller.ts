import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import type { TenantScope } from '@aura/contracts';
import {
  buildFinanceBrief,
  createFinanceApprovalRecord,
  createFinanceBriefRecord,
  forecastCash,
  importRows,
  reconcile,
  verifyApprovalChain,
  type FinanceDecision,
  type ImportColumns,
} from '@aura/domain';
import { CurrentScope, TenantScopeGuard } from '../auth/tenant-scope.guard.js';
import { PlatformServices } from '../core/platform-services.js';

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

function postgresCode(err: unknown): string | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string') return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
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
  constructor(private readonly services: PlatformServices) {}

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

  /**
   * Computes and persists an evidence-linked brief.
   *
   * `brief_id` is the input fingerprint, so replaying the same inputs returns the stored record
   * instead of writing a second ledger entry. Any edited byte in a source CSV changes the id.
   */
  @Post('briefs')
  async createBrief(@CurrentScope() scope: TenantScope, @Body() rawBody: unknown) {
    const body = (rawBody ?? {}) as ReconcileBody;
    const baseCurrency = requireString(body.baseCurrency, 'baseCurrency').toUpperCase();
    const ledgerCsv = requireString(body.ledgerCsv, 'ledgerCsv');
    const bankCsv = requireString(body.bankCsv, 'bankCsv');
    if (Buffer.byteLength(ledgerCsv) > MAX_CSV_BYTES || Buffer.byteLength(bankCsv) > MAX_CSV_BYTES) {
      throw new BadRequestException('CSV input exceeds 2 MiB');
    }

    const ledgerColumns = columns(body.ledgerColumns);
    const bankColumns = columns(body.bankColumns);
    const fallbackCurrency = optionalString(body.currency, 'currency')?.toUpperCase() ?? baseCurrency;
    const ledger = importRows(ledgerCsv, { columns: ledgerColumns, currency: fallbackCurrency });
    const bank = importRows(bankCsv, { columns: bankColumns, currency: fallbackCurrency });
    if (ledger.rows.length === 0 || bank.rows.length === 0) {
      throw new BadRequestException({
        message: 'No valid rows to reconcile',
        ledgerRejected: ledger.rejected,
        bankRejected: bank.rejected,
      });
    }
    if (ledger.rows.length > MAX_ROWS || bank.rows.length > MAX_ROWS) {
      throw new BadRequestException('Too many rows');
    }

    const openingBalanceMinor = optionalInteger(body.openingBalanceMinor, 'openingBalanceMinor');
    const flows = body.monthlyNetFlowsMinor;
    if (openingBalanceMinor !== undefined || flows !== undefined) {
      if (openingBalanceMinor === undefined || !Array.isArray(flows)) {
        throw new BadRequestException(
          'openingBalanceMinor and monthlyNetFlowsMinor are required together',
        );
      }
      if (flows.length === 0 || flows.length > 60 || !flows.every((flow) => Number.isInteger(flow))) {
        throw new BadRequestException('monthlyNetFlowsMinor must be 1–60 integer minor units');
      }
    }

    const built = createFinanceBriefRecord({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      createdBy: scope.userId,
      baseCurrency,
      ledgerCsv,
      bankCsv,
      ledgerColumns,
      bankColumns,
      currency: fallbackCurrency,
      dateToleranceDays: optionalInteger(body.dateToleranceDays, 'dateToleranceDays', 0),
      amountToleranceMinor: optionalInteger(body.amountToleranceMinor, 'amountToleranceMinor', 0),
      fxRates: fxRates(body.fxRates),
      title: optionalString(body.title, 'title') ?? 'Finance and operations brief',
      period: optionalString(body.period, 'period') ?? 'current',
      asOf: optionalString(body.asOf, 'asOf') ?? new Date().toISOString(),
      ...(openingBalanceMinor !== undefined && Array.isArray(flows)
        ? {
            forecast: {
              openingBalanceMinor,
              monthlyNetFlowsMinor: flows as number[],
            },
          }
        : {}),
    });

    const saved = await this.services.financeBriefs.saveBrief(scope, built.record);
    return {
      created: saved.created,
      brief: saved.record,
      rejected: { ledger: ledger.rejected, bank: bank.rejected },
    };
  }

  @Get('briefs')
  async listBriefs(@CurrentScope() scope: TenantScope) {
    return { briefs: await this.services.financeBriefs.listBriefs(scope, 20) };
  }

  @Get('briefs/:briefId')
  async getBrief(@CurrentScope() scope: TenantScope, @Param('briefId') briefId: string) {
    const brief = await this.services.financeBriefs.getBrief(scope, briefId);
    if (!brief) throw new NotFoundException('Finance brief not found');
    const approvals = await this.services.financeBriefs.listApprovals(scope, briefId);
    return { brief, approvals, chain: verifyApprovalChain(brief, approvals) };
  }

  @Post('briefs/:briefId/approvals')
  async recordApproval(
    @CurrentScope() scope: TenantScope,
    @Param('briefId') briefId: string,
    @Body() rawBody: unknown,
  ) {
    if (scope.role === 'viewer') {
      throw new ForbiddenException('Viewers cannot record approvals');
    }
    const body = (rawBody ?? {}) as { decision?: unknown; note?: unknown };
    const decision = body.decision;
    if (decision !== 'approved' && decision !== 'rejected' && decision !== 'needs_more') {
      throw new BadRequestException('decision must be approved, rejected or needs_more');
    }
    const note = optionalString(body.note, 'note') ?? '';
    if (note.length > 2000) throw new BadRequestException('note is too long');

    const brief = await this.services.financeBriefs.getBrief(scope, briefId);
    if (!brief) throw new NotFoundException('Finance brief not found');
    const prior = await this.services.financeBriefs.listApprovals(scope, briefId);

    const approval = createFinanceApprovalRecord({
      brief,
      priorApprovals: prior,
      decision: decision as FinanceDecision,
      actor: scope.userId,
      note,
    });
    try {
      await this.services.financeBriefs.appendApproval(scope, approval);
    } catch (err) {
      // The sequence index makes concurrent approvals fail instead of forking the chain.
      const code = postgresCode(err);
      if (code === '23505') {
        throw new BadRequestException('Approval was recorded concurrently; reload and retry');
      }
      throw err;
    }

    const approvals = [...prior, approval];
    return { approval, approvals, chain: verifyApprovalChain(brief, approvals) };
  }
}
