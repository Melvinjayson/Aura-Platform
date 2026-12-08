import { migrateDatabase } from './migrate.js';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  // eslint-disable-next-line no-console
  console.error('DATABASE_URL is required to migrate');
  process.exit(1);
}

migrateDatabase(databaseUrl, (message) => {
  // eslint-disable-next-line no-console
  console.log(message);
})
  .then((result) => {
    // eslint-disable-next-line no-console
    console.log(
      result.applied.length === 0
        ? `Schema up to date (${result.skipped.length} applied)`
        : `Applied ${result.applied.join(', ')}`,
    );
  })
  .catch((err) => {
    // eslint-disable-next-line no-console
    console.error('Migration failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
