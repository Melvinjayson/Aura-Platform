# Implementation Status and How to Test

**Branch:** `feat/ts-modular-monolith-phase1`  
**Baseline commit:** `73a4425002f73e2af355e4fe2fbbf31376d62a88` (this document accompanies the next commit)  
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

### 1.4 Verified identity with server-side tenant membership (was caller-controlled)

The previous token mode authenticated the *caller* but still let that caller name its tenant with
`x-aura-tenant-id`. That is not a tenancy boundary. The private-preview path now resolves scope from
stored data:

- `users` and `tenant_memberships` tables (`0001_identity_and_finance.sql`, Drizzle schema).
- `POST /v1/auth/register` — first-run bootstrap; closes automatically once an account exists unless
  `AURA_ALLOW_REGISTRATION=1`; optional `AURA_REGISTRATION_TOKEN` gate.
- `POST /v1/auth/login` — scrypt password verification, timing-equalised for unknown emails, and a
  five-attempt/15-minute throttle per IP+email.
- `GET /v1/auth/me`, `POST /v1/auth/memberships/:id/select`.
- Sessions are HMAC-SHA256 signed tokens (`AURA_SESSION_SECRET`, ≥32 chars) carrying only user id and
  membership id. `TenantScopeGuard` re-loads both rows and checks the membership belongs to the
  user on **every request**. `x-aura-tenant-id`, `x-aura-workspace-id` and `x-aura-user-id` are
  ignored in session mode, so a caller cannot choose a tenant by editing the request.
- `NODE_ENV=production` now refuses to boot unless session mode is active, the secret is long
  enough, and a durable store (`DATABASE_URL` or `AURA_PGLITE_DIR`) is configured. Shared-token and
  header modes remain for local demos and the legacy suites, and `/v1/health` reports `authMode`.

### 1.5 Finance briefs persisted as evidence (was stateless)

`packages/domain/src/finance/evidence.ts` turns a deterministic run into an auditable record:

- Schema `aura.finance.brief.v1`; `brief_id` is a SHA-256 fingerprint over canonicalised inputs
  (CSV bytes, column map, currency, tolerances, FX, forecast, calculation version). Replaying equal
  inputs returns the stored brief instead of creating a second ledger row; changing one byte of a
  CSV necessarily changes the id.
- The record keeps source digests, row counts, calculation version, forecast inputs, the computed
  brief, reconciliation output, creator and creation time.
- Approvals are `aura.finance.approval.v1`: a hash chain with `sequence`, `prev_approval_digest`,
  `brief_digest` and `chain_digest`; `verifyApprovalChain` recomputes every link. A partial unique
  index on `(tenant, workspace, run_id, sequence)` prevents two concurrent approvals from forking
  the chain.
- Both record kinds live in the existing `evidence_ledger` under `record_kind = 'finance_brief' |
  'finance_approval'`; there is one ledger authority, not a parallel finance database.

Endpoints: `POST /v1/finance/briefs`, `GET /v1/finance/briefs`, `GET /v1/finance/briefs/:id`,
`POST /v1/finance/briefs/:id/approvals` (viewers cannot approve). `POST /v1/finance/reconcile`
remains the stateless calculator.

### 1.6 Embedded PostgreSQL for durable previews (new)

`packages/db/src/pglite.ts` runs the **same PostgreSQL engine, schema and migration files** embedded
(PostgreSQL compiled to WASM via PGlite + pgvector). It is used when `AURA_PGLITE_DIR` is set and
`DATABASE_URL` is not. This is not an in-memory fake: the integration suite executes the real
`.sql` migrations, real constraints, real JSONB queries and an actual close/reopen restart. It exists
so a host without Docker can still demonstrate persistence; the deployment path remains PostgreSQL
(`DATABASE_URL`).

### 1.7 Private-preview console

`apps/web/src/app/page.tsx` now starts with a real sign-in/first-account screen when session auth is
active, stores the session token and calls `/v1/auth/me` on load. It no longer sends tenant headers in
session mode. Panels:

- **Conversation:** engine picker, chunk-boundary-safe SSE parsing, signed-in identity + scope.
- **Finance brief:** editable CSVs, compute **and persist** a brief, list persisted briefs, show
  `brief_id`, calculation version, source digests, row counts, figure row references, exceptions,
  approval-chain verification and the append-only approval history with approve/needs-more/reject.
- **Evidence & sign-off:** load runs, assess grade, amend value, accept / needs-more / reject.

### 1.8 Correctness fixes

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

### 1.9 Tests added

