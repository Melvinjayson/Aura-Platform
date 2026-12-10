# Aura-Platform: Incremental TypeScript Modular Monolith Migration

This document defines the **evidence-led, incremental migration** from the Python Hermes Agent fork to the deployment-agnostic TypeScript Modular Monolith (`NestJS + Next.js + PostgreSQL/pgvector + Drizzle + Mastra + pg-boss`), while **preserving the canonical Python/Hermes runtime until feature parity is verified**.

---

## 1. Architectural Boundaries & IP Preservation

| Layer | Workspace | Responsibility | Framework / Infra Independence |
|---|---|---|---|
| **L1 Presentation** | `apps/web` | Next.js App Router web/mobile UI | Talks only to `apps/api` via HTTP/SSE; zero DB/domain logic |
| **L2 Backend API** | `apps/api` | NestJS Modular Monolith (`TenantScopeGuard`, SSE, REST) | Thin controllers delegating to `@aura/domain` & `AgentRuntimeRegistry` |
| **L3 Proprietary Domain** | `packages/domain` | Model routing, spend caps, `venus-evidence`, Data Foundry `assess()` & sign-off, `AgentRuntimePort` | **Zero** NestJS, Next.js, Mastra, Drizzle, pg-boss, or cloud-SDK imports |
| **L4 Orchestration** | `packages/agent-core` | `MastraRuntimeAdapter`, `HermesBridgeRuntimeAdapter`, prompt-cache-safe context builder | Replaceable behind `AgentRuntimePort` |
| **L5 Persistence & Infra** | `packages/db`, `packages/infra` | Drizzle + PostgreSQL (`pgvector`), `pg-boss` durable queues, `DataFoundryHttpAdapter` | Swappable behind repository/queue ports |
| **L6 Semantic & Wire** | `packages/semantic-core`, `packages/contracts` | Byte-for-byte pinned `reveta.semantic/0.1.0` contracts, `validate()`, `scopedView()`, `fetchContext()`, Zod DTOs | Zero runtime lock-in; parity-tested against `fixture.json` |

---

## 2. Migration Gates (Evidence-Led Cutover)

Traffic and capabilities move only when **every gate** for a phase is green:

### Gate 1 — Phase 1 Foundation & Governance Parity (Current)
- [x] **Byte-for-byte Semantic Core pinning**: `packages/semantic-core/contracts/` matches `upstream.json` SHAs (`c2227043...`, `9567d662...`, `88fabdaa...`), and `tests/upstream-pin.test.ts` recomputes the git blob SHAs so drift fails CI.
- [x] **Semantic Core parity suite**: `validate()`, `scopedView()`, and fail-closed `fetchContext()` pass 100% of fixture & adversarial tests.
- [x] **Proprietary Domain parity**: `evaluateRoute()`, `assertWithinCaps()`, `RunAccumulator`, `createValueAmendment()`, `assess()`, and `signoffStatement()` pass regression tests.
- [x] **Runtime Abstraction**: Both `MastraRuntimeAdapter` and `HermesBridgeRuntimeAdapter` satisfy `AgentRuntimePort` and switch via `AgentRuntimeRegistry`.
- [x] **Provider Abstraction**: Tier targets may name a provider and price; a single OpenAI-compatible executor reaches OpenRouter, Bedrock (including Amazon Ergo), vLLM/SGLang and Ollama without a vendor SDK. `runBenchmark()` compares candidates on identical tasks and acceptance criteria.
- [x] **Tenant Isolation**: `TenantScopeGuard` + `assertTenantScope()` + Drizzle `(tenantId, workspaceId)` predicates block cross-tenant reads/writes; cross-tenant reads return `404` rather than leaking existence through a `500`.
- [x] **Production build path**: package `exports` resolve to `dist` (source only under the `development` condition), `pnpm --filter "@aura/api..." run build` builds in dependency order, and the built `dist/main.js` boots.
- [x] **Database bootstrap**: forward-only checksummed migrations in `packages/db/migrations/`, a one-shot `migrate` Compose service, and optional `AURA_AUTO_MIGRATE=1` boot migration.
- [x] **Identity and tenancy**: password accounts with scrypt hashes and HMAC-signed sessions; `tenant_memberships` is the only scope authority, `x-aura-*` headers are ignored in session mode, and cross-tenant reads are `404`. Shared-token/header modes remain for local demos only; `NODE_ENV=production` refuses to boot without a session secret and a durable database.
- [x] **Finance wedge**: deterministic money/CSV/reconciliation/forecast/brief engine in `packages/domain/src/finance/`, exposed at `POST /v1/finance/reconcile`, with row-level provenance.
- [x] **Evidence UI**: web console covers chat, finance brief, evidence list, value amendment and sign-off.
- [x] **Deployed console journey**: `scripts/aura-browser-smoke.mjs` signs up, persists a brief, approves it and re-verifies the chain after reload in the Compose deployment; the web image copies `.next/static` into the standalone bundle so the console hydrates. `scripts/aura-local-stack.mjs` runs the same journey plus restart persistence on a Docker-less host.

