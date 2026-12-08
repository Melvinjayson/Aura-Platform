import { randomUUID } from 'node:crypto';
import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { AgentTurnRequest, ChatMessage, RuntimeEngineId, TenantScope } from '@aura/contracts';
import {
  AgentRuntimeRegistry,
  assertTenantScope,
  evaluateRoute,
  extractEvidenceRunId,
  findModelPrice,
  MODEL_PROVIDERS,
  type EvidenceRepository,
  type FinanceBriefRepository,
  type IdentityRepository,
  type ModelProvider,
  type ModelRouteTarget,
  type ThreadRecord,
  type ThreadRepository,
} from '@aura/domain';
import {
  createPgliteDb,
  createPoolAndDb,
  DrizzleEvidenceRepository,
  DrizzleFinanceBriefRepository,
  DrizzleIdentityRepository,
  DrizzleThreadRepository,
  type AuraDb,
} from '@aura/db';
import {
  createOpenAiCompatibleExecutor,
  HermesBridgeRuntimeAdapter,
  MastraRuntimeAdapter,
  type MastraModelExecutor,
  type ReasoningEffort,
} from '@aura/agent-core';
import { DataFoundryHttpAdapter } from '@aura/infra';
import {
  InMemoryFinanceBriefRepository,
  InMemoryIdentityRepository,
} from './memory-repositories.js';

class InMemoryThreadRepository implements ThreadRepository {
  private readonly threads = new Map<string, ThreadRecord>();
  private readonly messages = new Map<string, ChatMessage[]>();

  async createThread(scope: TenantScope, title: string): Promise<ThreadRecord> {
    const now = new Date().toISOString();
    const rec: ThreadRecord = {
      id: randomUUID(),
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      userId: scope.userId,
      title,
      createdAt: now,
      updatedAt: now,
    };
    this.threads.set(rec.id, rec);
    this.messages.set(rec.id, []);
    return rec;
  }

  async getThread(scope: TenantScope, threadId: string): Promise<ThreadRecord | null> {
    const rec = this.threads.get(threadId);
    if (!rec) return null;
    assertTenantScope(scope, rec);
    return rec;
  }

  async listThreads(scope: TenantScope): Promise<ThreadRecord[]> {
    return Array.from(this.threads.values()).filter(
      (t) => t.tenantId === scope.tenantId && t.workspaceId === scope.workspaceId,
    );
  }

  async appendMessage(scope: TenantScope, threadId: string, msg: ChatMessage): Promise<void> {
    const rec = await this.getThread(scope, threadId);
    if (!rec) throw new Error('Thread not found');
    const list = this.messages.get(threadId) ?? [];
    list.push(msg);
    this.messages.set(threadId, list);
  }

  async getMessages(scope: TenantScope, threadId: string): Promise<ChatMessage[]> {
    const rec = await this.getThread(scope, threadId);
    if (!rec) return [];
    return this.messages.get(threadId) ?? [];
  }
}

class InMemoryEvidenceRepository implements EvidenceRepository {
  private readonly rows: Array<{
    tenantId: string;
    workspaceId: string;
    runId: string;
    kind: 'run' | 'amendment' | 'signoff';
    payload: Record<string, unknown>;
  }> = [];

  async appendRecord(scope: TenantScope, record: Record<string, unknown>): Promise<void> {
    const schemaId = String(record.schema ?? '');
    const kind =
      record._type === 'https://in-toto.io/Statement/v1'
        ? 'signoff'
        : schemaId === 'venus.evidence.amendment.v1'
          ? 'amendment'
          : 'run';
    const runId = extractEvidenceRunId(record);
    this.rows.push({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      runId,
      kind,
      payload: record,
    });
  }

  async getRunWithAmendmentsAndSignoffs(scope: TenantScope, runId: string) {
    const matching = this.rows.filter(
      (r) =>
        r.tenantId === scope.tenantId &&
        r.workspaceId === scope.workspaceId &&
        r.runId === runId,
    );
    return {
      run: matching.find((m) => m.kind === 'run')?.payload ?? null,
      amendments: matching.filter((m) => m.kind === 'amendment').map((m) => m.payload),
      signoffs: matching.filter((m) => m.kind === 'signoff').map((m) => m.payload),
    };
  }

