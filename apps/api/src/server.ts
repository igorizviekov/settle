import { setTimeout as sleep } from 'node:timers/promises';
import { buildApp, type Lifecycle } from './app.js';
import { config } from './config.js';
import { createPool } from './db.js';

const pool = createPool();
const lifecycle: Lifecycle = { draining: false };
const app = buildApp(pool, {}, lifecycle);

/**
 * Graceful shutdown: fail readiness so the load balancer stops routing here, wait for it to notice,
 * then stop accepting connections and let in-flight requests finish. If draining overruns, exit anyway:
 * the load balancer retries what is safe to retry, and idempotency keys make those retries harmless.
 */
async function shutdown(signal: string) {
  if (lifecycle.draining) return;
  lifecycle.draining = true;
  app.log.info({ signal, delayMs: config.SHUTDOWN_DELAY_MS }, 'shutting down: readiness now fails');
  setTimeout(() => {
    app.log.error({ drainMs: config.SHUTDOWN_DRAIN_MS }, 'drain timed out; exiting with requests in flight');
    process.exit(1);
  }, config.SHUTDOWN_DELAY_MS + config.SHUTDOWN_DRAIN_MS).unref();
  try {
    await sleep(config.SHUTDOWN_DELAY_MS);
    await app.close(); // stops accepting connections, waits for in-flight requests
    await pool.end();
  } finally {
    process.exit(0);
  }
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

try {
  await app.listen({ host: '0.0.0.0', port: config.PORT });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
