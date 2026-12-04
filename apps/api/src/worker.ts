import { config, instanceId } from './config.js';
import { createPool } from './db.js';
import { sweepExpiredOrders } from './domain/expiry.js';
import { createHandlers } from './jobs/handlers.js';
import { JobRunner } from './jobs/runner.js';
import { createLogger } from './logger.js';
import { createSmtpMailer } from './notifications/mailer.js';
import { createSimulatedRefundGateway } from './payments/refund-gateway.js';

/**
 * Background worker: job runner for emails and refunds, plus the expiry scheduler.
 * Runs as its own service, scaled independently of the API. Every replica runs both loops;
 * SKIP LOCKED keeps them from stepping on each other, so no leader election is needed.
 */
const log = createLogger('worker');
const pool = createPool();
const workerId = `${instanceId}:${process.pid}`;

const runner = new JobRunner(
  pool,
  createHandlers({ pool, mailer: createSmtpMailer(), refunds: createSimulatedRefundGateway(pool) }),
  {
    workerId,
    concurrency: config.JOB_CONCURRENCY,
    leaseMs: config.JOB_LEASE_MS,
    timeoutMs: config.JOB_TIMEOUT_MS,
    pollIntervalMs: config.JOB_POLL_INTERVAL_MS,
  },
  log,
);

let sweeping = false;
async function sweep() {
  if (sweeping) return; // never overlap runs on one replica
  sweeping = true;
  try {
    const expired = await sweepExpiredOrders(pool);
    if (expired.length) log.info({ count: expired.length, orderIds: expired }, 'expired unpaid orders');
  } catch (err) {
    log.error({ err }, 'expiry sweep failed; will retry on the next tick');
  } finally {
    sweeping = false;
  }
}

runner.start();
void sweep(); // catch up immediately after a restart
const sweepTimer = setInterval(() => void sweep(), config.SWEEP_INTERVAL_MS);
log.info(
  { workerId, concurrency: config.JOB_CONCURRENCY, sweepIntervalMs: config.SWEEP_INTERVAL_MS },
  'worker started',
);

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info({ signal }, 'shutting down: finishing in-flight jobs');
  clearInterval(sweepTimer);
  await runner.stop();
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
