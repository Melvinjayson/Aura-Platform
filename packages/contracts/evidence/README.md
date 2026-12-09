# Shared evidence contracts

Canonical, cross-runtime artifacts for the evidence layer.

## `venus-evidence.v1.json`

One `venus.evidence.v1` record containing every field the schema captures: a priced API call with
provider-reported cost, a retried API error, a successful and a denied tool call, a human approval,
a provisional route suggestion, human-supplied value figures, and the resulting computed savings.

It is produced by **both** implementations from the same event script:

- Python: `plugins/venus-evidence/evidence.py` (the schema owner), checked by
  `scripts/venus-evidence-parity.py` (stdlib only) and by `tests/plugins/test_venus_evidence_parity.py`.
- TypeScript: `@aura/domain` (`packages/domain/src/evidence/venus-evidence.ts`), asserted in
  `packages/domain/tests/venus-evidence-parity.test.ts`.

A change to either producer that is not mirrored by the other fails that runtime's own suite. That
is the parity gate: neither side can quietly fork `venus.evidence.v1` into its own dialect.

Check both sides:

```bash
python3 scripts/venus-evidence-parity.py   # exits 1 and prints the drifting fields
pnpm --filter @aura/domain test
```

Regenerate deliberately after an agreed schema change:

```bash
UPDATE_VENUS_FIXTURE=1 pnpm --filter @aura/domain test
```

Then update the Python producer and its test in the same change, and review the diff of this file:
every field that moved is a decision about what a run claims, not an implementation detail.