| Area | Test file | Coverage |
|---|---|---|
| Finance | `packages/domain/tests/finance.test.ts` | Money precision, CSV quoting/CRLF, row rejection, deterministic reconciliation, FX fail-closed, duplicates, forecast lowest point, scenario ranking, brief provenance |
| Finance evidence | `packages/domain/tests/finance-evidence.test.ts` | Deterministic brief id, one-byte change detection, source digests/row refs, canonical JSON, approval hash chain, tamper/relink/reorder detection |
| Migrations | `packages/db/tests/migrate.test.ts` | Shipped schema (both files), apply-once, checksum mismatch, rollback on failure |
| PostgreSQL integration | `packages/db/tests/postgres-integration.test.ts` | Real migrations + pgvector against embedded PostgreSQL, identity/membership rows, brief idempotency, tenant isolation, ordered approvals, forked-sequence rejection, close/reopen persistence |
| Auth (legacy) | `apps/api/tests/auth.test.ts` | Health auth mode, missing token, wrong token, valid token, scope still required |
| Session identity | `apps/api/tests/session-auth.test.ts` | First-account bootstrap then closed registration, timing-equal login failures, spoofed tenant headers ignored, cross-tenant 404, persisted brief + replay + approval chain + cross-tenant 404 |
| Finance E2E | `apps/api/tests/api.test.ts` | Full tenant flow plus reconcile + brief over HTTP |

---

## 2. Verification evidence (run in this working tree)

| Check | Result |
|---|---|
| `@aura/contracts` typecheck + tests | clean · **3 passed** |
| `@aura/domain` typecheck + tests | clean · **23 passed** (3 files) |
| `@aura/semantic-core` typecheck + tests | clean · **7 passed** |
| `@aura/agent-core` typecheck + tests | clean · **9 passed** |
| `@aura/db` typecheck + tests | clean · **9 passed** (2 files, incl. embedded PostgreSQL) |
| `@aura/infra` typecheck | clean (no tests) |
| `@aura/api` typecheck + E2E | clean · **11 passed** (3 files) |
| `@aura/web` typecheck | clean |
| `@aura/web` production build | Next 15.5.29 build succeeded; `apps/web/.next/standalone/apps/web/server.js` exists |
| `pnpm --filter "@aura/api..." run build` | succeeded, 7 workspace projects |
| Built-server smoke (`node scripts/aura-preview-smoke.mjs`, PGlite, `NODE_ENV=production`) | health `authMode=session / storage=pglite`; anonymous + spoofed headers → `401`; register → `201`; spoofed headers ignored for the owner → `200`; brief → `201`, `brief_id=92bc6c03…`, `aura.finance/1.0.0`, 3 ledger rows, 2 matches; replay `created=false`; approval chain valid; after process restart the same brief, approval and valid chain read back; second-tenant token → `404` |

Total automated tests: **62**. Workspace typechecks: **8/8 clean**.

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
pnpm -C packages/domain run test           # 23
pnpm -C packages/semantic-core run test    # 7
pnpm -C packages/agent-core run test       # 9
pnpm -C packages/db run test               # 9 (includes embedded PostgreSQL)
pnpm -C apps/api run test                  # 11

# production build, in dependency order
pnpm --filter "@aura/api..." run build
pnpm -C apps/web run build                 # Next standalone output
```

### 3.3 Smoke-test the built API with a durable embedded database

`AURA_PGLITE_DIR` selects the embedded PostgreSQL engine and is the only store a host without Docker
needs. `NODE_ENV=production` requires session auth and a durable store, so both are supplied here.

```bash
pnpm --filter "@aura/api..." run build
export NODE_ENV=production \
  AURA_SESSION_SECRET="$(openssl rand -hex 32)" \
  AURA_PGLITE_DIR="$PWD/.aura/preview-data" \
  PORT=4000 AURA_TEST_MODEL_ROUTE=1
node apps/api/dist/main.js
```

```bash
# public health: expect authMode=session, storage=pglite
curl -s http://127.0.0.1:4000/v1/health

# no session, no headers, no access: expect 401 even with spoofed tenant headers
curl -i http://127.0.0.1:4000/v1/threads \
  -H "x-aura-tenant-id: demo-tenant" -H "x-aura-workspace-id: demo-workspace" \
  -H "x-aura-user-id: demo-user"

# first account bootstraps the workspace and returns a session token
curl -s -X POST http://127.0.0.1:4000/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"owner@example.com","password":"correct-horse-battery","tenantId":"demo-tenant","workspaceId":"demo-workspace"}'
```

Take `token` from that response, then:

```bash
TOKEN=...

