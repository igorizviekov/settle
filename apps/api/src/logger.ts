import pino from 'pino';
import { config, instanceId } from './config.js';

/** Structured JSON logs in production; pretty-printed in local development. */
export function createLogger(role: string) {
  return pino({
    level: config.LOG_LEVEL,
    base: { instanceId, role },
    ...(config.NODE_ENV === 'development'
      ? { transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } } }
      : {}),
  });
}

export type Logger = ReturnType<typeof createLogger>;
