import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { AppModule } from '../src/app.module.js';

const TOKEN = 'aura-test-token-0123456789';

describe('@aura/api token authentication', () => {
  let app: INestApplication;
  let baseUrl: string;

  const scopeHeaders = {
    'Content-Type': 'application/json',
    'x-aura-tenant-id': 'tenant-token',
    'x-aura-workspace-id': 'ws-token',
    'x-aura-user-id': 'user-token',
  };

  beforeAll(async () => {
    process.env.AURA_API_TOKEN = TOKEN;
    process.env.AURA_TEST_MODEL_ROUTE = '1';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.listen(0);
    baseUrl = await app.getUrl();
  });

  afterAll(async () => {
    await app?.close();
    delete process.env.AURA_API_TOKEN;
  });

  it('reports the active auth mode on the public health endpoint', async () => {
    const res = await fetch(`${baseUrl}/v1/health`);
    expect(res.status).toBe(200);
    expect((await res.json()) as { authMode: string }).toMatchObject({ authMode: 'token' });
  });

  it('rejects scope headers without a bearer token', async () => {
    const res = await fetch(`${baseUrl}/v1/threads`, { headers: scopeHeaders });
    expect(res.status).toBe(401);
  });

  it('rejects a wrong bearer token', async () => {
    const res = await fetch(`${baseUrl}/v1/threads`, {
      headers: { ...scopeHeaders, authorization: `Bearer ${TOKEN}-wrong` },
    });
    expect(res.status).toBe(401);
  });

  it('accepts a valid bearer token and still requires scope headers', async () => {
    const authorized = await fetch(`${baseUrl}/v1/threads`, {
      method: 'POST',
      headers: { ...scopeHeaders, authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ title: 'Token auth thread' }),
    });
    expect(authorized.status).toBe(201);

    const missingScope = await fetch(`${baseUrl}/v1/threads`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(missingScope.status).toBe(401);
  });
});