# deterministic finance brief, persisted to evidence_ledger
curl -s -X POST http://127.0.0.1:4000/v1/finance/briefs \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{
    "baseCurrency": "EUR",
    "ledgerCsv": "id,date,description,amount\nL1,2026-01-01,Rent,-1000.00\nL2,2026-01-05,Client,500.00\nL3,2026-01-09,Unmatched,25.00",
    "bankCsv": "id,date,description,amount\nB1,2026-01-02,Rent,-1000.00\nB2,2026-01-04,Client,500.00\nB3,2026-01-20,Fee,9.99",
    "openingBalanceMinor": 100000,
    "monthlyNetFlowsMinor": [-120000, 50000],
    "period": "2026-01"
  }'

# approve it; the response includes the verified hash chain
curl -s -X POST http://127.0.0.1:4000/v1/finance/briefs/<brief_id>/approvals \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"decision":"approved","note":"Checked against bank statement"}'
```

Expected: brief `201` with `created: true`, `summary.matchedCount = 2`,
`figures[ledger_total].valueMinor = -47500`, `sourceRowRefs = ["L1","L2","L3"]`; replaying the same
request returns `created: false`; approval returns `chain.valid = true`.

Run the UI against it:

```bash
NEXT_PUBLIC_AURA_API_URL=http://127.0.0.1:4000 pnpm -C apps/web run dev
# open http://localhost:3000, create the first account, then compute/persist and approve a brief
```

### 3.4 PostgreSQL + migrations

Two paths run the **same migrations**:

```bash
# deployment path: a PostgreSQL server
export DATABASE_URL=postgres://aura:aura_dev_password@127.0.0.1:5432/aura
pnpm --filter @aura/db run migrate      # applies 0000_init, 0001_identity_and_finance
node apps/api/dist/main.js             # health reports storage=postgres

# no server available: embedded PostgreSQL + pgvector, same SQL files
export AURA_PGLITE_DIR="$PWD/.aura/preview-data"
node apps/api/dist/main.js             # health reports storage=pglite
```

The server needs the `vector` extension available (the `pgvector/pgvector:pg17` image provides it;
managed services must enable it first). `packages/db/tests/postgres-integration.test.ts` executes
the real migration files, constraints and restart persistence against the embedded engine on every
test run, which is stronger than the old fake-client-only coverage — but it is still not a substitute
for the Compose network path, which remains unverified on this host.

### 3.5 Full stack with Docker Compose

```bash
AURA_SESSION_SECRET="$(openssl rand -hex 32)" \
  docker compose -f deploy/modular-monolith/docker-compose.yml up --build
```

Order: `postgres` (healthy) → `migrate` (exits 0) → `api` + `worker`. API health is checked at
`/v1/health`; web is on `http://localhost:3000`, API on `http://localhost:4000`. The first account
created at the web sign-in screen becomes owner of its workspace; registration then closes unless
`AURA_ALLOW_REGISTRATION=1`. Replace the compose demo session secret anywhere shared.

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
| Docker Compose path | Verified on a Docker-capable CI runner (`.github/workflows/aura-compose.yml`): images build, `migrate` applies `0000_init` + `0001_identity_and_finance` to pgvector/PostgreSQL 17, API + worker + web run, the authenticated brief flow and approval chain pass, the browser journey passes in the deployed console, the API restart keeps brief/approvals/chain, and a second tenant gets `404`. The web image copies `.next/static` into the standalone bundle (Next omits it), without which the console renders but never hydrates. Local Windows host has no Docker/WSL, so routine local runs use `scripts/aura-local-stack.mjs` | Keep the job on every change under `apps/`, `packages/`, `deploy/`; add image scanning and a volume-loss drill before production |
| Durable job execution | `PgBossQueueAdapter` publishes and schedules on PostgreSQL, but there is no consumer, idempotency key or job record, so nothing yet proves at-most-once execution or crash recovery | Add a job record + handler registry, execute through pg-boss keyed by an idempotency key, and prove recovery by killing a worker mid-job in the Compose job |
| External identity provider | Passwords and memberships are local; no OIDC/SSO, email verification, password reset or MFA | Add OIDC when a provider/tenant directory exists; keep the membership lookup as the scope authority |
| Session revocation | Stateless HMAC sessions: deleting a membership invalidates access immediately, but a password change does not revoke issued tokens | Add a session version/`iat` cutoff per user and rotate the secret |
| Browser token storage | The console keeps the bearer token in `localStorage`; API CORS is allowlisted via `AURA_CORS_ORIGINS` when set | Serve web and API on one origin with an httpOnly, SameSite cookie when moving beyond the preview |
| Browser journey coverage | `scripts/aura-browser-smoke.mjs` drives the deployed console: sign up, compute and persist a brief, approve it, reload, and confirm the chain still verifies. It runs in the Compose job and locally. The conversation stream and Venus run sign-off are not covered because the CI stack has no model provider | Cover the conversation and sign-off paths once a governed model route is available in CI |
| DataFoundry/Venus contract parity | Semantic contracts are byte-pinned and the snapshot version is cross-checked (`registry.json` = `fixture.json` = `upstream.json`); `venus.evidence.v1` is a single canonical shape asserted by both runtimes against one golden record. No live DataFoundry service is reachable from this environment | When a DataFoundry instance is available, add the same golden-record check against its `/v1/context/query` response so the pin covers served snapshots, not only vendored bytes |
| Ergo/AgentCore benchmark | Harness and price catalogue exist; no live Bedrock key supplied | Run the identical 30-task set against incumbents; keep results in the assessment doc |

