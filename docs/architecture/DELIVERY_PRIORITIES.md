# Delivery Priorities and Demo Path

**Branch:** `feat/ts-modular-monolith-phase1`  
**Last verified:** 2026-12-08  
**Rule:** effort is stated in engineer-days, not calendar commitments. A gate opens only when its
exit criteria are demonstrated with evidence.

Full implementation inventory and reproduction commands:
[`IMPLEMENTATION_STATUS_AND_TESTING.md`](./IMPLEMENTATION_STATUS_AND_TESTING.md).

## 1. Where the implementation actually stands

### Verified in this branch

- Domain: fail-closed routing, spend caps, tenant isolation, venus evidence grading, sign-off hash
  matching.
- Semantic core: pinned `reveta.semantic/0.1.0`; the pin is enforced by a test that recomputes
  git blob SHAs.
- Finance engine: integer minor-unit money, CSV import with line-level rejections, deterministic
  reconciliation with exceptions, cash forecast and scenario comparison, brief figures with
  `sourceRowRefs`; served by `POST /v1/finance/reconcile`. Pure domain logic, so it is reused by any
  future industry module rather than buried in an app.
- Orchestration: Mastra and Hermes bridge adapters behind `AgentRuntimePort`; byte-stable system
  prompt; abort signal threaded from HTTP disconnect to the provider stream.
- Providers: provider-aware routing plus a real OpenAI-compatible streaming executor, so Ergo on
  Bedrock, OpenRouter, vLLM/SGLang, Ollama or an AgentCore Harness endpoint all use one seam.
- Benchmark: deterministic acceptance + cost-per-completed-task harness for pre-adoption comparison.
- API: token-gated tenant guard, SSE turn flow, evidence/amend/sign-off/assess/context endpoints;
  cross-tenant reads return `404` instead of leaking existence via `500`.
- Persistence: forward-only checksummed SQL migrations, a one-shot migration service in Compose,
  optional boot migration (`AURA_AUTO_MIGRATE=1`), pgvector HNSW index.
- Build: package exports resolve to `dist` in production and `src` under the `development`
  condition; the built API boots and serves the finance route with no source imports.
- Web: demo console with chat, finance brief with row provenance, and evidence/sign-off panels.
- Deploy: Compose with pgvector Postgres → migrate → API/worker → web; API healthcheck.

### Test evidence (run locally on Node 24.23.0, pnpm 12.15.0)

| Suite | Result |
|---|---|
| `@aura/contracts` | 3 passed |
| `@aura/domain` | 17 passed (routing, spend, evidence + finance) |
| `@aura/semantic-core` | 7 passed (4 semantic + 3 contract-pin) |
| `@aura/agent-core` | 9 passed (runtime, executor, benchmark) |
| `@aura/db` | 4 passed (migration runner) |
| `@aura/api` E2E | 5 passed (governed flow, finance, token auth) |
| Typecheck | 8/8 workspaces clean |
| Build | `pnpm --filter "@aura/api..." run build` exits 0 |

45 tests total. `@aura/infra` remains a thin adapter wrapper with no unit tests.

## 2. What "previewable demo" means

A demo someone can open from a link and understand in five minutes:

1. Pick a workspace and ask a finance/operations question.
2. See a streamed answer that cites source rows and shows the semantic snapshot it used.
3. See the run appear in an evidence list with model, provider, duration and token counts.
4. Amend the value estimate and sign off; watch the grade move to `value_claim_ready`.
5. Reopen the same workspace after a restart and see the same state.

Steps 1–5 now exist in the API and the UI. The remaining blockers to a **public** link are narrower
than before:

| Blocker | Why it still matters | Effort |
|---|---|---|
| No per-user session / OIDC | A shared bearer token proves the caller belongs, not who they are; role separation is header-declared | 1.5–2 days |
| Live Postgres + container path unverified on this host | Migration runner is unit-tested; Compose was not executed here (no Docker available) | 0.5 day |
| Finance brief not persisted as evidence | Numbers are reproducible but not yet an auditable ledger record | 1 day |
| Paid routes fail closed | Demo uses the `test` tier; no budget authorizer/reservation is wired | 1–2 days |
| No web E2E | The console typechecks; the click-path is untested | 0.5–1 day |

## 3. Two demo tracks

### Track A — Governed evidence demo (shareable behind the token)

