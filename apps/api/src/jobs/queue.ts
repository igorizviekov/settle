import type { Queryable } from '../db.js';
import { config } from '../config.js';

export type JobType = 'send_order_confirmation' | 'process_refund' | 'send_refund_confirmation';

export interface Job {
  id: number;
  type: JobType;
  payload: Record<string, unknown>;
  dedupe_key: string | null;
  status: 'queued' | 'running' | 'done' | 'dead';
  attempts: number;
  max_attempts: number;
  run_at: Date;
  locked_until: Date | null;
  locked_by: string | null;
  last_error: string | null;
  created_at: Date;
  completed_at: Date | null;
}

/**
 * Inserts a job. Call it with the transaction that makes the state change, so the job exists
 * if and only if the change committed (transactional outbox). The dedupe key makes it a no-op
 * if the same job was already queued.
 */
export async function enqueue(
  db: Queryable,
  job: { type: JobType; payload: Record<string, unknown>; dedupeKey: string; maxAttempts?: number },
): Promise<void> {
  await db.query(
    `INSERT INTO jobs (type, payload, dedupe_key, max_attempts)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (dedupe_key) DO NOTHING`,
    [job.type, JSON.stringify(job.payload), job.dedupeKey, job.maxAttempts ?? config.JOB_MAX_ATTEMPTS],
  );
}

/**
 * Claims up to `limit` due jobs for this worker and takes a lease on them.
 * A running job whose lease has passed belongs to a crashed worker and is claimable again.
 * SKIP LOCKED lets any number of workers poll concurrently without blocking or double-claiming.
 */
export async function claimJobs(db: Queryable, workerId: string, limit: number, leaseMs: number): Promise<Job[]> {
  const { rows } = await db.query<Job>(
    `UPDATE jobs
        SET status = 'running',
            attempts = attempts + 1,
            locked_by = $1,
            locked_until = now() + $3 * interval '1 millisecond'
      WHERE id IN (
        SELECT id FROM jobs
         WHERE (status = 'queued' AND run_at <= now())
            OR (status = 'running' AND locked_until < now())
         ORDER BY run_at
         FOR UPDATE SKIP LOCKED
         LIMIT $2)
      RETURNING *`,
    [workerId, limit, leaseMs],
  );
  return rows;
}

/**
 * Fencing: a result is recorded only by the claim that is still current. Every claim increments
 * `attempts`, so (locked_by, attempts) identifies one claim, and a stale run whose lease was taken
 * over, even by the same worker, can't overwrite the new owner.
 */
const CURRENT_CLAIM = `id = $1 AND locked_by = $2 AND attempts = $3 AND status = 'running'`;

/** Marks a job done. Returns false if this claim was no longer current. */
export async function completeJob(db: Queryable, job: Job, workerId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE jobs SET status = 'done', completed_at = now(), locked_until = NULL, last_error = NULL
      WHERE ${CURRENT_CLAIM}`,
    [job.id, workerId, job.attempts],
  );
  return rowCount === 1;
}

/** Exponential backoff with ±20% jitter, capped at one hour. */
export function backoffMs(attempt: number, baseMs = config.JOB_BACKOFF_BASE_MS): number {
  const raw = Math.min(baseMs * 2 ** Math.max(attempt - 1, 0), 3_600_000);
  return Math.round(raw * (0.8 + Math.random() * 0.4));
}

/** Schedules a retry, or moves the job to the dead-letter state once attempts are used up. */
export async function failJob(
  db: Queryable,
  job: Job,
  workerId: string,
  error: unknown,
): Promise<'retry' | 'dead' | 'stale'> {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
  const dead = job.attempts >= job.max_attempts;
  const { rowCount } = await db.query(
    `UPDATE jobs
        SET status = $4,
            run_at = now() + $5 * interval '1 millisecond',
            last_error = $6,
            locked_until = NULL
      WHERE ${CURRENT_CLAIM}`,
    [job.id, workerId, job.attempts, dead ? 'dead' : 'queued', dead ? 0 : backoffMs(job.attempts), message],
  );
  if (rowCount !== 1) return 'stale';
  return dead ? 'dead' : 'retry';
}

/** Re-queues a dead job from scratch (the "Resend confirmation" action). */
export async function requeueDeadJob(db: Queryable, dedupeKey: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE jobs SET status = 'queued', attempts = 0, run_at = now(), last_error = NULL, locked_by = NULL
      WHERE dedupe_key = $1 AND status = 'dead'`,
    [dedupeKey],
  );
  return (rowCount ?? 0) > 0;
}
