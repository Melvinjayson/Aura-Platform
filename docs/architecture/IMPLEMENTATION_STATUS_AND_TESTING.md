# Implementation Status and How to Test

**Branch:** `feat/ts-modular-monolith-phase1`  
**Baseline commit:** `761bdd0e84c97f6dd04d051fe058d1ad3f273b75` (this document accompanies the next commit)  
**Verified on:** 2026-12-08, Windows 11, Node 24.23.0, pnpm 12.15.0  
**Scope:** what was completed in this branch, what is deliberately still open, and the exact
commands that reproduce every check.

---

## 1. What was done

### 1.1 Finance & operations engine (new, deterministic)

The finance wedge was the missing product surface. It is now implemented as framework-independent
domain logic in `packages/domain/src/finance/` and exposed by `apps/api/src/modules/finance.controller.ts`.
No model is called to produce a number, which is what makes a brief reproducible.

| File | Responsibility |
|---|---|
| `money.ts` | Integer minor-unit parsing/formatting; rejects values that would need rounding money |
| `csv.ts` | RFC-4180-style CSV parser; rejects unclosed quotes and shifted columns |
| `import-rows.ts` | Maps ledger/bank CSVs to typed rows with row-level rejection reasons |
| `reconcile.ts` | Deterministic ledger↔bank matching (amount, date tolerance, id tie-break), FX conversion, exceptions |
| `forecast.ts` | Straight-line cash forecast with lowest-point detection and scenario comparison |
| `brief.ts` | Assembles figures that each carry their source row ids |

Endpoint: `POST /v1/finance/reconcile` (tenant-guarded).

- Accepts two CSVs, currency and optional column mapping, FX rates, tolerances, forecast inputs.
- Returns matched pairs, unmatched rows, typed exceptions and a brief whose figures all reference
  source rows.
- Rejects more than 2 MiB per CSV, more than 20,000 valid rows, non-integer money, and unsupported
  currencies. Bad rows are reported with their CSV line number, never dropped silently.
- Matching is order-independent: shuffling the bank export produces identical output (tested).

### 1.2 Production build path (was broken)

Package `exports` pointed at `./src/index.ts`, while `apps/api` starts `dist/main.js`. A container
built from the old tree could not resolve `@aura/domain` at runtime.

Fix:

- Every package now exports `development → ./src/index.ts` and default → `./dist/index.js`
  with `./dist/index.d.ts` types.
- Every `tsconfig.json` sets `"customConditions": ["development"]`, so typecheck reads source while
  runtime (and `next build`) reads compiled output.
- `pnpm --filter "@aura/api..." run build` builds dependencies in topological order
  (semantic-core/contracts → domain/infra → agent-core/db → api).
- Verified: built `apps/api/dist/main.js` boots and serves the new finance route with bare
  `@aura/*` imports resolving to `dist`.

### 1.3 Migrations and repeatable database bootstrap (was missing)

- `packages/db/migrations/0000_init.sql`: pgvector extension, `threads`, `messages`,
  `evidence_ledger`, `spend_ledger`, `memory_chunks`, plus scope indexes and an HNSW cosine index
  on embeddings.
- `packages/db/src/migrate.ts`: forward-only, checksummed runner under a PostgreSQL advisory lock.
  Editing an applied migration is an error rather than a silent re-run; a failed migration rolls
  back and is not recorded.
- `packages/db/src/migrate-cli.ts`: `DATABASE_URL=… node dist/migrate-cli.js`, exposed as
  `pnpm --filter @aura/db run migrate`.
- `apps/api/src/main.ts`: `AURA_AUTO_MIGRATE=1` runs migrations before the HTTP server starts.
- `deploy/modular-monolith/docker-compose.yml`: a one-shot `migrate` service; API and worker wait
  for `service_completed_successfully`.

### 1.4 Safe authentication path (was demo-only)

`TenantScopeGuard` now supports two fail-closed modes:

1. `AURA_API_TOKEN` set → requires `Authorization: Bearer <token>` (constant-time comparison) **and**
   the scope headers.
