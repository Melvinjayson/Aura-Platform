#!/usr/bin/env node
// HTTP-level verification for a running Aura API.
//
// Used twice by the Compose verification job: before a restart (`--phase pre`) and after it
// (`--phase post`). It deliberately talks to an already-running server so the same checks can run
// against Docker Compose, a managed PostgreSQL deployment, or any other host.
//
//   node scripts/aura-http-smoke.mjs --base-url http://127.0.0.1:4000 --phase pre  --state state.json
//   node scripts/aura-http-smoke.mjs --base-url http://127.0.0.1:4000 --phase post --state state.json
//
// `pre` proves the authenticated finance flow and writes the brief id to the state file.
// `post` proves the same brief, approval and chain survive a process restart.
// Both phases print a JSON summary and exit non-zero on the first failed assertion.

import { readFile, writeFile } from 'node:fs/promises';

const SAMPLE_LEDGER = [
  'id,date,description,amount',
  'L1,2026-01-01,Rent,-1000.00',
  'L2,2026-01-05,Client payment,500.00',
  'L3,2026-01-09,Unmatched invoice,25.00',
].join('\n');

const SAMPLE_BANK = [
  'id,date,description,amount',
  'B1,2026-01-02,Rent direct debit,-1000.00',
  'B2,2026-01-04,Transfer in,500.00',
].join('\n');

const PASSWORD = 'correct-horse-battery';
const SPOOFED_HEADERS = {
  'x-aura-tenant-id': 'attacker-tenant',
  'x-aura-workspace-id': 'attacker-workspace',
  'x-aura-user-id': 'attacker',
};

function parseArgs(argv) {
  const args = {
    baseUrl: 'http://127.0.0.1:4000',
    phase: 'pre',
    state: 'aura-state.json',
    expectStorage: 'postgres',
  };
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--base-url') args.baseUrl = value;
    else if (flag === '--phase') args.phase = value;
    else if (flag === '--state') args.state = value;
    else if (flag === '--expect-storage') args.expectStorage = value;
    else throw new Error(`unknown argument ${flag}`);
  }
  if (!['pre', 'post'].includes(args.phase)) throw new Error('--phase must be pre or post');
  return { ...args, baseUrl: args.baseUrl.replace(/\/$/, '') };
}

function assert(condition, message) {
  if (!condition) throw new Error(`assertion failed: ${message}`);
}

