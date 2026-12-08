import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { AppModule } from '../src/app.module.js';

const SECRET = 'session-test-secret-0123456789abcdef';
const PASSWORD = 'correct-horse-battery';

interface SessionResponse {
  token: string;
  scope: { tenantId: string; workspaceId: string; userId: string; role: string };
  user: { id: string; email: string };
}

describe('@aura/api verified session identity', () => {
  let app: INestApplication;
  let baseUrl: string;
  let dir: string;
  let owner: SessionResponse;
  let outsider: SessionResponse;

  const json = (token?: string, extra: Record<string, string> = {}) => ({
    'Content-Type': 'application/json',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...extra,
  });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'aura-api-pglite-'));
    process.env.AURA_SESSION_SECRET = SECRET;
    process.env.AURA_PGLITE_DIR = dir;
    process.env.AURA_TEST_MODEL_ROUTE = '1';
    delete process.env.AURA_API_TOKEN;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.listen(0);
    baseUrl = await app.getUrl();
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
    delete process.env.AURA_SESSION_SECRET;
    delete process.env.AURA_PGLITE_DIR;
    delete process.env.AURA_ALLOW_REGISTRATION;
  });

  it('bootstraps the first account and then closes registration', async () => {
    const res = await fetch(`${baseUrl}/v1/auth/register`, {
      method: 'POST',
      headers: json(),
      body: JSON.stringify({
        email: 'owner@example.com',
        password: PASSWORD,
        displayName: 'Owner',
        tenantId: 'tenant-a',
        workspaceId: 'ws-1',
      }),
    });
    expect(res.status).toBe(201);
    owner = (await res.json()) as SessionResponse;
    expect(owner.token.split('.')).toHaveLength(2);
    expect(owner.scope).toMatchObject({
      tenantId: 'tenant-a',
      workspaceId: 'ws-1',
      role: 'owner',
    });

    const status = (await (await fetch(`${baseUrl}/v1/auth/status`)).json()) as {
      authMode: string;
      registrationEnabled: boolean;
    };
    expect(status).toMatchObject({ authMode: 'session', registrationEnabled: false });

    const second = await fetch(`${baseUrl}/v1/auth/register`, {
      method: 'POST',
      headers: json(),
      body: JSON.stringify({
        email: 'other@example.com',
        password: PASSWORD,
        tenantId: 'tenant-b',
      }),
    });
    expect(second.status).toBe(403);
  });

  it('rejects a wrong password without revealing whether the account exists', async () => {
    const wrong = await fetch(`${baseUrl}/v1/auth/login`, {
      method: 'POST',
      headers: json(),
      body: JSON.stringify({ email: 'owner@example.com', password: 'wrong-password-value' }),
    });
    const missing = await fetch(`${baseUrl}/v1/auth/login`, {
      method: 'POST',
      headers: json(),
      body: JSON.stringify({ email: 'nobody@example.com', password: 'wrong-password-value' }),
    });
    expect(wrong.status).toBe(401);
    expect(missing.status).toBe(401);
    expect(await wrong.text()).toBe(await missing.text());
  });

  it('signs in with a password and returns a 200 session bound to the stored membership', async () => {
    const res = await fetch(`${baseUrl}/v1/auth/login`, {
      method: 'POST',
      headers: json(),
      body: JSON.stringify({ email: 'owner@example.com', password: PASSWORD }),
    });
    expect(res.status).toBe(200);
    const session = (await res.json()) as SessionResponse;
    expect(session.token).toMatch(/^[^.]+\.[^.]+$/);
    expect(session.scope).toMatchObject({ tenantId: 'tenant-a', workspaceId: 'ws-1', role: 'owner' });
  });

  it('ignores caller-supplied tenant headers when a session token is present', async () => {
    const me = await fetch(`${baseUrl}/v1/auth/me`, {
      headers: json(owner.token, {
        'x-aura-tenant-id': 'tenant-b',
        'x-aura-workspace-id': 'ws-1',
        'x-aura-user-id': 'attacker',
      }),
    });
    expect(me.status).toBe(200);
    const body = (await me.json()) as { scope: { tenantId: string; userId: string } };
    expect(body.scope.tenantId).toBe('tenant-a');
    expect(body.scope.userId).toBe(owner.user.id);

    const noToken = await fetch(`${baseUrl}/v1/threads`, {
      headers: {
        'x-aura-tenant-id': 'tenant-a',
        'x-aura-workspace-id': 'ws-1',
        'x-aura-user-id': owner.user.id,
      },
    });
    expect(noToken.status).toBe(401);
  });

  it('keeps two tenants apart even when both users are authenticated', async () => {
    process.env.AURA_ALLOW_REGISTRATION = '1';
    const res = await fetch(`${baseUrl}/v1/auth/register`, {
      method: 'POST',
      headers: json(),
      body: JSON.stringify({
        email: 'outsider@example.com',
        password: PASSWORD,
        tenantId: 'tenant-b',
        workspaceId: 'ws-2',
      }),
    });
    expect(res.status).toBe(201);
    outsider = (await res.json()) as SessionResponse;

    const created = await fetch(`${baseUrl}/v1/threads`, {
      method: 'POST',
      headers: json(owner.token),
      body: JSON.stringify({ title: 'Owner private thread' }),
    });
    expect(created.status).toBe(201);
    const thread = (await created.json()) as { id: string };

    const cross = await fetch(`${baseUrl}/v1/threads/${thread.id}/messages`, {
      headers: json(outsider.token),
    });
    expect(cross.status).toBe(404);
    expect(await cross.text()).not.toContain('tenant-a');
  });

  it('persists a brief and its approval history, replaying without duplicating', async () => {
    const payload = {
      baseCurrency: 'EUR',
      ledgerCsv:
        'id,date,description,amount\nL1,2026-01-01,Rent,-1000.00\nL2,2026-01-05,Client,500.00\nL3,2026-01-09,Unmatched,25.00',
      bankCsv: 'id,date,description,amount\nB1,2026-01-02,Rent,-1000.00\nB2,2026-01-04,Client,500.00',
      period: '2026-01',
    };

    const first = await fetch(`${baseUrl}/v1/finance/briefs`, {
      method: 'POST',
      headers: json(owner.token),
      body: JSON.stringify(payload),
    });
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as {
      created: boolean;
      brief: { brief_id: string; calculation_version: string; source: { ledger_rows: number } };
    };
    expect(firstBody.created).toBe(true);
    expect(firstBody.brief.calculation_version).toMatch(/^aura\.finance\//);
    expect(firstBody.brief.source.ledger_rows).toBe(3);

    const replay = await fetch(`${baseUrl}/v1/finance/briefs`, {
      method: 'POST',
      headers: json(owner.token),
      body: JSON.stringify(payload),
    });
    expect(replay.status).toBe(201);
    expect(((await replay.json()) as { created: boolean }).created).toBe(false);

    const approval = await fetch(
      `${baseUrl}/v1/finance/briefs/${firstBody.brief.brief_id}/approvals`,
      {
        method: 'POST',
        headers: json(owner.token),
        body: JSON.stringify({ decision: 'approved', note: 'Reviewed against bank statement' }),
      },
    );
    expect(approval.status).toBe(201);
    const approvalBody = (await approval.json()) as {
      approvals: Array<{ sequence: number; actor: string; decision: string }>;
      chain: { valid: boolean };
    };
    expect(approvalBody.chain.valid).toBe(true);
    expect(approvalBody.approvals).toHaveLength(1);
    expect(approvalBody.approvals[0]).toMatchObject({
      sequence: 0,
      actor: owner.user.id,
      decision: 'approved',
    });

    const detail = await fetch(`${baseUrl}/v1/finance/briefs/${firstBody.brief.brief_id}`, {
      headers: json(owner.token),
    });
    expect(detail.status).toBe(200);
    expect(((await detail.json()) as { chain: { valid: boolean } }).chain.valid).toBe(true);

    const crossTenant = await fetch(
      `${baseUrl}/v1/finance/briefs/${firstBody.brief.brief_id}`,
      { headers: json(outsider.token) },
    );
    expect(crossTenant.status).toBe(404);
  });
});
