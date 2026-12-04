import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { PgBossQueueAdapter } from '@aura/infra';
import { AppModule } from './app.module.js';

async function bootstrap() {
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
