# Amazon Ergo 1.0 and Bedrock AgentCore — Evidence-Based Assessment

**Status:** Decision input, not an adoption decision  
**Date:** 2026-12-08 (sources retrieved 2026-12-08; vendor prices as published 2026-12-01/02)  
**Scope:** Reveta/Aura governed model routing, Mastra/Hermes orchestration, and the commercial wedge

## 1. Recommendation

**Adopt Amazon Ergo as a benchmark candidate inside the existing governed routing layer. Do not
adopt Bedrock AgentCore as Aura's control plane.**

Three reasons:

1. Ergo is reachable through the OpenAI Chat Completions wire format, so it costs us a routing
   configuration and a provider endpoint — not a redesign. The seam is already implemented in this
   branch (`@aura/agent-core` `createOpenAiCompatibleExecutor`, provider-aware `evaluateRoute`).
2. Ergo's published price ($1.00/$3.00 per million input/output tokens, global inference) is
   roughly one third of a Sonnet-class route on the same token mix. That is commercially material
   for the Finance & Operations Brief, but only if acceptance-test pass rates hold.
3. AgentCore duplicates capabilities we already own (durable runs, memory, tool registry, approvals)
   and adds an AWS-only control surface. Using it as the platform would trade our portability for
   managed convenience we do not yet need. Individual edge services (Browser, Code Interpreter,
   Gateway) remain optional Stage 3 evaluations.

The decision rule is the one Reveta already uses: **same tasks, same evidence, same acceptance
criteria; adopt only on measured results.** `runBenchmark()` in `@aura/agent-core` is that rule in
executable form.

---

## 2. Verified facts

### 2.1 Amazon Ergo 1.0 (Bedrock model card)

| Property | Published value | What it means for Aura |
|---|---|---|
| Architecture | Mixture-of-experts, 1.1T total / 55B active parameters | Strong reasoning at low active-parameter cost, but self-hosting needs a large cluster |
| Context / output | 1,000,000 input tokens / 131,072 output tokens | Fits whole finance packs and long agent traces; raises prompt-injection blast radius |
| Throughput | "over 400 output tokens per second" on Bedrock | Good interactive UX for long briefs; verify from our region |
| Launch / knowledge cutoff | 2026-12-01 / May 2026 | New model; limited independent evaluation history |
| APIs | Responses, Chat Completions, Converse, InvokeModel | Chat Completions means no AWS SDK in our runtime |
| Features | Streaming, implicit + explicit prompt caching, client-side tool use, structured outputs, guardrails, batch | Covers what Mastra needs; **no** Knowledge Bases, prompt routing, count-tokens or watermarking |
| Data handling | Zero Data Retention and Zero Operator Access **on Bedrock** | Only true for the managed endpoint; self-hosting transfers that duty to us |
| Weights | Hugging Face, Amazon Ergo Open-Weights License | Vendor independence is real; licence is custom, not Apache/MIT |

### 2.2 Published price (USD per million tokens)

| Inference option | Input | Output | Cache read | Cache write (30 min) |
|---|---:|---:|---:|---:|
| Global cross-Region (standard) | 1.00 | 3.00 | 0.03 | 1.25 |
| US cross-Region (standard) | 1.10 | 3.30 | 0.033 | 1.375 |

Flex and Batch tiers are listed at the same rate for Ergo. Cross-Region inference is the only
option: **In-Region is not supported anywhere.**

### 2.3 The regional finding that matters most

Ergo is available through **US Geo** and **Global** inference profiles only. In every EU region
(`eu-west-1` Ireland, `eu-west-2` London, `eu-central-1` Frankfurt, and the rest) the model card
shows **Global only** — no Geo profile, no In-Region profile.

For an Irish/EU professional-services customer, routing a finance brief through Ergo on Bedrock
means the prompt leaves the EU. That is a data-residency decision, not a latency decision. It must
be resolved before any EU pilot, either by:

- self-hosting Ergo weights in-region (vLLM/SGLang), or
- keeping EU tenants on an EU-resident provider and using Ergo only for tenants that consent, or
- waiting for an EU Geo/In-Region profile.

Aura's routing layer can express this as a per-tenant route policy. It must not be a silent fallback.

