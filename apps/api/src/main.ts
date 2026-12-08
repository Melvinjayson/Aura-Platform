import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { migrateDatabase } from '@aura/db';
import { PgBossQueueAdapter } from '@aura/infra';
import { AppModule } from './app.module.js';

function assertProductionSafety(): void {
  const hasToken = (process.env.AURA_API_TOKEN ?? '').trim().length > 0;
  if (process.env.NODE_ENV === 'production' && !hasToken) {
    // Trusting scope headers from the network is a demo-only mode; refusing to boot is the only
    // safe default because a deployed API without a token lets any caller choose its tenant.
    throw new Error('AURA_API_TOKEN is required when NODE_ENV=production');
  }
  if (!hasToken) {
    // eslint-disable-next-line no-console
    console.warn(
      'AURA_API_TOKEN is not set: trusting tenant scope headers. Local demo only; set a token for shared environments.',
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
  assertProductionSafety();
  const mode = process.env.MODE ?? 'api';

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
  app.enableCors();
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
