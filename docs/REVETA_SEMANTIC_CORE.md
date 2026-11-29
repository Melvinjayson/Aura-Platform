# Reveta Semantic Core v0.1 — cross-product contract

Status: proposed implementation on feature/shared-ontology-v0; synthetic local pilot only. DataFoundry is the contract owner; Reveta OS approval is still required for canonical adoption. Aura and Venus consume immutable versioned snapshots; neither is a competing ontology authority. No production, external model or automatic memory write is enabled.

## Boundaries
- Registry: entity types, directed relationship types and endpoint constraints, epistemic status, classification, licence tiers.
- JSON Schema: strict wire shape, stable IDs within a tenant/workspace, source references, observedAt (valid observation) and recordedAt (known to the system). Corrections require a new exported snapshot; bitemporal persistence/version histories are future work.
- Runtime: reject duplicate/dangling references, invalid timestamps, incompatible edge types, lineage cycles, non-Insight-derived artifacts, licence/frame changes and classification downgrades. Provenance sources must resolve; source self-reference is a technical bootstrap, not independent verification.
- Read scope: exact tenant/workspace, explicit trusted source allowlist, classification cap, recorded-at cutoff; no hidden endpoints or lineage descendants. This is local filtering, not authentication. IDs and content are untrusted; no instructions or model authority are inferred. Synthetic marker is not proof of data origin; never supply real data.
- License handling: conservative equal-tier derivative policy; L-01 and L-04 cannot be derivative parents. Commercial purpose, revocation, licensing interpretation and verified provenance require separate policy enforcement. No derived-output permission is granted by this snapshot.
- Decisions, approvals, scenarios, outcomes and learning proposals are distinct typed entities. A relationship is not proof of approval, causality or truth. Venus RCI remains governed by its own approval ledger; no policy activation from graph writes.
- No storage service, multi-user API, graph DB, entity resolution, production auth, or continuous synchronization in v0. Do not claim these exist.

## Integration
1. DataFoundry validates and exports the synthetic fixture. Contract assets are copied byte-for-byte into consumer repositories on matching branches.
2. Aura explicitly loads an approved local snapshot, filters it and returns structured data for human/operator review. No Hermes core changes or automatic prompt injection.
3. Venus knowledge-graph validates and filters the same snapshot. Its typed graph projection is available for a bounded pilot; existing knowledge adapter and RCI behavior stay unchanged unless explicitly wired and verified.
4. Review cross-product parity, tenant isolation and approval boundary before any integration with real customer information. Future work: persisted event history, auth, source verification, licence scope, migrations, typed decision/RCI reference binding, and production readiness.
5. Update registry/schema/fixtures together and pin the DataFoundry commit in consumer release manifests. Do not edit consumer copies independently.

## Acceptance gates
- Both language runtimes accept the same fixture and reject malformed graph, unknown version, non-synthetic mode, missing provenance, invalid lineage, scope mismatch and future records.
- Read-only views expose no blocked source or edge and no hidden lineage descendant.
- No changes to main or deployments. Unit tests must be run and full product CI must pass before merge.
- First end-to-end proof: one capacity allocation decision, shared evidence IDs, human approval through existing Venus mechanisms, measured outcome and a reviewed learning proposal. No invented customer evidence.

## Aura operator invocation
From repo root: `python contracts/semantic/aura_context.py contracts/semantic/fixture.json --tenant demo-tenant --workspace demo-workspace --source src-1 --max-classification internal --as-of 2026-11-29T00:00:00Z`. Run unit tests with `python -m unittest discover -s contracts/semantic -p 'test_*.py'`. This is an explicit operator CLI and importable adapter, not wired into Hermes tools, profile context or memory. Do not feed arbitrary snapshot text into the system prompt. Future integration must use authenticated profile/workspace mapping and a reviewed plugin or skill seam.

The upstream.json file pins the DataFoundry contract commit and blob IDs. The adapter can also be imported as `contracts.semantic.aura_context` from the repository root. The explicit CLI is suitable for a human-approved local context inspection; there is no automatic Hermes registration, no access to profiles or production data, and no agent write capability. The CLI smoke test runs via the same unittest discovery command.