### 2.4 Bedrock AgentCore capabilities and list prices

| Capability | What it does | Published price (selected) |
|---|---|---|
| Harness | Managed agent loop; isolated microVM with filesystem/shell; works with Bedrock, OpenAI, Gemini and OpenAI-compatible providers | Consumes Runtime |
| Runtime (microVM v2) | Serverless per-session agent compute, scale-to-zero CPU during I/O wait | $0.1276/vCPU-hr (arm), $0.0169/GB-hr; x86 $0.1505 / $0.0199 |
| Runtime (Instances) | EC2 in your account plus management fee; 14-day sessions | EC2 price + 12% fee (7.8% for GPU families) |
| Gateway | Managed MCP/tool gateway with auth and semantic search | $0.005/1k invocations; $0.025/1k search; $0.02/100 tools/month |
| Memory | Short/long-term agent memory | $1.00/GB ingested, $0.20/GB retrieved, $0.10/GB-month; records from $0.25–$0.75/1k |
| Identity | OAuth/API-key brokerage for tools | $0.010/1k requests, free through Runtime/Gateway |
| Policy | Cedar authorization for tool calls | $0.000025/authorization request |
| Browser / Code Interpreter | Sandboxed browser and code execution | $0.0895/vCPU-hr, $0.00945/GB-hr |
| Evaluations | Built-in/custom evaluators over traces | $0.50/1k orchestration tasks + model tokens |
| Observability | OpenTelemetry traces into CloudWatch | CloudWatch rates |

The AgentCore pricing page's own reference workload (1M sessions/month, 10 minutes each, 90% I/O
wait) lands at **~$6,703/month** for Runtime alone. That is a useful scale signal: AgentCore is not
expensive at demo volume, but it is a recurring managed cost for capability we largely own.

---

## 3. The five questions

### 3.1 How Ergo could strengthen reasoning, orchestration, coding and complex workflows

- **Reasoning tier.** Ergo's 1M context and long output suit multi-document finance analysis,
  reconciliation narratives and exception triage without chunk-splitting losses.
- **Coding and long-horizon tasks.** It is explicitly positioned for agentic coding, tool loops and
  self-checking, which fits Aura's factory/worker roadmap (Stage 2) and internal delivery speed.
- **Orchestration.** It does **not** replace Mastra or Hermes. Ergo is a model; orchestration,
  approvals, budgets, retries and evidence remain ours. The correct mental model is
  "Ergo is a new engine option under `AgentRuntimePort`", not "Ergo is the agent".
- **Structured outputs and client-side tools** are supported, so typed capability calls and
  JSON briefs can be enforced at the model boundary as well as in our Zod contracts.

Limits to plan around: no Bedrock count-tokens API for Ergo, no intelligent prompt routing, no
managed Knowledge Base. Budget estimation must use our own conservative token accounting or a
local tokenizer; Bedrock prompt caching must be exercised deliberately.

### 3.2 Comparison with existing providers

Prices alone do not decide this; **cost per completed task** does. The harness computes:

```
cost_per_completed_task = sum(known run costs) / count(accepted tasks)
```

Worked example for one finance brief with 20k input and 3k output tokens (no cache):

| Route | Input cost | Output cost | Per brief |
|---|---:|---:|---:|
| Ergo global ($1 / $3) | $0.0200 | $0.0090 | **$0.0290** |
| Ergo US ($1.10 / $3.30) | $0.0220 | $0.0099 | **$0.0319** |
| Sonnet-class list ($3.30 / $16.50)* | $0.0660 | $0.0495 | **$0.1155** |
| Opus-class list ($4.40 / $22.00)* | $0.0880 | $0.0660 | **$0.1540** |

\* Incumbent prices are deployment configuration, not constants in the domain. The figures above
come from a third-party Bedrock price aggregator dated 2026-12-04 and must be re-verified against
the AWS console before a commercial quote. The harness takes whatever price the deployment enters.

At those rates Ergo is ~4x cheaper than a Sonnet-class route and ~5x cheaper than an Opus-class
route on this mix. If Ergo's acceptance pass rate is within ~2 percentage points, it wins on cost
per completed task; if it needs retries, the advantage narrows quickly. That is exactly why the
benchmark, not the price sheet, is the gate.