  async listRuns(scope: TenantScope, limit = 50): Promise<Record<string, unknown>[]> {
    return this.rows
      .filter(
        (r) =>
          r.tenantId === scope.tenantId &&
          r.workspaceId === scope.workspaceId &&
          r.kind === 'run',
      )
      .slice(-limit)
      .reverse()
      .map((r) => r.payload);
  }
}

function providerFromEnv(key: string, fallback: ModelProvider): ModelProvider {
  const raw = process.env[key];
  return raw && (MODEL_PROVIDERS as readonly string[]).includes(raw)
    ? (raw as ModelProvider)
    : fallback;
}

function routeTarget(model: string, provider: ModelProvider): ModelRouteTarget {
  const price = findModelPrice(model);
  return price ? { model, provider, pricing: price } : { model, provider };
}

const REASONING_EFFORTS: readonly ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export type StorageMode = 'postgres' | 'pglite' | 'memory';

interface DatabaseHandle {
  db: AuraDb | null;
  storageMode: StorageMode;
  close?: () => Promise<void>;
}

/**
 * Opens the configured database.
 *
 * `DATABASE_URL` is the deployment path (Compose/PostgreSQL). `AURA_PGLITE_DIR` runs the same SQL
 * engine and the same migration files embedded, which is how a host without Docker still proves
 * durable storage. With neither set the process is memory-only and says so in `/v1/health`.
 */
async function openDatabase(): Promise<DatabaseHandle> {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (databaseUrl) {
    const { db, pool } = createPoolAndDb(databaseUrl);
    return { db, storageMode: 'postgres', close: () => pool.end() };
  }

  const pgliteDir = process.env.AURA_PGLITE_DIR?.trim();
  if (pgliteDir) {
    const embedded = await createPgliteDb({ dataDir: pgliteDir });
    return { db: embedded.db, storageMode: 'pglite', close: embedded.close };
  }

  return { db: null, storageMode: 'memory' };
}

@Injectable()
export class PlatformServices implements OnModuleDestroy {
  readonly threads: ThreadRepository;
  readonly evidence: EvidenceRepository;
  readonly identity: IdentityRepository;
  readonly financeBriefs: FinanceBriefRepository;
  readonly runtimes: AgentRuntimeRegistry;
  readonly dataFoundry: DataFoundryHttpAdapter | null;
  readonly storageMode: StorageMode;
  private readonly closeDatabase?: () => Promise<void>;

  static async create(): Promise<PlatformServices> {
    const database = await openDatabase();
    const db = database.db;
    return new PlatformServices(
      db ? new DrizzleIdentityRepository(db) : new InMemoryIdentityRepository(),
      db ? new DrizzleThreadRepository(db) : new InMemoryThreadRepository(),
      db ? new DrizzleEvidenceRepository(db) : new InMemoryEvidenceRepository(),
      db ? new DrizzleFinanceBriefRepository(db) : new InMemoryFinanceBriefRepository(),
      database.storageMode,
      database.close,
    );
  }

