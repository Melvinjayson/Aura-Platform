# Delivery Priorities and Demo Path

**Branch:** `feat/ts-modular-monolith-phase1`  
**Last verified:** 2026-12-08  
**Rule:** effort is stated in engineer-days, not calendar commitments. A gate opens only when its
exit criteria are demonstrated with evidence.

## 1. Where the implementation actually stands

### Verified in this branch

- Domain: fail-closed routing, spend caps, tenant isolation, venus evidence grading, sign-off hash
  matching.
- Semantic core: pinned `reveta.semantic/0.1.0`; the pin is now enforced by a test that recomputes
  git blob SHAs (previously asserted only in prose).
- Orchestration: Mastra and Hermes bridge adapters behind `AgentRuntimePort`; byte-stable system
  prompt.
- Providers: provider-aware routing plus a real OpenAI-compatible streaming executor, so Ergo on
  Bedrock, OpenRouter, vLLM/SGLang, Ollama or an AgentCore Harness endpoint all use one seam.
- Benchmark: deterministic acceptance + cost-per-completed-task harness for pre-adoption comparison.
- API: tenant guard, SSE turn flow, evidence/amend/sign-off/assess/context endpoints; cross-tenant
  reads now return `404` instead of leaking existence via `500`.
- Web: one minimal page that creates a thread and renders streamed text.
- Deploy: compose file with pgvector Postgres, API and web images.

### Test evidence (run locally on Node 24.23.0, pnpm 12.15.0)

| Suite | Result |
|---|---|
| `@aura/contracts` | 3 passed |
| `@aura/domain` | 5 passed |
| `@aura/semantic-core` | 7 passed (4 semantic + 3 contract-pin) |
| `@aura/agent-core` | 9 passed (runtime, executor, benchmark) |
| `@aura/api` E2E | 1 passed |
| Typecheck | 8/8 workspaces clean |

`@aura/db` and `@aura/infra` still have no tests; that is the largest untested surface.

## 2. What "previewable demo" means

A demo someone can open from a link and understand in five minutes:

1. Pick a workspace and ask a finance/operations question.
2. See a streamed answer that cites source rows and shows the semantic snapshot it used.
3. See the run appear in an evidence list with model, provider, duration and token counts.
4. Amend the value estimate and sign off; watch the grade move to `value_claim_ready`.
5. Reopen the same workspace after a restart and see the same state.

The current build can do (1), (2) partially and (3)–(5) via API, but **not** safely over a public
link. Three blockers make an external demo irresponsible today:

| Blocker | Why it blocks sharing | Effort |
|---|---|---|
| Header-based tenant identity | Anyone can set `x-aura-tenant-id`; no real session auth | 1–1.5 days |
| No migrations / drizzle config | PostgreSQL mode has schema but no created tables or migration runner | 1–1.5 days |
| Minimal UI | No evidence panel, no sign-off flow, no sources view; not presentable | 2–3 days |
| Package exports point at `src/*.ts` while `apps/api` starts `dist/main.js` | Production container path is unproven | 0.5–1 day |
| Paid routes fail closed | Demo only works on the `test` tier or with a configured live endpoint | 0.5 day (config) |

## 3. Two viable demo tracks

### Track A — Governed evidence demo (fastest shareable)

**~5–6 engineer-days.** Single-tenant deployment, real model behind the existing executor, evidence
and sign-off visible in the UI.

1. Migrations + compose bring-up; persistence survives restart (1–1.5d).
2. Replace header trust with a server-issued session for the demo (or terminate at an authenticated
   reverse proxy with a fixed tenant) (1–1.5d).
3. Real UI: chat, source citations, run/evidence list, value amendment + sign-off (2–3d).
4. Deploy one instance with a live provider key; seed a synthetic finance brief (0.5d).

What it proves: the governed loop, evidence grading and tenant isolation. What it does not prove:
deterministic finance correctness.

### Track B — Finance & Operations Brief (commercially meaningful)

**~10–13 engineer-days**, including Track A.

Add `packages/finance-engine`:

- CSV ledger/bank import with explicit currency and period validation.
- Integer minor-units / decimal arithmetic; no floating point in totals.
- Deterministic reconciliation matching with an explicit exceptions queue.
- Six-month cash forecast and two-option scenario comparison.
- Every figure carries `sourceRowRefs` back to exact CSV rows.
- Golden-file tests: identical inputs → identical totals; unmatched rows visible.

This is the wedge the PRD calls the largest P0 gap, and the thing a prospective customer will judge.

**Recommendation:** build Track A first to start conversations, then Track B immediately. Do not
wait for the full G1 surface (SSO, artefact versioning, WCAG) before showing the governed loop.

## 4. Updated execution priorities

### P0 — before any external share

1. Migrations and a repeatable `docker compose up` path (schema → tables → seed).
2. Real session identity for the demo; header trust stays internal-only.
3. Production import path fixed and smoke-tested in the container (not just `tsc`).
4. Evidence + sign-off UI.
5. A single live provider configuration with explicit cost caps.

### P1 — the commercial wedge

6. `packages/finance-engine` with golden-file reconciliation tests.
7. Brief generation with row-level provenance and export.
8. Approvals table with action hash, role separation, expiry and single use.
9. Local-first provider setup (Ollama/vLLM) with truthful connection states and no silent cloud
   fallback.

### P2 — governed scale

10. Durable run lifecycle (10 states, leases/fencing tokens, transactional outbox) on pg-boss.
11. Capability registry with typed I/O and risk levels.
12. OpenTelemetry traces correlated with run IDs; redacted logs.
13. Ergo benchmark suite (30 tasks) and a per-tenant residency policy before enabling it.

### Explicitly not now

- AgentCore Runtime/Gateway/Memory as platform dependencies (see the Ergo/AgentCore assessment).
- Voice, connectors, enterprise SSO and domain templates before the finance wedge is credible.
- Reworking the architecture around any single model release.

## 5. Known risks

- **Tenant identity is spoofable** in the current API; do not expose it publicly.
- **Database repositories are untested**, including spend-cap transactions.
- **No budget authorizer exists**, so every paid route refuses by design; a demo must use the test
  tier or a deliberately configured live endpoint.
- **No paid-tier pricing/limits enforcement** at the HTTP boundary.
- **EU data residency**: Ergo on Bedrock is Global-only in EU regions; self-host or keep EU tenants
  on an EU-resident provider.
- **Provider parity** between Python `venus-evidence` and the TypeScript port is still unverified
  (Gate 2).

## 6. Verification commands

```bash
# from the repository root, with a working Node 24+ and pnpm 12
pnpm -C packages/contracts run test
pnpm -C packages/domain run test
pnpm -C packages/semantic-core run test
pnpm -C packages/agent-core run test
pnpm -C apps/api run test
pnpm -C packages/domain run typecheck
pnpm -C packages/agent-core run typecheck
pnpm -C apps/api run typecheck
pnpm -C apps/web run typecheck
```
