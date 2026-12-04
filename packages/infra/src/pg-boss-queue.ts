import PgBoss from 'pg-boss';

export interface DurableQueuePort {
  start(): Promise<void>;
  stop(): Promise<void>;
  publish(queue: string, data: Record<string, unknown>): Promise<string | null>;
  schedule(queue: string, cron: string, data: Record<string, unknown>): Promise<void>;
}

/**
 * PostgreSQL-backed durable job & cron queue using pg-boss.
 * Zero Redis, SQS, or vendor-locked cron dependencies.
 */
export class PgBossQueueAdapter implements DurableQueuePort {
  private readonly boss: PgBoss;

  constructor(databaseUrl: string) {
    this.boss = new PgBoss(databaseUrl);
  }

  async start(): Promise<void> {
    await this.boss.start();
  }

  async stop(): Promise<void> {
    await this.boss.stop();
  }

  async publish(queue: string, data: Record<string, unknown>): Promise<string | null> {
    await this.boss.createQueue(queue);
    return await this.boss.send(queue, data);
  }

  async schedule(queue: string, cron: string, data: Record<string, unknown>): Promise<void> {
    await this.boss.createQueue(queue);
    await this.boss.schedule(queue, cron, data);
  }
}
