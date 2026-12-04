import { defineConfig } from 'vitest/config';

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://settle:settle@localhost:5432/settle_test';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['./test/global-setup.ts'],
    // Integration tests share one database and reset it between tests.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // Process entrypoints are wiring only; the smoke test exercises them against the running stack.
      exclude: ['src/server.ts', 'src/worker.ts', 'src/migrate.ts'],
      reporter: ['text-summary', 'text'],
      // A floor, not a target: fails the run if coverage drops noticeably.
      thresholds: { lines: 80, functions: 80, branches: 70, statements: 80 },
    },
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: TEST_DB,
      TEST_DATABASE_URL: TEST_DB,
      ORDER_TTL_MINUTES: '10',
      REFUND_DELAY_MS: '0',
      REFUND_FAILURE_RATE: '0',
      EMAIL_FAILURE_RATE: '0',
      JOB_BACKOFF_BASE_MS: '1',
      DB_POOL_SIZE: '20',
    },
  },
});
