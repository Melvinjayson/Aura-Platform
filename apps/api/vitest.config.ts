import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // The ephemeral PostgreSQL suite compiles WASM; running files in parallel starves the
    // in-memory suites and trips their hooks. Sequential files keep every suite deterministic.
    fileParallelism: false,
    hookTimeout: 60_000,
    testTimeout: 60_000,
  },
});