**Delivered in this slice.** Migrations, token-gated tenant scope, real evidence/sign-off UI and a
working production build path. Remaining for an *external* share: OIDC/session identity at the front
door, one executed Compose bring-up, and a web E2E.

What it proves: the governed loop, evidence grading and tenant isolation. What it does not prove:
deterministic finance correctness on customer data.

### Track B — Finance & Operations Brief (commercially meaningful)

**Core engine delivered in this slice.** `packages/domain/src/finance/` implements:

- CSV ledger/bank import with explicit currency and line-level rejection reasons.
- Integer minor-units arithmetic; no floating point in totals.
- Deterministic reconciliation with tie-breaks independent of row order, and an exceptions list.
- Multi-month cash forecast with lowest-point detection and scenario ranking.
- Every brief figure carries `sourceRowRefs` back to exact CSV rows.
- Golden-style tests: identical inputs → identical totals; unmatched rows visible; precision loss
  rejected.

Remaining for a customer-facing brief: persist input digest + brief as an evidence record, export
(PDF/CSV), and validate column mappings against real customer exports.

**Recommendation:** run Track B on a real (redacted) ledger next; it is the wedge a prospective
customer will judge. Do not wait for the full G1 surface (SSO, artefact versioning, WCAG) before
showing the governed loop.

## 4. Updated execution priorities

### P0 — before any external share

1. Front-door identity: OIDC/session, or an authenticated reverse proxy that injects a fixed tenant
   and strips caller-supplied scope headers.
2. Execute `docker compose … up --build` once on a Docker host and confirm migrate → API → web.
3. Persist the finance brief and its input digests to `evidence_ledger`; link figures to rows.
4. One web E2E: create thread → stream → load run → amend → sign off.

### P1 — the commercial wedge

5. Budget authorizer + `DrizzleSpendRepository` reservation/settlement so paid tiers work with caps.
6. Memory retrieval: embedding writer/reader and tenant-scoped ANN search over `memory_chunks`.
7. Hermes bridge endpoints in the Python gateway (`/v1/aura/turn`, `/v1/aura/approval`) plus an
   adapter contract test; keep the adapter opt-in until then.
8. Brief export and customer column-mapping profiles.
9. Local-first provider setup (Ollama/vLLM) with truthful connection states and no silent cloud
   fallback.

### P2 — governed scale

10. Durable run lifecycle (leases/fencing tokens, transactional outbox) on pg-boss.
11. Capability registry with typed I/O and risk levels.
12. OpenTelemetry traces correlated with run IDs; redacted logs.
13. Ergo benchmark suite (30 tasks) and a per-tenant residency policy before enabling it.

### Explicitly not now

- AgentCore Runtime/Gateway/Memory as platform dependencies (see the Ergo/AgentCore assessment).
- Voice, connectors, enterprise SSO and domain templates before the finance wedge is credible.
- Reworking the architecture around any single model release.

## 5. Known risks

- **Demo identity is a shared token, not a user session.** Anyone with the token can choose any
  tenant through headers; keep it behind an authenticated proxy for anything shared.
- **Spend-cap transaction path is untested against a live database** even though the repository
  exists.
- **No budget authorizer exists**, so every paid route refuses by design; a demo must use the test
  tier or a deliberately configured live endpoint.
- **Migrations were not executed against a live pgvector instance in this working tree**; the SQL and
  runner are reviewed and unit-tested, but the Compose bring-up is the acceptance step.
- **EU data residency**: Ergo on Bedrock is Global-only in EU regions; self-host or keep EU tenants
  on an EU-resident provider.
- **Provider parity** between Python `venus-evidence` and the TypeScript port is still unverified
  (Gate 2).

## 6. Verification commands

```bash
# from the repository root, with a working Node 24+ and pnpm 12
pnpm --filter "@aura/api..." run build
pnpm -C packages/contracts run test
pnpm -C packages/domain run test
pnpm -C packages/semantic-core run test
pnpm -C packages/agent-core run test
pnpm -C packages/db run test
pnpm -C apps/api run test
pnpm -C packages/contracts run typecheck
pnpm -C packages/domain run typecheck
pnpm -C packages/semantic-core run typecheck
pnpm -C packages/agent-core run typecheck
pnpm -C packages/db run typecheck
pnpm -C packages/infra run typecheck
pnpm -C apps/api run typecheck
pnpm -C apps/web run typecheck
```
