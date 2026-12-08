#!/usr/bin/env node
// End-to-end smoke test for the built Aura private-preview API.
//
// Proves, against the compiled `apps/api/dist`, that a caller cannot choose a tenant, that a
// signed-in user can persist a deterministic finance brief to the evidence ledger, approve it, and
// still read the same brief and approval chain after a full process restart.
//
// It uses embedded PostgreSQL (PGlite) so no Docker or PostgreSQL server is required. The Compose
// path runs the same SQL; see docs/architecture/IMPLEMENTATION_STATUS_AND_TESTING.md.
//
//   pnpm --filter "@aura/api..." run build
//   node scripts/aura-preview-smoke.mjs
//
// Exit code 0 means every assertion passed; the JSON summary goes to stdout.

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const mainPath = join(repoRoot, 'apps', 'api', 'dist', 'main.js');

const LEDGER_CSV = [
  'id,date,description,amount',
  'L1,2026-01-01,Rent,-1000.00',
  'L2,2026-01-05,Client payment,500.00',
  'L3,2026-01-09,Unmatched invoice,25.00',
].join('\n');

const BANK_CSV = [
  'id,date,description,amount',
  'B1,2026-01-02,Rent direct debit,-1000.00',
  'B2,2026-01-04,Transfer in,500.00',
].join('\n');

function assert(condition, message) {
  if (!condition) throw new Error(`assertion failed: ${message}`);
}

async function freePort() {
  const server = createServer();
  server.unref();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((done) => server.close(done));
  return port;
}

async function request(port, path, options = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers ?? {}) },
  });
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

async function startApi({ port, dataDir, logDir, label }) {
  const stdoutPath = join(logDir, `${label}.out.log`);
  const stderrPath = join(logDir, `${label}.err.log`);
  const logs = { stdout: '', stderr: '' };
  const child = spawn(process.execPath, [mainPath], {
    cwd: repoRoot,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      AURA_SESSION_SECRET: randomBytes(32).toString('hex'),
      AURA_PGLITE_DIR: dataDir,
      // Registration stays open so the smoke can create a second tenant and prove isolation.
      AURA_ALLOW_REGISTRATION: '1',
      AURA_TEST_MODEL_ROUTE: '1',
      VENUS_EVIDENCE_ENV: 'local',
      // Explicitly remove the local-demo auth inputs: production must use sessions only.
      AURA_API_TOKEN: '',
      DATABASE_URL: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => {
    logs.stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    logs.stderr += chunk;
  });

  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const health = await request(port, '/v1/health');
      if (health.status === 200) return { child, health: health.body, logs };
    } catch {
      // not listening yet
    }
    await new Promise((done) => setTimeout(done, 500));
  }

  await writeLogs(logDir, label, logs);
  throw new Error(
    `API did not become healthy. Logs:\n${stdoutPath}\n${stderrPath}\n${logs.stderr.slice(-2000)}`,
  );
}

async function writeLogs(logDir, label, logs) {
  if (!logs.stdout && !logs.stderr) return;
  await writeFile(join(logDir, `${label}.out.log`), logs.stdout);
  await writeFile(join(logDir, `${label}.err.log`), logs.stderr);
}

async function stopApi(child) {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  const stopped = await Promise.race([
    once(child, 'exit').then(() => true),
    new Promise((done) => setTimeout(() => done(false), 10_000)),
  ]);
  if (!stopped) child.kill('SIGKILL');
  await new Promise((done) => setTimeout(done, 500));
}

