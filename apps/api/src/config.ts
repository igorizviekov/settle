import { hostname } from 'node:os';
import { z } from 'zod';

const bool = (fallback: boolean) =>
  z
    .enum(['true', 'false', '1', '0'])
    .default(fallback ? 'true' : 'false')
    .transform((v) => v === 'true' || v === '1');

const rate = z.coerce.number().min(0).max(1);

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().int().default(3000),
    LOG_LEVEL: z.string().default('info'),
    DATABASE_URL: z.string().default('postgres://settle:settle@localhost:5432/settle'),
    DB_POOL_SIZE: z.coerce.number().int().min(1).default(10),

    SESSION_SECRET: z.string().min(32).default('dev-only-session-secret-change-me-0123456789'),
    COOKIE_SECURE: bool(false),
    DEMO_MODE: bool(true),
    APP_URL: z.string().default('http://localhost:8080'),

    ORDER_TTL_MINUTES: z.coerce.number().positive().default(10),
    SWEEP_INTERVAL_MS: z.coerce.number().int().positive().default(5000),

    JOB_LEASE_MS: z.coerce.number().int().positive().default(60_000),
    JOB_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
    JOB_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(500),
    JOB_CONCURRENCY: z.coerce.number().int().positive().default(4),
    JOB_MAX_ATTEMPTS: z.coerce.number().int().positive().default(10),
    JOB_BACKOFF_BASE_MS: z.coerce.number().int().positive().default(30_000),

    SMTP_HOST: z.string().default('localhost'),
    SMTP_PORT: z.coerce.number().int().default(1025),
    MAIL_FROM: z.string().default('Settle <orders@settle.test>'),
    EMAIL_FAILURE_RATE: rate.default(0),

    REFUND_DELAY_MS: z.coerce.number().int().min(0).default(3000),
    REFUND_FAILURE_RATE: rate.default(0),

    SEED_DIR: z.string().optional(),
  })
  .refine((c) => c.JOB_TIMEOUT_MS < c.JOB_LEASE_MS, {
    message: 'JOB_TIMEOUT_MS must be lower than JOB_LEASE_MS, or a slow job could run on two workers at once',
    path: ['JOB_TIMEOUT_MS'],
  });

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  if (parsed.data.NODE_ENV === 'production' && parsed.data.SESSION_SECRET.startsWith('dev-only')) {
    console.warn('SESSION_SECRET is the development default; set a real secret outside local demos.');
  }
  return parsed.data;
}

export const config = loadConfig();

/** Container hostname under Docker, so logs and X-Instance-Id identify the replica. */
export const instanceId = process.env.INSTANCE_ID ?? hostname();