  private constructor(
    identity: IdentityRepository,
    threads: ThreadRepository,
    evidence: EvidenceRepository,
    financeBriefs: FinanceBriefRepository,
    storageMode: StorageMode,
    closeDatabase?: () => Promise<void>,
  ) {
    this.identity = identity;
    this.threads = threads;
    this.evidence = evidence;
    this.financeBriefs = financeBriefs;
    this.storageMode = storageMode;
    this.closeDatabase = closeDatabase;

    const defaultEngine =
      (process.env.AURA_ORCHESTRATION_ENGINE as RuntimeEngineId | undefined) ?? 'mastra';
    const testRouteEnabled = process.env.AURA_TEST_MODEL_ROUTE === '1';
    const defaultProvider = providerFromEnv('AURA_DEFAULT_PROVIDER', 'openrouter');

    // One provider-neutral endpoint resolves to OpenRouter, Bedrock's OpenAI-compatible runtime,
    // a self-hosted vLLM/SGLang server running Amazon Ergo, or Ollama. No vendor SDK required.
    const modelBaseUrl = process.env.AURA_MODEL_BASE_URL?.trim();
    const reasoningEffort = REASONING_EFFORTS.includes(
      process.env.AURA_MODEL_REASONING_EFFORT as ReasoningEffort,
    )
      ? (process.env.AURA_MODEL_REASONING_EFFORT as ReasoningEffort)
      : undefined;
    const maxTokens = Number(process.env.AURA_MODEL_MAX_TOKENS ?? 4_096);
    const liveExecutor = modelBaseUrl
      ? createOpenAiCompatibleExecutor({
          baseUrl: modelBaseUrl,
          ...(process.env.AURA_MODEL_API_KEY
            ? { apiKey: process.env.AURA_MODEL_API_KEY }
            : {}),
          maxTokens: Number.isFinite(maxTokens) && maxTokens > 0 ? maxTokens : 4_096,
          tokenLimitParam:
            process.env.AURA_MODEL_TOKEN_LIMIT_PARAM === 'max_completion_tokens'
              ? 'max_completion_tokens'
              : 'max_tokens',
          ...(reasoningEffort ? { reasoningEffort } : {}),
        })
      : undefined;

    const demoExecutor: MastraModelExecutor = async ({ route, messages, onDelta }) => {
      const lastUser = messages[messages.length - 1]?.content ?? '';
      const text = `[demo:${route.label}] Processed governed turn (${lastUser.slice(0, 80)})`;
      onDelta(text);
      return { text, inputTokens: 64, outputTokens: 24 };
    };

    const mastraDefinition = {
      resolveRoute: (req: AgentTurnRequest) =>
        evaluateRoute({
          config: {
            defaultProvider,
            tiers: {
              default: routeTarget(
                process.env.AURA_DEFAULT_MODEL ?? 'openrouter/anthropic/claude-sonnet-4',
                defaultProvider,
              ),
              fallback: routeTarget(
                process.env.AURA_FALLBACK_MODEL ?? 'openrouter/z-ai/glm-4.5-air',
                providerFromEnv('AURA_FALLBACK_PROVIDER', defaultProvider),
              ),
              reasoning: routeTarget(
                process.env.AURA_REASONING_MODEL ?? 'openrouter/anthropic/claude-opus-4',
                providerFromEnv('AURA_REASONING_PROVIDER', defaultProvider),
              ),
            },
            testRouteEnabled,
            testRouteModel: routeTarget(
              process.env.AURA_TEST_MODEL ?? 'openrouter/free',
              providerFromEnv('AURA_TEST_PROVIDER', defaultProvider),
            ),
          },
          tier: req.tier,
        }),
      executor: liveExecutor ?? demoExecutor,
    };

    const mastra = new MastraRuntimeAdapter(mastraDefinition);

    const hermesUrl = process.env.HERMES_GATEWAY_URL?.trim();
    // The Hermes bridge endpoints are not part of the Python gateway yet. Registering the adapter
    // unconditionally would offer an engine that can only fail mid-turn, so it is opt-in.
    const hermes = hermesUrl
      ? new HermesBridgeRuntimeAdapter({ baseUrl: hermesUrl })
      : null;

    this.runtimes = new AgentRuntimeRegistry(
      defaultEngine,
      hermes ? [mastra, hermes] : [mastra],
    );

    const dfToken = process.env.REVETA_AURA_SEMANTIC_TOKEN ?? '';
    this.dataFoundry =
      dfToken.length >= 32
        ? new DataFoundryHttpAdapter(
            process.env.DATAFOUNDRY_URL ?? 'http://127.0.0.1:8765',
            dfToken,
          )
        : null;
  }

  async onModuleDestroy(): Promise<void> {
    await this.closeDatabase?.();
  }
}