### Gate 2 — Private Preview Shadow & Dual-Run Verification
- [ ] Run `MastraRuntimeAdapter` alongside `HermesBridgeRuntimeAdapter` on private preview (`docker-compose.yml` + Postgres `pgvector`).
- [x] **Venus evidence parity**: `venus.evidence.v1` is one canonical shape. `plugins/venus-evidence/evidence.py` owns it; `@aura/domain` emits the same record, and the shared golden record `packages/contracts/evidence/venus-evidence.v1.json` is asserted by both `tests/plugins/test_venus_evidence_parity.py` and `packages/domain/tests/venus-evidence-parity.test.ts`, plus a strict Zod schema in `@aura/contracts`.
- [ ] Confirm prompt-cache hit stability (byte-identical `AURA_SYSTEM_PROMPT` across multi-turn conversations).
- [ ] Zero P0/P1 regressions over 7 days of private preview traffic.

### Gate 3 — Production Cutover & Legacy Retirement
- [ ] `pg-boss` background jobs and `pgvector` cross-session memory verified under load.
- [ ] `HermesBridgeRuntimeAdapter` traffic reduced to 0% after 14 days of clean `value_claim_ready` parity.
- [ ] Canonical Hermes Python runtime archived only after explicit stakeholder sign-off.

---

## 3. Security Requirements

1. **Multi-Tenant Isolation**: Every HTTP endpoint (except `/v1/health`) requires `TenantScopeGuard`; every Drizzle query filters by `(tenantId, workspaceId)`.
2. **Fail-Closed DataFoundry Boundary**: `fetchContext()` disables HTTP redirects, enforces a 5s timeout and 16 MiB + 64 KiB size cap, verifies 64-hex `snapshotDigest` and `asOf`, and never falls back to unscoped memory if DataFoundry is unreachable.
3. **Untrusted Context Isolation**: DataFoundry context enters `MastraRuntimeAdapter` strictly inside `<untrusted_semantic_context>` in the user turn — **never** promoted into `AURA_SYSTEM_PROMPT`.
4. **No Local Shell/Browser Execution on API**: Multi-tenant API containers never execute untrusted shell commands or headless browsers locally.

---

## 4. Cost & Operational Comparison

| Dimension | Legacy Python Fork (`Hermes`) | TypeScript Modular Monolith |
|---|---|---|
| **Runtime Footprint** | Dual Python (`uv`) + Node (`pnpm`) + generated wire contracts | Single Node 24 TypeScript runtime + shared Zod contracts |
| **Persistence & Queues** | Local SQLite/WAL + daily JSONL files + custom cron ticker | Unified PostgreSQL (`pgvector` + `tsvector` + `pg-boss` + append-only ledger) |
| **Prompt Caching** | Strict system-prompt stability in Python `run_agent.py` | Preserved via `AURA_SYSTEM_PROMPT` byte-stability in `@aura/agent-core` |
| **Scaling & Hosting** | Single-machine daemon / profile directory locking | Stateless horizontal API + `MODE=worker` containers (Docker, Render, AWS, Vercel+Neon) |

---

## 5. Rollback Procedures

1. **Instant Orchestration Rollback (Zero Deploy)**:
   Set `AURA_ORCHESTRATION_ENGINE=hermes` and `HERMES_GATEWAY_URL=<legacy-hermes-url>` on `apps/api`. `AgentRuntimeRegistry` immediately routes turns through `HermesBridgeRuntimeAdapter` to the preserved canonical Hermes Python runtime.
2. **Per-Request / Canary Rollback**:
   Clients or feature flags can pass `engine: "hermes"` on `POST /v1/threads/:threadId/messages/stream` without affecting other tenants.
3. **Database Rollback**:
   All `evidence_ledger` and `spend_ledger` writes are append-only / status-tracked; schema migrations are additive-first in Phase 1 so rolling back the API container does not break stored data.
