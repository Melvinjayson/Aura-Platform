import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { migrateDatabase } from '@aura/db';
import { PgBossQueueAdapter } from '@aura/infra';
import { AppModule } from './app.module.js';
import { resolveAuthMode } from './auth/auth-mode.js';
import { assertSessionSecret } from './auth/session.js';

function assertProductionSafety(): void {
  const mode = resolveAuthMode();
  // Fail at boot in every mode, not on the first sign-in, when session auth is selected but the
  // signing key is too weak to issue or verify a token.
  if (mode === 'session') assertSessionSecret(process.env.AURA_SESSION_SECRET);
  if (process.env.NODE_ENV === 'production') {
    if (mode !== 'session') {
      // Shared tokens and request-supplied scope let a caller name its own tenant. The only mode
      // safe for external access resolves scope from a server-side membership row, so refuse boot.
      throw new Error('AURA_SESSION_SECRET (at least 32 characters) is required when NODE_ENV=production');
    }
    if (!process.env.DATABASE_URL && !process.env.AURA_PGLITE_DIR) {
      throw new Error('DATABASE_URL or AURA_PGLITE_DIR is required when NODE_ENV=production');
    }
  }
  if (mode !== 'session') {
    // eslint-disable-next-line no-console
    console.warn(
      `Auth mode "${mode}": tenant scope is caller-supplied. Local demo only; set AURA_SESSION_SECRET for shared environments.`,
    );
  }
}

async function runBootMigrations(): Promise<void> {
  if (process.env.AURA_AUTO_MIGRATE !== '1') return;
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('AURA_AUTO_MIGRATE=1 requires DATABASE_URL');
  }
  const result = await migrateDatabase(databaseUrl, (message) => {
    // eslint-disable-next-line no-console
    console.log(message);
  });
  // eslint-disable-next-line no-console
  console.log(
    result.applied.length > 0
      ? `Applied migrations: ${result.applied.join(', ')}`
      : 'Database schema already up to date',
  );
}

async function bootstrap() {
  const mode = process.env.MODE ?? 'api';
  // A worker never serves authenticated HTTP, so it has no auth mode to enforce.
  if (mode !== 'worker') assertProductionSafety();

  if (mode === 'worker') {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) {
      throw new Error('DATABASE_URL is required when MODE=worker');
    }
    const queue = new PgBossQueueAdapter(databaseUrl);
    await queue.start();
    // eslint-disable-next-line no-console
    console.log('Aura pg-boss worker started');
    return;
  }

  await runBootMigrations();

  const app = await NestFactory.create(AppModule);
  // Comma-separated allowlist in shared deployments; local dev keeps the permissive default.
  const allowedOrigins = (process.env.AURA_CORS_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  app.enableCors(allowedOrigins.length > 0 ? { origin: allowedOrigins } : undefined);
  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port, '0.0.0.0');
  // eslint-disable-next-line no-console
  console.log(`Aura API Modular Monolith listening on :${port}`);
}

bootstrap().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