2. `AURA_API_TOKEN` unset → trusts scope headers for local demo/test only.

`main.ts` refuses to boot when `NODE_ENV=production` and no token is set, so a deployed instance
cannot silently accept a caller-chosen tenant. `/v1/health` reports the active `authMode`.

### 1.5 Evidence / sign-off and finance UI

`apps/web/src/app/page.tsx` is now a three-panel demo console:

- **Conversation:** tenant/workspace/token inputs, engine picker, chunk-boundary-safe SSE parsing.
- **Finance brief:** editable ledger/bank CSVs, opening balance, rendered brief figures with source
  row references, and the exception list.
- **Evidence & sign-off:** load runs, assess grade, amend value, accept / needs-more / reject.

### 1.6 Correctness fixes

- Cross-tenant reads return `404` (`tenant-isolation.filter.ts`) instead of leaking existence via `500`.
- The user turn is persisted **after** DataFoundry succeeds, so a fail-closed context rejection no
  longer leaves an orphaned question with no answer and no evidence.
- SSE turns now bind an `AbortController` to the response close event and thread the signal through
  `AgentRuntimePort` → executor, so a disconnected client stops provider spend.
- Mastra no longer advertises HITL suspend/resume it does not implement; the unused approval map and
  its dead resolver were removed. `resumeApproval` now fails loudly.
- The Hermes adapter is registered only when `HERMES_GATEWAY_URL` is set, because the Python gateway
  does not yet expose `/v1/aura/turn` or `/v1/aura/approval`. Offering a permanently failing engine
  by default was misleading.

### 1.7 Tests added

| Area | Test file | Coverage |
|---|---|---|
| Finance | `packages/domain/tests/finance.test.ts` | Money precision, CSV quoting/CRLF, row rejection, deterministic reconciliation, FX fail-closed, duplicates, forecast lowest point, scenario ranking, brief provenance |
| Migrations | `packages/db/tests/migrate.test.ts` | Shipped schema, apply-once, checksum mismatch, rollback on failure |
| Auth | `apps/api/tests/auth.test.ts` | Health auth mode, missing token, wrong token, valid token, scope still required |
| Finance E2E | `apps/api/tests/api.test.ts` | Full tenant flow plus reconcile + brief over HTTP |

---

## 2. Verification evidence (run in this working tree)

| Check | Result |
|---|---|
| `@aura/contracts` typecheck + tests | clean · **3 passed** |
| `@aura/domain` typecheck + tests | clean · **17 passed** |
| `@aura/semantic-core` typecheck + tests | clean · **7 passed** |
| `@aura/agent-core` typecheck + tests | clean · **9 passed** |
| `@aura/db` typecheck + tests | clean · **4 passed** |
| `@aura/infra` typecheck | clean (no tests) |
| `@aura/api` typecheck + E2E | clean · **5 passed** (2 files) |
| `@aura/web` typecheck | clean |
| `@aura/web` production build | Next 15.5.29 build succeeded; `apps/web/.next/standalone/apps/web/server.js` exists |
| `pnpm --filter "@aura/api..." run build` | succeeded, 7 workspace projects |
| Built-server smoke (memory storage, `NODE_ENV=production`) | health `authMode=token`; no token → `401`; finance reconcile → `201` with 2 matches |

Total automated tests: **45**. Workspace typechecks: **8/8 clean**.

---

## 3. How to test

### 3.1 Prerequisites

- Node **≥ 26** (root `engines`), pnpm 12.15.0 (`corepack prepare pnpm@12.15.0 --activate`).
- No Docker required for the unit/API suites; Docker is required only for the Compose path.
- Install once from the repository root: `pnpm install --frozen-lockfile`.

If your shell has an older Node and you are only running checks, `pnpm run …` works on 24.x in this
tree, but the install enforces the engine floor.

### 3.2 Run every check

