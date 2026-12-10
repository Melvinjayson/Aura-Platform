# Aura Platform — Private Preview

**Status:** Working private preview (not a general release)  
**Date:** 9 December 2026

Aura turns a finance and operations question into a **reproducible, auditable result that a named
person approves**. This preview demonstrates that loop end to end on your own ledger and bank data:
sign in, compute a reconciliation and brief, store the evidence, and record an approval that can be
verified later — including after the service restarts.

---

## 1. What you can do in the preview

1. **Sign in** with your own account. The workspace you see is derived from your stored membership,
   not from anything you type into the request.
2. **Paste or upload a ledger CSV and a bank CSV.** A sample is pre-filled so the flow can be tried
   immediately.
3. **Compute and persist a finance brief.** Aura reconciles the two files, lists matches, unmatched
   rows and exceptions, and writes the result to the evidence ledger.
4. **Inspect the evidence.** The brief shows its unique id, calculation version, source-file
   digests, row counts, and the exact source rows behind each figure.
5. **Record a decision** — approve, reject, or request more information — with a note. Decisions are
   append-only and linked into a tamper-evident chain.
6. **Reopen the evidence later.** The same brief and approval history can be read back after a
   restart, and the chain is re-verified on every read.

No language model is involved in producing the numbers. The brief is computed by a deterministic
finance engine, which is what makes it reproducible.

---

## 2. Why the result is auditable

Every persisted brief carries:

| Evidence | What it proves |
|---|---|
| **Brief id** (SHA-256 input fingerprint) | Identical inputs always produce the same id; a changed byte in a source file produces a different one. Re-running an identical request returns the stored brief instead of creating a duplicate. |
| **Source digests and row counts** | Exactly which ledger and bank files were used, and how many rows were accepted or rejected. |
| **Calculation version** | Which version of the finance rules produced the figures. |
| **Source row references per figure** | Each headline number points back to the rows it came from. |
| **Approval chain** | Each decision links to the brief and to the previous decision; editing, deleting or reordering a decision invalidates the chain. |
| **Creator, actor and timestamps** | Who produced the brief and who approved it, and when. |

Briefs and approvals live in the same evidence ledger as agent runs, so there is one audit
authority rather than two systems that can disagree.

---

## 3. Security and data separation

- **Verified identity.** Passwords are stored with scrypt hashing; sessions are signed tokens.
- **Tenant scope comes from stored membership.** On every request the service reloads the user and
  their workspace membership. Caller-supplied tenant or workspace headers are ignored in this mode.
- **Cross-tenant access returns “not found.”** A user from another workspace cannot read your brief,
  and the response does not confirm that it exists.
- **Production safeguards.** The service refuses to start in production without a strong session
  secret and a durable database. Shared-token and header-based modes exist only for local demos.
- **Durable storage.** The preview runs the real PostgreSQL schema and migration files, including
  the pgvector extension, and data survives a full service restart.

### Current boundaries

This is a private preview, so a few enterprise features are intentionally not included yet:

- Single sign-on (OIDC/SSO), email verification, password reset and multi-factor authentication.
- Immediate session revocation on password change (removing a membership already takes effect
  immediately).
- The containerised deployment has been built, migrated and exercised on a Docker runner in
  continuous integration, but not yet on your infrastructure or with your data.
- Paid model routing is fail-closed; the preview uses the labelled demo model route for conversation.
- The external model benchmark is the next gate; DataFoundry/Venus contract parity is now covered by
  a shared golden record that both runtimes assert against.

We will agree the access model, data-residency region and identity provider with you before any
external user is invited.

---

## 4. What has been verified

| Check | Result |
|---|---|
| Automated test suites | 67 tests passing across six packages |
| Type checks | 8 of 8 packages clean |
| Production builds | API and web console build successfully |
| Full Docker Compose deployment | Built, migrated, restarted and verified on a Docker runner |
| Browser journey | Passed in the deployed console: sign up → persist brief → approve → reload |
| End-to-end preview smoke test | Passed against the compiled API |

The Compose run uses PostgreSQL 17 with pgvector and the same forward-only migrations. It confirms
the `migrate` job exits cleanly after applying both migrations, the API reports PostgreSQL storage
and session auth, the finance brief/approval journey passes over HTTP, and the same brief, approval
and valid chain are still readable after the API container is restarted. A second workspace receives
“not found” throughout.

The browser journey runs against the deployed console, not the API directly: it creates an account,
computes and persists a brief from the sample statements, approves it, reloads the page, and checks
that the approval and a verified chain are still shown. Screenshots are kept with the evidence.

The smoke test exercises the exact client journey and confirms:

- an unauthenticated caller is rejected, even when it supplies someone else’s tenant headers;
- the signed-in user’s workspace comes from their membership;
- a brief is persisted and a replay returns the stored record rather than a duplicate;
- the approval chain verifies after being recorded;
- the same brief, approval and valid chain are readable after a full process restart;
- a second workspace receives “not found” when requesting the brief.

---

## 5. How to try it

**Hosted preview:** open the web console, create the first account for the workspace (or sign in if
one exists), then use the pre-filled sample CSVs and select **Compute & persist brief**.

**Self-hosted / technical contact:** the preview runs either with Docker Compose (PostgreSQL +
pgvector) or, on a machine without Docker, with an embedded PostgreSQL engine that executes the same
migration files. One command builds the stack up locally, drives the console and the API, restarts
the API and verifies persistence:

```bash
pnpm --filter "@aura/api..." run build
pnpm --filter @aura/web... run build
node scripts/aura-local-stack.mjs
```

API-only smoke (no web build needed): `node scripts/aura-preview-smoke.mjs`.

Configuration is documented in `deploy/modular-monolith/.env.example`. The only required setting in
production is a session secret of at least 32 characters plus a durable database location.

---

## 6. Next milestones

1. Single sign-on and enterprise identity, plus session revocation.
2. One deployment on your infrastructure, with your data and residency requirements.
3. Durable background jobs with recovery and at-most-once execution (scheduled briefs).
4. The governed model benchmark, with residency-aware routing and recorded cost, latency and
   quality results.

---

## 7. Feedback we are looking for

- Does the brief contain the numbers and source references your reviewers need?
- Is the approval flow acceptable to your finance and operations controls?
- Which identity provider and data-residency region should the preview use?
- Which real ledger/bank export should we validate the column mapping against next?
