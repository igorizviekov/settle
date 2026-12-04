import type { Db } from '../db.js';
import type { Logger } from '../logger.js';
import type { JobHandler } from './handlers.js';
import { claimJobs, completeJob, failJob, type Job, type JobType } from './queue.js';

export interface RunnerOptions {
  workerId: string;
  concurrency: number;
  leaseMs: number;
  timeoutMs: number;
  pollIntervalMs: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Polls the jobs table, runs handlers with a timeout shorter than the lease, and records
 * success, a backed-off retry, or the dead-letter state. Kept small on purpose: one claim query,
 * fixed backoff, no priorities.
 */
export class JobRunner {
  private readonly inFlight = new Set<Promise<void>>();
  private stopping = false;
  private loop: Promise<void> | null = null;

  constructor(
    private readonly pool: Db,
    private readonly handlers: Record<JobType, JobHandler>,
    private readonly opts: RunnerOptions,
    private readonly log: Logger,
  ) {}

  start(): void {
    this.loop = this.run();
  }

  /** Graceful shutdown: stop claiming, let in-flight jobs finish. Unfinished ones are reclaimed after their lease. */
  async stop(): Promise<void> {
    this.stopping = true;
    await this.loop;
    await Promise.allSettled([...this.inFlight]);
  }

  private async run(): Promise<void> {
    let errorBackoff = 1000;
    while (!this.stopping) {
      const free = this.opts.concurrency - this.inFlight.size;
      if (free > 0) {
        try {
          const jobs = await claimJobs(this.pool, this.opts.workerId, free, this.opts.leaseMs);
          errorBackoff = 1000;
          for (const job of jobs) this.track(this.execute(job));
          if (jobs.length === free) continue; // probably more due work: claim again straight away
        } catch (err) {
          this.log.error({ err }, 'claiming jobs failed; backing off');
          await sleep(errorBackoff);
          errorBackoff = Math.min(errorBackoff * 2, 30_000);
          continue;
        }
      }
      await sleep(this.opts.pollIntervalMs);
    }
  }

  private track(p: Promise<void>) {
    this.inFlight.add(p);
    void p.finally(() => this.inFlight.delete(p));
  }

  private async execute(job: Job): Promise<void> {
    const log = this.log.child({ jobId: job.id, type: job.type, attempt: job.attempts });
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error(`Timed out after ${this.opts.timeoutMs} ms`)),
      this.opts.timeoutMs,
    );
    try {
      if (job.attempts > job.max_attempts) {
        // Reclaimed after workers crashed on it repeatedly: give up rather than loop forever.
        throw new Error('Exceeded max attempts (worker crashed while running it)');
      }
      const handler = this.handlers[job.type];
      if (!handler) throw new Error(`No handler for job type ${job.type}`);
      log.info('job started');
      await Promise.race([
        handler(job, controller.signal),
        new Promise<never>((_, reject) =>
          controller.signal.addEventListener('abort', () => reject(controller.signal.reason)),
        ),
      ]);
      if (await completeJob(this.pool, job, this.opts.workerId)) log.info('job done');
      else log.warn('job finished after its lease was taken over; result not recorded');
    } catch (err) {
      try {
        const outcome = await failJob(this.pool, job, this.opts.workerId, err);
        const message = {
          dead: 'job failed permanently (dead letter)',
          retry: 'job failed; retry scheduled',
          stale: 'job failed after its lease was taken over; result not recorded',
        }[outcome];
        log[outcome === 'dead' ? 'error' : 'warn']({ err: (err as Error).message, outcome }, message);
      } catch (recordErr) {
        // Couldn't record the failure (e.g. DB down): the lease expires and the job is retried anyway.
        log.error({ err: recordErr }, 'could not record job failure');
      }
    } finally {
      clearTimeout(timer);
    }
  }
}