```bash
# typecheck (8 workspaces)
pnpm -C packages/contracts run typecheck
pnpm -C packages/domain run typecheck
pnpm -C packages/semantic-core run typecheck
pnpm -C packages/agent-core run typecheck
pnpm -C packages/db run typecheck
pnpm -C packages/infra run typecheck
pnpm -C apps/api run typecheck
pnpm -C apps/web run typecheck

# tests
pnpm -C packages/contracts run test        # 3
pnpm -C packages/domain run test           # 17
pnpm -C packages/semantic-core run test    # 7
pnpm -C packages/agent-core run test       # 9
pnpm -C packages/db run test               # 4
pnpm -C apps/api run test                  # 5

# production build, in dependency order
pnpm --filter "@aura/api..." run build
pnpm -C apps/web run build                 # Next standalone output
```

### 3.3 Smoke-test the built API without a database

Memory storage is used when `DATABASE_URL` is unset; this exercises the real `dist` path.

```bash
pnpm --filter "@aura/api..." run build
export NODE_ENV=production AURA_API_TOKEN=demo-token PORT=4000 AURA_TEST_MODEL_ROUTE=1
node apps/api/dist/main.js
```

```bash
# public health, shows storage + auth mode
curl -s http://127.0.0.1:4000/v1/health

# token required in production mode
curl -i http://127.0.0.1:4000/v1/threads \
  -H "x-aura-tenant-id: demo-tenant" -H "x-aura-workspace-id: demo-workspace" \
  -H "x-aura-user-id: demo-user"                       # expect 401

# deterministic finance reconciliation + brief
curl -s -X POST http://127.0.0.1:4000/v1/finance/reconcile \
  -H "Authorization: Bearer demo-token" -H "Content-Type: application/json" \
  -H "x-aura-tenant-id: demo-tenant" -H "x-aura-workspace-id: demo-workspace" \
  -H "x-aura-user-id: demo-user" \
  -d '{
    "baseCurrency": "EUR",
    "ledgerCsv": "id,date,description,amount\nL1,2026-01-01,Rent,-1000.00\nL2,2026-01-05,Client,500.00\nL3,2026-01-09,Unmatched,25.00",
    "bankCsv": "id,date,description,amount\nB1,2026-01-02,Rent,-1000.00\nB2,2026-01-04,Client,500.00\nB3,2026-01-20,Fee,9.99",
    "includeBrief": true,
    "openingBalanceMinor": 100000,
    "monthlyNetFlowsMinor": [-120000, 50000],
    "period": "2026-01"
  }'
```

Expected: HTTP `201`, `summary.matchedCount = 2`, `unmatchedLedgerAmountMinor = 2500`,
`brief.figures[ledger_total].valueMinor = -47500`, `sourceRowRefs = ["L1","L2","L3"]`.

Run the UI against it:

```bash
NEXT_PUBLIC_AURA_API_URL=http://127.0.0.1:4000 pnpm -C apps/web run dev
# open http://localhost:3000 and paste the token into the "AURA_API_TOKEN" field
```

### 3.4 PostgreSQL + migrations (local, without Docker)

```bash
export DATABASE_URL=postgres://aura:aura_dev_password@127.0.0.1:5432/aura
pnpm --filter @aura/db run build
pnpm --filter @aura/db run migrate      # "Applied 0000_init" or "Schema up to date (1 applied)"
node apps/api/dist/main.js             # storage now reports "postgres"
```

The database needs the `vector` extension available (the `pgvector/pgvector:pg17` image provides it;
managed services must enable it first).

### 3.5 Full stack with Docker Compose

```bash
docker compose -f deploy/modular-monolith/docker-compose.yml up --build
```

Order: `postgres` (healthy) → `migrate` (exits 0) → `api` + `worker`. API health is checked at
`/v1/health`; web is on `http://localhost:3000`, API on `http://localhost:4000`.

The compose default token is `aura-demo-token`. Override it for anything shared:

```bash
AURA_API_TOKEN="$(openssl rand -hex 24)" docker compose -f deploy/modular-monolith/docker-compose.yml up -d
```

### 3.6 Routing a real model instead of the demo executor