Security posture in one line: the private preview can require signed sessions whose tenant comes from
a stored membership, which removes caller-controlled tenancy; it is not yet an internet-facing
product because OIDC, revocation and distributed login throttling are still open.

---

## 5. Files changed in this slice

```
packages/domain/src/finance/{money,csv,import-rows,reconcile,forecast,brief,evidence,index}.ts
packages/domain/src/ports/{repositories,identity}.ts
packages/domain/tests/{finance,finance-evidence}.test.ts
packages/domain/src/index.ts

packages/db/migrations/{0000_init,0001_identity_and_finance}.sql
packages/db/src/{migrate,migrate-cli,pglite,identity-repository,finance-repository}.ts
packages/db/src/{schema,repositories,index}.ts
packages/db/tests/{migrate,postgres-integration}.test.ts

apps/api/src/auth/{tenant-scope.guard,auth-mode,password,session}.ts
apps/api/src/modules/{auth,finance,threads,governance}.controller.ts
apps/api/src/core/{platform-services,memory-repositories}.ts
apps/api/src/{app.module,main}.ts
apps/api/tests/{api,auth,session-auth}.test.ts
apps/api/vitest.config.ts

apps/web/src/app/page.tsx

deploy/modular-monolith/{docker-compose.yml,.env.example,Dockerfile.api,Dockerfile.web}

packages/contracts/evidence/{README.md,venus-evidence.v1.json}
packages/domain/src/evidence/venus-evidence.ts
packages/domain/tests/venus-evidence-parity.test.ts
scripts/{aura-preview-smoke,aura-http-smoke,aura-browser-smoke,aura-local-stack}.mjs
scripts/venus-evidence-parity.py
tests/plugins/test_venus_evidence_parity.py

.github/workflows/aura-compose.yml

packages/*/package.json, packages/*/tsconfig.json, apps/api/tsconfig.json
.gitignore, pnpm-lock.yaml, pnpm-workspace.yaml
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

Expected: 67 tests pass, 8/8 typechecks clean, build exits 0.

Then exercise the compiled API and the built console end to end (embedded PostgreSQL, no Docker):

```bash
pnpm --filter "@aura/api..." run build
pnpm --filter @aura/web... run build
node scripts/aura-preview-smoke.mjs     # API only, no web build needed
node scripts/aura-local-stack.mjs       # API + console, restart persistence; add --channel chrome
                                        # to reuse an installed browser, or install Playwright first
```

`aura-preview-smoke` is expected to exit 0 with `anonymousWithSpoofedHeaders: 401`,
`spoofedHeaderScope` equal to the registered tenant, `replayCreated: false`,
`approval.chainValid: true`, `afterRestart.briefFound: true`, and `crossTenantRead: 404`.

`aura-local-stack` additionally drives the console: sign up, compute and persist a brief, approve it,
reload, and confirm the chain still verifies — then restarts the API and re-checks persistence.

For the containerised path, run the verification job that a Docker-capable machine or CI executes:

```bash
docker compose -f deploy/modular-monolith/docker-compose.yml up -d --build
node scripts/aura-http-smoke.mjs --phase pre  --state state.json
python3 scripts/venus-evidence-parity.py
node scripts/aura-browser-smoke.mjs --web-url http://localhost:3000 --api-url http://localhost:4000
docker compose -f deploy/modular-monolith/docker-compose.yml restart api
node scripts/aura-http-smoke.mjs --phase post --state state.json
```

`.github/workflows/aura-compose.yml` runs exactly this sequence, asserts `storage: postgres`, checks
the one-shot `migrate` container exited 0, and publishes the JSON evidence and console screenshots on
the run summary.