async function request(baseUrl, path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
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

async function health(baseUrl, expectStorage) {
  const res = await request(baseUrl, '/v1/health');
  assert(res.status === 200, `health returns 200 (got ${res.status})`);
  assert(res.body.ok === true, 'health reports ok');
  assert(res.body.authMode === 'session', `health reports session auth (got ${res.body.authMode})`);
  // The Compose job is the proof that migrations ran against a real PostgreSQL server; embedded
  // PGlite would report "pglite" here and must not satisfy this check.
  assert(
    res.body.storage === expectStorage,
    `health reports ${expectStorage} storage (got ${res.body.storage})`,
  );
  return res.body;
}

async function login(baseUrl, email) {
  const res = await request(baseUrl, '/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  assert(res.status === 200, `login for ${email} returns 200 (got ${res.status}: ${JSON.stringify(res.body)})`);
  return res.body.token;
}

async function runPre(args, summary) {
  summary.health = await health(args.baseUrl, args.expectStorage);

  const anonymous = await request(args.baseUrl, '/v1/threads', { headers: SPOOFED_HEADERS });
  assert(anonymous.status === 401, `anonymous request with spoofed headers gets 401 (got ${anonymous.status})`);
  summary.anonymousWithSpoofedHeaders = anonymous.status;

  const suffix = Date.now().toString(36);
  const ownerEmail = `smoke-owner+${suffix}@example.com`;
  const outsiderEmail = `smoke-outsider+${suffix}@example.com`;
  const tenantId = `smoke-tenant-${suffix}`;
  const outsiderTenantId = `other-tenant-${suffix}`;

  const registration = await request(args.baseUrl, '/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      email: ownerEmail,
      password: PASSWORD,
      displayName: 'Compose Smoke Owner',
      tenantId,
      workspaceId: 'ws-1',
    }),
  });
  assert(
    registration.status === 201,
    `first-account registration returns 201 (got ${registration.status}: ${JSON.stringify(registration.body)}); ` +
      'the deployment being tested must allow first-run bootstrap or set AURA_ALLOW_REGISTRATION=1',
  );
  const ownerToken = registration.body.token;
  assert(typeof ownerToken === 'string' && ownerToken.length > 20, 'registration returns a session token');
  assert(registration.body.scope.tenantId === tenantId, 'registration scope matches the requested tenant');

  const me = await request(args.baseUrl, '/v1/auth/me', {
    headers: { authorization: `Bearer ${ownerToken}`, ...SPOOFED_HEADERS },
  });
  assert(me.status === 200, 'authenticated /me succeeds');
  assert(
    me.body.scope.tenantId === tenantId,
    `scope comes from the membership, not the header (got ${me.body.scope.tenantId})`,
  );
  summary.spoofedHeaderScope = me.body.scope.tenantId;

  const payload = JSON.stringify({
    baseCurrency: 'EUR',
    ledgerCsv: SAMPLE_LEDGER,
    bankCsv: SAMPLE_BANK,
    period: '2026-01',
    title: 'Compose verification brief',
  });
  const brief = await request(args.baseUrl, '/v1/finance/briefs', {
    method: 'POST',
    headers: { authorization: `Bearer ${ownerToken}` },
    body: payload,
  });
  assert(
    brief.status === 201,
    `brief creation returns 201 (got ${brief.status}: ${JSON.stringify(brief.body)})`,
  );
  assert(brief.body.created === true, 'the first brief run is persisted');
  assert(brief.body.brief.source.ledger_rows === 3, 'brief records three ledger rows');
  assert(
    brief.body.brief.calculation_version === 'aura.finance/1.0.0',
    'brief records the calculation version',
  );
  assert(
    brief.body.brief.reconciliation.summary.matchedCount === 2,
    'brief records two matched rows',
  );
  const briefId = brief.body.brief.brief_id;
  summary.brief = {
    created: brief.body.created,
    briefId,
    calculationVersion: brief.body.brief.calculation_version,
    ledgerRows: brief.body.brief.source.ledger_rows,
    matchedCount: brief.body.brief.reconciliation.summary.matchedCount,
  };

  const replay = await request(args.baseUrl, '/v1/finance/briefs', {
    method: 'POST',
    headers: { authorization: `Bearer ${ownerToken}` },
    body: payload,
  });
  assert(replay.status === 201, 'replaying the brief request succeeds');
  assert(replay.body.created === false, 'identical inputs return the stored brief');
  assert(replay.body.brief.brief_id === briefId, 'replay returns the same brief id');
  summary.replayCreated = replay.body.created;

  const approval = await request(args.baseUrl, `/v1/finance/briefs/${briefId}/approvals`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ decision: 'approved', note: 'Checked against the bank statement' }),
  });
  assert(approval.status === 201, `approval returns 201 (got ${approval.status})`);
  assert(approval.body.chain.valid === true, 'approval chain verifies after append');
  assert(approval.body.approvals.length === 1, 'approval history has one entry');
  summary.approval = {
    chainValid: approval.body.chain.valid,
    count: approval.body.approvals.length,
    decision: approval.body.approvals[0].decision,
  };

  const outsiderRegistration = await request(args.baseUrl, '/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      email: outsiderEmail,
      password: PASSWORD,
      displayName: 'Compose Smoke Outsider',
      tenantId: outsiderTenantId,
      workspaceId: 'ws-2',
    }),
  });
  assert(outsiderRegistration.status === 201, 'second-tenant account can be created');
  const outsiderToken = outsiderRegistration.body.token;
  const crossTenant = await request(args.baseUrl, `/v1/finance/briefs/${briefId}`, {
    headers: { authorization: `Bearer ${outsiderToken}` },
  });
  assert(crossTenant.status === 404, `cross-tenant read is 404 (got ${crossTenant.status})`);
  summary.crossTenantRead = crossTenant.status;

  await writeFile(
    args.state,
    JSON.stringify({ briefId, ownerEmail, outsiderEmail, tenantId, outsiderTenantId }, null, 2),
  );
}

async function runPost(args, summary) {
  summary.health = await health(args.baseUrl, args.expectStorage);

  const state = JSON.parse(await readFile(args.state, 'utf8'));
  assert(typeof state.briefId === 'string', 'state file contains a brief id');

  const ownerToken = await login(args.baseUrl, state.ownerEmail);
  const detail = await request(args.baseUrl, `/v1/finance/briefs/${state.briefId}`, {
    headers: { authorization: `Bearer ${ownerToken}` },
  });
  assert(detail.status === 200, `persisted brief survives restart (got ${detail.status})`);
  assert(detail.body.brief.brief_id === state.briefId, 'the same brief id is readable after restart');
  assert(detail.body.approvals.length === 1, 'approval history survives restart');
  assert(detail.body.chain.valid === true, 'approval chain still verifies after restart');
  summary.afterRestart = {
    briefFound: true,
    approvals: detail.body.approvals.length,
    chainValid: detail.body.chain.valid,
    storage: summary.health.storage,
  };

  const outsiderToken = await login(args.baseUrl, state.outsiderEmail);
  const crossTenant = await request(args.baseUrl, `/v1/finance/briefs/${state.briefId}`, {
    headers: { authorization: `Bearer ${outsiderToken}` },
  });
  assert(crossTenant.status === 404, `cross-tenant read after restart is 404 (got ${crossTenant.status})`);
  summary.crossTenantReadAfterRestart = crossTenant.status;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const summary = { phase: args.phase, baseUrl: args.baseUrl, checks: {} };
  try {
    if (args.phase === 'pre') await runPre(args, summary.checks);
    else await runPost(args, summary.checks);
    console.log(JSON.stringify(summary, null, 2));
  } catch (error) {
    console.error(JSON.stringify({ ...summary, error: error instanceof Error ? error.message : String(error) }, null, 2));
    process.exitCode = 1;
  }
}

main();