Set one endpoint and the same OpenAI-compatible seam is used (OpenRouter, vLLM/SGLang with Amazon
Ergo, Ollama, or Bedrock's OpenAI-compatible runtime):

```bash
AURA_MODEL_BASE_URL=https://openrouter.ai/api/v1
AURA_MODEL_API_KEY=...
AURA_DEFAULT_PROVIDER=openrouter
AURA_DEFAULT_MODEL=anthropic/claude-sonnet-4
AURA_TEST_MODEL_ROUTE=1
AURA_TEST_MODEL=free
```

Without `AURA_MODEL_BASE_URL`, the labelled demo executor is used and every run still records
evidence. Paid tiers remain fail-closed until a budget authorizer is wired (see §4).

---

## 4. Deliberately still open

These are known gaps, not accidental omissions. Each is written down so the next gate is explicit.

| Gap | Current behaviour | Next step |
|---|---|---|
| Paid-tier budget authorization | Any paid tier throws `budget_unavailable`; demo/tests use `tier: 'test'` | Make route resolution async or reserve before dispatch; wire `DrizzleSpendRepository` (`reserveWithinCaps`/`settle`) and pass estimated cost from the price catalogue |
| Hermes bridge | Adapter exists but Python gateway lacks `/v1/aura/turn` and `/v1/aura/approval`; adapter is opt-in via `HERMES_GATEWAY_URL` | Implement the two gateway endpoints with matching request/response envelopes, then add an adapter contract test |
| Memory retrieval | `memory_chunks` table + HNSW index exist; no repository or retrieval path uses them | Add embedding writer/reader, tenant-scoped ANN query, and retrieval tests |
| Finance persistence/evidence | Reconcile is stateless; the brief is returned but not stored as an evidence record | Persist input digests + brief as `venus.evidence.v1` payloads; link `sourceRowRefs` to the ledger record |
| Live Postgres and Docker paths | Migration runner is unit-tested with a fake client; Dockerfiles were not built here (no Docker on this host) | Run `docker compose … up --build` and one migrated E2E against real pgvector before the demo |
| Web automated tests | Page typechecks; no Playwright/RTL coverage | Add one E2E: create thread → stream → load run → sign off |
| Ergo/AgentCore benchmark | Harness and price catalogue exist; no live Bedrock key supplied | Run the identical task set against incumbents; keep results in the assessment doc |

Security posture in one line: tenant scope is header-based in demo mode, token-gated in production
mode, but there is no per-user session or OIDC yet — do not expose this publicly without the token
**and** a front-door auth proxy.

---

## 5. Files changed in this slice

```
packages/domain/src/finance/{money,csv,import-rows,reconcile,forecast,brief,index}.ts
packages/domain/tests/finance.test.ts
packages/domain/src/index.ts

packages/db/migrations/0000_init.sql
packages/db/src/{migrate,migrate-cli}.ts
packages/db/src/index.ts
packages/db/package.json
packages/db/tests/migrate.test.ts

apps/api/src/modules/finance.controller.ts
apps/api/src/app.module.ts
apps/api/src/auth/tenant-scope.guard.ts
apps/api/src/core/platform-services.ts
apps/api/src/main.ts
apps/api/src/modules/{threads,governance}.controller.ts
apps/api/tests/{api,auth}.test.ts

apps/web/src/app/page.tsx

deploy/modular-monolith/{Dockerfile.api,Dockerfile.web,docker-compose.yml}

packages/*/package.json, packages/*/tsconfig.json, apps/api/tsconfig.json
.gitignore, pnpm-lock.yaml
```

---

## 6. One-command summary for a reviewer

```bash
pnpm install --frozen-lockfile
pnpm --filter "@aura/api..." run build
for p in packages/contracts packages/domain packages/semantic-core packages/agent-core packages/db apps/api; do
  pnpm -C "$p" run typecheck && pnpm -C "$p" run test || exit 1
done
pnpm -C packages/infra run typecheck && pnpm -C apps/web run typecheck
```

Expected: 45 tests pass, 8/8 typechecks clean, build exits 0.