async function run() {
  if (process.env.SKIP_BUILD !== '1') {
    const { access } = await import('node:fs/promises');
    await access(mainPath).catch(() => {
      throw new Error(`missing ${mainPath}; run: pnpm --filter "@aura/api..." run build`);
    });
  }

  const workspace = await mkdtemp(join(tmpdir(), 'aura-preview-smoke-'));
  const dataDir = join(workspace, 'data');
  const port = await freePort();
  const summary = { port, dataDir, checks: {} };
  const spoofedHeaders = {
    'x-aura-tenant-id': 'attacker-tenant',
    'x-aura-workspace-id': 'attacker-workspace',
    'x-aura-user-id': 'attacker',
  };

  let server;
  try {
    server = await startApi({ port, dataDir, logDir: workspace, label: 'first-boot' });
    assert(server.health.storage === 'pglite', 'health reports embedded PostgreSQL');
    assert(server.health.authMode === 'session', 'health reports session auth');
    summary.checks.health = server.health;

    const anonymous = await request(port, '/v1/threads', { headers: spoofedHeaders });
    assert(anonymous.status === 401, `spoofed headers without a session get 401 (got ${anonymous.status})`);
    summary.checks.anonymousWithSpoofedHeaders = anonymous.status;

    const registration = await request(port, '/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        email: 'smoke@example.com',
        password: 'correct-horse-battery',
        displayName: 'Smoke Owner',
        tenantId: 'smoke-tenant',
        workspaceId: 'smoke-workspace',
      }),
    });
    assert(registration.status === 201, `registration returns 201 (got ${registration.status})`);
    const token = registration.body?.token;
    assert(typeof token === 'string' && token.length > 20, 'registration returns a session token');
    const auth = { authorization: `Bearer ${token}` };

    const me = await request(port, '/v1/auth/me', { headers: { ...auth, ...spoofedHeaders } });
    assert(me.status === 200, 'authenticated /me succeeds');
    assert(
      me.body.scope.tenantId === 'smoke-tenant',
      `scope comes from the membership, not the header (got ${me.body.scope.tenantId})`,
    );
    summary.checks.spoofedHeaderScope = me.body.scope.tenantId;

    const briefBody = JSON.stringify({
      baseCurrency: 'EUR',
      ledgerCsv: LEDGER_CSV,
      bankCsv: BANK_CSV,
      period: '2026-01',
    });
    const brief = await request(port, '/v1/finance/briefs', {
      method: 'POST',
      headers: auth,
      body: briefBody,
    });
    assert(brief.status === 201, `brief creation returns 201 (got ${brief.status}: ${JSON.stringify(brief.body)})`);
    assert(brief.body.created === true, 'first brief run is persisted');
    assert(brief.body.brief.source.ledger_rows === 3, 'brief records the ledger row count');
    assert(
      brief.body.brief.calculation_version === 'aura.finance/1.0.0',
      'brief records the calculation version',
    );
    const briefId = brief.body.brief.brief_id;
    summary.checks.brief = {
      created: brief.body.created,
      briefId,
      calculationVersion: brief.body.brief.calculation_version,
      ledgerRows: brief.body.brief.source.ledger_rows,
      matchedCount: brief.body.brief.reconciliation.summary.matchedCount,
    };

    const replay = await request(port, '/v1/finance/briefs', {
      method: 'POST',
      headers: auth,
      body: briefBody,
    });
    assert(replay.status === 201, 'replaying the brief request succeeds');
    assert(replay.body.created === false, 'identical inputs return the stored brief');
    assert(replay.body.brief.brief_id === briefId, 'replay returns the same brief id');
    summary.checks.replayCreated = replay.body.created;

    const approval = await request(port, `/v1/finance/briefs/${briefId}/approvals`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ decision: 'approved', note: 'Checked against the bank statement' }),
    });
    assert(approval.status === 201, `approval returns 201 (got ${approval.status})`);
    assert(approval.body.chain.valid === true, 'approval chain verifies after append');
    assert(approval.body.approvals.length === 1, 'approval history has one entry');
    summary.checks.approval = {
      chainValid: approval.body.chain.valid,
      count: approval.body.approvals.length,
      decision: approval.body.approvals[0].decision,
    };

    await stopApi(server.child);
    server = await startApi({ port, dataDir, logDir: workspace, label: 'after-restart' });

    const login = await request(port, '/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'smoke@example.com', password: 'correct-horse-battery' }),
    });
    assert(login.status === 200, `login after restart succeeds (got ${login.status})`);
    const auth2 = { authorization: `Bearer ${login.body.token}` };

    const detail = await request(port, `/v1/finance/briefs/${briefId}`, { headers: auth2 });
    assert(detail.status === 200, `persisted brief survives restart (got ${detail.status})`);
    assert(detail.body.brief.brief_id === briefId, 'the same brief id is readable after restart');
    assert(detail.body.approvals.length === 1, 'approval history survives restart');
    assert(detail.body.chain.valid === true, 'approval chain still verifies after restart');
    summary.checks.afterRestart = {
      briefFound: true,
      approvals: detail.body.approvals.length,
      chainValid: detail.body.chain.valid,
      storage: server.health.storage,
    };

    // A spoofed tenant header on an owner request is ignored, not honoured: still the owner's brief.
    const spoofed = await request(port, `/v1/finance/briefs/${briefId}`, {
      headers: { ...auth2, ...spoofedHeaders },
    });
    assert(spoofed.status === 200, 'spoofed tenant header is ignored for an authenticated owner');
    assert(spoofed.body.brief.brief_id === briefId, 'spoofed header does not redirect the read');
    summary.checks.spoofedHeaderIgnored = spoofed.status;

    const outsiderRegistration = await request(port, '/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        email: 'outsider@example.com',
        password: 'correct-horse-battery',
        tenantId: 'other-tenant',
        workspaceId: 'other-workspace',
      }),
    });
    assert(outsiderRegistration.status === 201, 'second tenant account can be created');
    const outsiderAuth = { authorization: `Bearer ${outsiderRegistration.body.token}` };
    const crossTenant = await request(port, `/v1/finance/briefs/${briefId}`, {
      headers: outsiderAuth,
    });
    assert(crossTenant.status === 404, `cross-tenant read is 404 (got ${crossTenant.status})`);
    summary.checks.crossTenantRead = crossTenant.status;
  } finally {
    if (server) await stopApi(server.child);
    await rm(workspace, { recursive: true, force: true }).catch(() => {});
  }

  console.log(JSON.stringify(summary, null, 2));
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
