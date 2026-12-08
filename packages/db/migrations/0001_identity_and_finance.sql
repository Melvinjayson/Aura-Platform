-- Private-preview identity and finance evidence.
-- Forward-only. Applied once; the runner refuses to re-run an edited file.

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  password_hash text NOT NULL,
  display_name text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS users_email_idx ON users (email);

CREATE TABLE IF NOT EXISTS tenant_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  tenant_id text NOT NULL,
  workspace_id text NOT NULL,
  role text NOT NULL DEFAULT 'member',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS tenant_memberships_identity_idx
  ON tenant_memberships (user_id, tenant_id, workspace_id);

CREATE INDEX IF NOT EXISTS tenant_memberships_user_idx
  ON tenant_memberships (user_id);

-- One brief per (tenant, workspace, deterministic fingerprint). The fingerprint is the run_id,
-- so an identical replay cannot append a second ledger record.
CREATE UNIQUE INDEX IF NOT EXISTS evidence_finance_brief_idx
  ON evidence_ledger (tenant_id, workspace_id, run_id)
  WHERE record_kind = 'finance_brief';

CREATE INDEX IF NOT EXISTS evidence_finance_approval_idx
  ON evidence_ledger (tenant_id, workspace_id, run_id, created_at)
  WHERE record_kind = 'finance_approval';

-- One row per position in an approval chain: two concurrent approvals cannot fork the chain.
CREATE UNIQUE INDEX IF NOT EXISTS evidence_finance_approval_seq_idx
  ON evidence_ledger (tenant_id, workspace_id, run_id, ((payload->>'sequence')))
  WHERE record_kind = 'finance_approval';
