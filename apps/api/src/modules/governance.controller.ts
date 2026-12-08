import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ContextQueryRequestSchema,
  SignoffRequestSchema,
  ValueAmendmentInputSchema,
  type TenantScope,
} from '@aura/contracts';
import { assess, createValueAmendment, signoffStatement } from '@aura/domain';
import { CurrentScope, TenantScopeGuard } from '../auth/tenant-scope.guard.js';
import { PlatformServices } from '../core/platform-services.js';

@Controller('v1')
export class GovernanceController {
  constructor(private readonly services: PlatformServices) {}

  @Get('health')
  async health() {
    const engines = this.services.runtimes.listEngines();
    return {
      ok: true,
      storage: this.services.storageMode,
      engines,
      authMode: (process.env.AURA_API_TOKEN ?? '').trim().length > 0 ? 'token' : 'header',
    };
  }

  @Get('evidence/runs')
  @UseGuards(TenantScopeGuard)
  async listRuns(@CurrentScope() scope: TenantScope) {
    return await this.services.evidence.listRuns(scope);
  }

  @Post('evidence/runs/:runId/value')
  @UseGuards(TenantScopeGuard)
  async amendValue(
    @CurrentScope() scope: TenantScope,
    @Param('runId') runId: string,
    @Body() rawBody: unknown,
  ) {
    const parsed = ValueAmendmentInputSchema.safeParse(rawBody);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());

    const { run, amendments } = await this.services.evidence.getRunWithAmendmentsAndSignoffs(
      scope,
      runId,
    );
    if (!run) throw new NotFoundException('Evidence run not found');

    const amendment = createValueAmendment({
      runRecordId: runId,
      sessionId: String(run.session_id ?? ''),
      existingAmendments: amendments,
      input: parsed.data,
    });
    await this.services.evidence.appendRecord(scope, amendment);
    return amendment;
  }

  @Get('foundry/runs/:runId/assess')
  @UseGuards(TenantScopeGuard)
  async assessRun(@CurrentScope() scope: TenantScope, @Param('runId') runId: string) {
    const { run, amendments, signoffs } =
      await this.services.evidence.getRunWithAmendmentsAndSignoffs(scope, runId);
    if (!run) throw new NotFoundException('Evidence run not found');
    return assess(run, amendments, signoffs);
  }

  @Post('foundry/runs/:runId/signoff')
  @UseGuards(TenantScopeGuard)
  async signoffRun(
    @CurrentScope() scope: TenantScope,
    @Param('runId') runId: string,
    @Body() rawBody: unknown,
  ) {
    const parsed = SignoffRequestSchema.safeParse(rawBody);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());

    const { run, amendments } = await this.services.evidence.getRunWithAmendmentsAndSignoffs(
      scope,
      runId,
    );
    if (!run) throw new NotFoundException('Evidence run not found');

    const statement = signoffStatement(run, amendments, {
      verdict: parsed.data.verdict,
      reviewer: scope.userId,
      minutes: parsed.data.minutes,
      note: parsed.data.note,
    });
    await this.services.evidence.appendRecord(scope, statement);
    return statement;
  }

  @Post('semantic/context')
  @UseGuards(TenantScopeGuard)
  async querySemanticContext(
    @CurrentScope() scope: TenantScope,
    @Body() rawBody: unknown,
  ) {
    const parsed = ContextQueryRequestSchema.safeParse(rawBody);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    if (!this.services.dataFoundry) {
      throw new BadRequestException('DataFoundry service is not configured (fail-closed)');
    }
    return await this.services.dataFoundry.queryContext({
      ...parsed.data,
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
    });
  }
}