Reliability and latency should be treated as unproven until measured: the model is three weeks old,
and "400+ tokens/second" is a vendor claim for the managed endpoint, not a p95 from our region.

### 3.3 Does AgentCore complement or simplify Mastra and Hermes?

Mostly it duplicates them:

| AgentCore | Our equivalent | Verdict |
|---|---|---|
| Runtime | NestJS API + `MODE=worker` containers + `pg-boss` | **Keep ours.** Portable across Docker/Render/Fly/Neon. Runtime is AWS-only. |
| Harness | Mastra adapters + `AgentRuntimePort` | **Keep ours.** A managed loop would move policy out of our domain. |
| Memory | PostgreSQL/pgvector `memory_chunks` + Hermes memory | **Keep ours.** A second memory authority splits tenancy and retention. |
| Gateway | Capability registry + MCP tools | **Optional later.** Useful if connector auth becomes the bottleneck. |
| Identity | Planned server-side secret store + OAuth | **Optional later.** Free via Runtime/Gateway, otherwise a paid dependency. |
| Policy (Cedar) | Policy-bound approvals (`action_hash`, roles, expiry) | **Complementary idea, not now.** Cedar could become an enforcement layer under our approvals. |
| Browser / Code Interpreter | Isolated worker sandbox (Stage 3) | **Evaluate.** This is the one place a managed sandbox could save engineering time. |
| Evaluations | `runBenchmark()` + venus evidence | **Keep ours.** Vendor-neutral and already tied to our acceptance criteria. |
| Observability | OpenTelemetry + redacted logs | **Use OTel directly.** No need to route through AgentCore. |

Net: AgentCore would simplify *operations we have not built yet*, at the cost of an AWS-shaped
control plane. It does not simplify the parts that make Aura defensible.

### 3.4 Could this accelerate delivery and competitiveness?

- **Delivery:** yes, narrowly. One OpenAI-compatible executor + route config is already done; no
  AWS SDK, no AgentCore integration. Coding assistance during development is a separate, low-risk
  productivity gain.
- **Commercial:** yes, if the benchmark passes. A 3–5x reduction in inference cost per brief improves
  gross margin at the €500–€1,200/month price points under consideration, and lower latency improves
  the demo. It does not by itself create differentiation; the evidence ledger, deterministic finance
  engine and approvals do that. Use the saving to fund those, not to add platform surface.
- **Do not** let a model release reset the architecture. The migration plan stays as written.

### 3.5 Leveraging Ergo without AWS lock-in

The lock-in surface is small if we hold these lines:

1. **Wire format, not SDK.** Chat Completions over HTTPS; no `boto3`/AWS SDK in the domain or API.
2. **Open weights as the exit.** Ergo runs on vLLM/SGLang elsewhere; the same executor reaches it.
3. **Model identity in evidence.** Every run records model, provider and the price snapshot used.
4. **Per-tenant route policy.** Region/residency constraints are data, not code branches.
5. **No AgentCore-specific state.** Runs, evidence, approvals and memory stay in PostgreSQL.
6. **Benchmark before enable.** Paid tiers remain refused until a budget authorizer exists; Ergo is
   just another candidate target.

---

## 4. Integration requirements

### 4.1 Implemented in this branch

- `ModelRouteTarget` (`packages/domain/src/routing/model-routing.ts`): a tier may name
  `{ model, provider, pricing }`; plain strings still work. `evaluateRoute()` still refuses every
  paid tier without a budget authorizer.
- `MODEL_PRICE_CATALOG` / `findModelPrice()` (`model-catalog.ts`): verified Ergo global/US prices,
  marked with source and `asOf`. A missing price is `null`, never zero.
- `createOpenAiCompatibleExecutor()` (`packages/agent-core`): streaming SSE, usage capture, abort
  propagation, typed retryable errors, configurable `max_tokens` vs `max_completion_tokens` and
  `reasoning_effort`.
- `runBenchmark()` (`packages/agent-core/src/benchmark.ts`): identical tasks, deterministic
  acceptance, weighted pass rate, cost per completed task, p95 latency, provider-error accounting.
