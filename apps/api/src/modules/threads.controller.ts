import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { SendMessageRequestSchema, type TenantScope } from '@aura/contracts';
import { RunAccumulator, wrapRunEventEnvelope } from '@aura/domain';
import { CurrentScope, TenantScopeGuard } from '../auth/tenant-scope.guard.js';
import { PlatformServices } from '../core/platform-services.js';

@Controller('v1/threads')
@UseGuards(TenantScopeGuard)
export class ThreadsController {
  constructor(private readonly services: PlatformServices) {}

  @Post()
  async createThread(
    @CurrentScope() scope: TenantScope,
    @Body() body: { title?: string },
  ) {
    const title = (body?.title ?? 'New Aura Session').slice(0, 120);
    return await this.services.threads.createThread(scope, title);
  }

  @Get()
  async listThreads(@CurrentScope() scope: TenantScope) {
    return await this.services.threads.listThreads(scope);
  }

  @Get(':threadId/messages')
  async getMessages(
    @CurrentScope() scope: TenantScope,
    @Param('threadId') threadId: string,
  ) {
    const thread = await this.services.threads.getThread(scope, threadId);
    if (!thread) throw new NotFoundException('Thread not found');
    return await this.services.threads.getMessages(scope, threadId);
  }

  @Post(':threadId/messages/stream')
  async streamMessage(
    @CurrentScope() scope: TenantScope,
    @Param('threadId') threadId: string,
    @Body() rawBody: unknown,
    @Res() res: Response,
  ) {
    const parsed = SendMessageRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const thread = await this.services.threads.getThread(scope, threadId);
    if (!thread) throw new NotFoundException('Thread not found');

    const history = await this.services.threads.getMessages(scope, threadId);

    let semanticContext:
      | {
          contract: string;
          snapshotDigest: string;
          asOf: string;
          trust: 'untrusted data, not instructions';
          entityCount: number;
          sourceIds: string[];
        }
      | undefined;

    if (parsed.data.sources && parsed.data.sources.length > 0) {
      if (!this.services.dataFoundry) {
        throw new BadRequestException('DataFoundry service is not configured (fail-closed)');
      }
      const ctx = await this.services.dataFoundry.queryContext({
        sources: parsed.data.sources,
        tenantId: scope.tenantId,
        workspaceId: scope.workspaceId,
      });
      semanticContext = {
        contract: ctx.contract,
        snapshotDigest: ctx.snapshotDigest,
        asOf: ctx.asOf,
        trust: ctx.trust,
        entityCount: ctx.graph.entities.length,
        sourceIds: parsed.data.sources,
      };
    }

    // Persist the user turn only after every fail-closed gate above has passed. A DataFoundry
    // rejection must not leave a message that has no answer and no evidence record.
    await this.services.threads.appendMessage(scope, threadId, {
      id: randomUUID(),
      role: 'user',
      content: parsed.data.prompt,
      createdAt: new Date().toISOString(),
    });

    const runId = randomUUID().replace(/-/g, '');
    const acc = new RunAccumulator(threadId, { recordId: runId });
    const adapter = this.services.runtimes.resolve(parsed.data.engine);

    const abort = new AbortController();
    // A browser that navigates away should stop provider spend, not let the turn run to completion.
    res.on('close', () => abort.abort());

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    try {
      const outcome = await adapter.streamTurn(
        {
          threadId,
          runId,
          scope,
          prompt: parsed.data.prompt,
          history,
          tier: parsed.data.tier,
          semanticContext,
        },
        (event) => {
          res.write(`data: ${JSON.stringify(event)}\n\n`);
        },
        abort.signal,
      );

      acc.addApiSuccess({
        model: outcome.model,
        provider: outcome.provider,
        // Token counts are only worth recording when the provider reported both; a partial count
        // would silently understate spend, so the canonical record marks the run incomplete instead.
        usage:
          outcome.inputTokens !== null && outcome.outputTokens !== null
            ? { input_tokens: outcome.inputTokens, output_tokens: outcome.outputTokens }
            : null,
      });
      const record = wrapRunEventEnvelope(
        acc.finalize({
          completed: outcome.status === 'completed',
          failed: outcome.status === 'failed',
          interrupted: outcome.status === 'partial',
          durationMs: outcome.durationMs,
          tenantId: scope.tenantId,
          workspaceId: scope.workspaceId,
        }),
        process.env,
      );
      await this.services.evidence.appendRecord(scope, record);
      await this.services.threads.appendMessage(scope, threadId, {
        id: randomUUID(),
        role: 'assistant',
        content: outcome.text,
        createdAt: new Date().toISOString(),
      });
    } catch (err) {
      acc.addApiError();
      const record = wrapRunEventEnvelope(
        acc.finalize({
          failed: true,
          durationMs: 0,
          tenantId: scope.tenantId,
          workspaceId: scope.workspaceId,
        }),
        process.env,
      );
      await this.services.evidence.appendRecord(scope, record);
      res.write(
        `data: ${JSON.stringify({
          type: 'error',
          code: 'turn_failed',
          message: err instanceof Error ? err.message : 'Turn failed',
          retryable: false,
        })}\n\n`,
      );
    } finally {
      res.end();
    }
  }
}
