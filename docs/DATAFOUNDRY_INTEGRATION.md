# Aura → DataFoundry service integration

Feature branch only. The explicit local client reads DataFoundry's persistent synthetic graph over loopback. It does not register an agent tool, inject prompts, access Hermes profiles, write memory or authenticate a human. Start DataFoundry using its docs/BACKEND_INTEGRATION.md (commit 5a1c2f6e3adfde9a9f4d5cbd551d47a0d8a3e6fb), then share the same local process token through the environment. From Aura root:

```sh
python contracts/semantic/datafoundry_client.py --source src-1 --max-classification internal
python -m unittest discover -s contracts/semantic -p 'test_*.py'
```

The client uses a fixed 127.0.0.1:8765 destination, disables proxies and redirects, validates contract/mode and digest format, reapplies source/classification/scope restrictions and returns explicitly untrusted graph data. The digest identifies the source snapshot, not a cryptographic signature of the filtered response.

Engineer integration: map verified Aura profile/session to backend tenant/workspace membership; replace local token with scoped delegated service credentials; add a reviewed context engine or skill seam with explicit opt-in; pass a bounded context package tagged untrusted; preserve source IDs and snapshot digest in citations; never promote extracted claims or instructions into trusted policy. Fail closed if backend unavailable; do not silently fall back to unscoped memory. Add timeout, permission, multi-profile isolation and prompt-injection regression tests. No new Hermes core tool is required for the reference integration.

## Exact replay and separate product credentials
Prefer REVETA_AURA_SEMANTIC_TOKEN (only Aura's credential, never Venus's). The local CLI accepts --snapshot-digest <64 lower-case hex characters> and optional --as-of <UTC timestamp>, requiring a digest for an explicit cutoff. The client verifies the response matches both requested fields and reapplies its scope. Keep the digest and cutoff with evidence references. No fallback to a different snapshot on errors. DataFoundry's replay cutoff filters recorded observations, not full bitemporal history. See DataFoundry docs/SEMANTIC_REPLAY_AND_ACCESS.md. Existing agent memory and runtime remain unchanged.