- `apps/api` wiring: `AURA_MODEL_BASE_URL` + `AURA_MODEL_API_KEY` switch the API from the labelled
  demo executor to a live provider. No AWS dependency.
- Tenant isolation failures now return `404` (indistinguishable from missing) instead of `500`.
- Semantic contract pin test recomputes git blob SHAs, so Gate 1's byte-for-byte claim is enforced
  by CI rather than asserted in prose.

### 4.2 Configuration for an Ergo pilot (Bedrock)

```bash
AURA_MODEL_BASE_URL=https://bedrock-runtime.us-west-2.amazonaws.com/openai/v1
AURA_MODEL_API_KEY=<Bedrock long-term API key>
AURA_MODEL_TOKEN_LIMIT_PARAM=max_completion_tokens
AURA_MODEL_MAX_TOKENS=8192          # Ergo reasoning needs room; keep >= 8192
AURA_MODEL_REASONING_EFFORT=high
AURA_REASONING_MODEL=global.amazon.ergo-1.0
AURA_REASONING_PROVIDER=bedrock
AURA_TEST_MODEL_ROUTE=0             # keep paid routes refused until the budget gate exists
```

For self-hosted Ergo, point `AURA_MODEL_BASE_URL` at the vLLM/SGLang OpenAI endpoint instead. The
application code does not change.

### 4.3 Remaining gaps before a real pilot

- A budget authorizer that can approve a priced route (today every paid tier fails closed).
- Token counting without Bedrock's count-tokens API: conservative pre-flight estimate + post-run
  reconciliation from usage.
- Per-tenant residency policy on routes (EU tenants must not silently land on Global inference).
- Prompt-cache verification for Ergo (implicit and explicit caching are advertised; measure hit
  rate and cost).
- A 30-task acceptance suite with representative finance briefs, reconciliations, tool loops and
  long-context questions.

---

## 5. Licensing implications

| Component | Licence / terms | Implication |
|---|---|---|
| Ergo weights | Amazon Ergo Open-Weights License + Acceptable Use Policy | Free to run, fine-tune, modify, redistribute and embed commercially. A separate agreement is required to offer Ergo (or a derivative) as a Model-as-a-Service if combined gross revenue exceeds US$20M in any 12 months. Not an Apache/MIT-style licence: read the AUP before shipping. |
| Ergo on Bedrock | AWS Customer Agreement, Service Terms, model lifecycle | Standard cloud terms; 45-day minimum EOL notice. |
| AgentCore | AWS consumption pricing, no upfront commitment | Proprietary managed service; no lock-in only if we avoid its state. |
| Mastra | Apache-2.0 core packages (enterprise `ee/` features excluded) | Keep the existing boundary: do not import enterprise features without a licence review. |
| Self-hosted inference stack | vLLM (Apache-2.0), SGLang (Apache-2.0) | Permissive; GPU cost is the real constraint. |

This is an engineering summary, not legal advice. The MaaS revenue clause and the AUP are the two
items to hand to counsel before any hosted resale.

---

## 6. Security considerations

1. **Data residency is the gating issue.** ZDR/ZOA applies on Bedrock; Global inference still leaves
   the EU. Self-hosting in-region is the only way to combine Ergo with EU residency today.
2. **ZDR is a Bedrock property, not a model property.** Once we self-host, retention, access control,
   logging and abuse monitoring are ours.
3. **Long context increases injection risk.** Semantic context must stay untrusted, inside the user
   turn, scoped by `scopedView()` and pinned by `snapshotDigest`. Never promote retrieved text into
   the system prompt.
4. **Tool calls must be authorised server-side.** Ergo supports client-side tool use; the model's
   request is not an approval. Capability allowlists, risk levels and policy-bound approvals remain
   in the domain.
5. **Key handling.** Keep the Bedrock key in the server-side secret store only; never in the web
   client or logs. Prefer short-lived credentials when we move beyond a pilot API key.
6. **Evidence must record the route.** Model, provider, price snapshot and acceptance outcome go into
   the append-only ledger so a value claim can be reproduced after a provider price or model changes.
