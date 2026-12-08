-- Aura modular monolith, initial schema (Drizzle: packages/db/src/schema.ts).
-- Idempotent: safe to run repeatedly; the migration runner also records a checksum.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL,
  workspace_id text NOT NULL,
  user_id text NOT NULL,
  title text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS threads_scope_idx
  ON threads (tenant_id, workspace_id, updated_at);

CREATE TABLE IF NOT EXISTS messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL,
  workspace_id text NOT NULL,
  thread_id uuid NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
  role text NOT NULL,
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS messages_thread_scope_idx
  ON messages (tenant_id, workspace_id, thread_id, created_at);

CREATE TABLE IF NOT EXISTS evidence_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL,
  workspace_id text NOT NULL,
  run_id text NOT NULL,
  record_kind text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS evidence_run_scope_idx
  ON evidence_ledger (tenant_id, workspace_id, run_id, created_at);

CREATE TABLE IF NOT EXISTS spend_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL,
  workspace_id text NOT NULL,
  thread_id text NOT NULL,
  day text NOT NULL,
  model text NOT NULL,
  reserved_usd double precision NOT NULL,
  actual_usd double precision,
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS spend_scope_day_idx
  ON spend_ledger (tenant_id, workspace_id, day);

CREATE TABLE IF NOT EXISTS memory_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL,
  workspace_id text NOT NULL,
  thread_id text,
  content text NOT NULL,
  embedding vector(1536),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS memory_scope_idx
  ON memory_chunks (tenant_id, workspace_id);

CREATE INDEX IF NOT EXISTS memory_chunks_embedding_idx
  ON memory_chunks USING hnsw (embedding vector_cosine_ops);
