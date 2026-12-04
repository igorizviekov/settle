import { buildApp } from './app.js';
import { config } from './config.js';
import { createPool } from './db.js';

const pool = createPool();
const app = buildApp(pool);

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down: draining in-flight requests');
  try {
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