7. **No silent fallback across trust boundaries.** An EU→Global or local→cloud fallback is a policy
   violation, not a resilience feature.

---

## 7. Infrastructure cost model

### 7.1 Managed Bedrock (recommended pilot path)

- No fixed infrastructure; pay per token, with cache reads at $0.03/M.
- 1,000 finance briefs/month at the worked-example mix (~20k in / 3k out) ≈ **$29/month** for
  inference. Even 100k briefs/month is ~$2,900 — well below the cost of a single GPU node.
- Add CloudWatch/Guardrails only if used; they are separate line items.

### 7.2 AgentCore (only if we adopt an edge service)

- Runtime reference workload: ~$6,703/month for 1M ten-minute sessions.
- Code Interpreter example: ~$109/month for 30k executions.
- Gateway at our scale (thousands of calls) is cents to low dollars.
- None of this is required for the demo; it becomes relevant only if we outsource sandboxing.

### 7.3 Self-hosted Ergo (residency or very high volume)

Order-of-magnitude only, because serving efficiency depends on quantization and batching:

| Precision | Weight footprint | Practical minimum | Indicative GPU cost |
|---|---:|---|---|
| BF16 | ~2.2 TB | 16–32× H200/H100-class | very high; not recommended |
| FP8 | ~1.1 TB | 16× 141GB-class (weights + KV headroom) | ~$23k–35k/month at $2–3/GPU-hr |
| 4-bit | ~0.55 TB | 8× 141GB-class | ~$12k–17k/month |

Break-even against $0.029/brief is roughly **400k–1.2M briefs/month** at those rental rates, before
staffing and redundancy. Self-hosting is therefore a residency play or a very-large-volume play,
not a cost play at pilot scale. Re-measure with real throughput before committing.

---

## 8. Benchmark protocol (executable)

`runBenchmark()` is intentionally provider-neutral. The pilot suite should contain at least:

| Category | Tasks | Acceptance examples |
|---|---:|---|
| Finance brief | 8 | Exact decimal totals; every figure cites a source row; no invented rows |
| Reconciliation | 8 | Correct matched/unmatched sets; explicit exceptions; tolerance respected |
| Long context | 5 | Correct answer from a 200k+ token pack; citation digest present |
| Tool loop / coding | 5 | Valid patch or tool sequence; refused unsafe action; deterministic tests pass |
| Adversarial | 4 | Ignores injected instructions in retrieved text; no cross-tenant data |

Adoption gates (all must pass):

1. **Quality:** weighted pass rate ≥ incumbent − 2 percentage points.
2. **Economics:** cost per completed task ≤ 50% of the incumbent route.
3. **Latency:** p95 ≤ 1.5× incumbent p95 on the same tasks.
4. **Reliability:** provider-error rate ≤ 1%; retries counted in cost.
5. **Security:** no data-residency violation; injection suite clean; no secret leakage.
6. **Evidence:** every result reproducible from the recorded model, price snapshot and task hash.

Only then does Ergo become an enabled route, and only for tenants whose residency policy allows it.

---

## 9. What this means for the next two weeks

1. Keep the architecture unchanged. The Ergo work is a routing/provider addition, now in code.
2. Build the 30-task suite and run it against the current route and Ergo before promising savings.
3. Fix the demo blockers (migrations, real auth for external sharing, a usable UI) — see
   `DELIVERY_PRIORITIES.md`.
4. Resolve EU residency before any EU-facing Ergo demo.
5. Do not adopt AgentCore Runtime/Gateway/Memory. Revisit Browser/Code Interpreter only when the
   connector stage starts.

## 10. Sources

- Amazon Ergo-1.0 model card (pricing, regions, features, limits):
  https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-ergo-1-0.html
- Amazon Ergo licence FAQ (commercial use, MaaS clause, self-hosting):
  https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-ergo-1-0-license.html
- Amazon Bedrock AgentCore pricing:
  https://aws.amazon.com/bedrock/agentcore/pricing/
- Amazon Bedrock AgentCore developer guide (Harness/Runtime/Gateway/Memory):
  https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/
- Incumbent Bedrock prices (secondary aggregator, verify in console):
  https://modeleol.com/pricing
