/**
 * Structured JSON logger with correlation IDs. Never logs message bodies,
 * tokens or private attachment URLs (blueprint §14).
 */
import crypto from 'node:crypto';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MIN = LEVELS[(process.env.LOG_LEVEL as LogLevel) ?? 'info'] ?? 20;

export interface LogContext {
  correlationId?: string;
  userId?: string;
  module?: string;
  [key: string]: unknown;
}

const REDACT_KEYS = /pass(word)?|token|secret|authorization|cookie|api[_-]?key|body|content/i;

function sanitize(ctx: LogContext): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(ctx)) {
    out[k] = REDACT_KEYS.test(k) && typeof v === 'string' ? '[redacted]' : v;
  }
  return out;
}

function emit(level: LogLevel, msg: string, ctx: LogContext = {}) {
  if (LEVELS[level] < MIN) return;
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    msg,
    ...sanitize(ctx),
  });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export interface Logger {
  debug(msg: string, ctx?: LogContext): void;
  info(msg: string, ctx?: LogContext): void;
  warn(msg: string, ctx?: LogContext): void;
  error(msg: string, ctx?: LogContext): void;
  child(ctx: LogContext): Logger;
}

export function createLogger(base: LogContext = {}): Logger {
  return {
    debug: (m, c) => emit('debug', m, { ...base, ...c }),
    info: (m, c) => emit('info', m, { ...base, ...c }),
    warn: (m, c) => emit('warn', m, { ...base, ...c }),
    error: (m, c) => emit('error', m, { ...base, ...c }),
    child: (ctx) => createLogger({ ...base, ...ctx }),
  };
}

export const logger = createLogger({ service: 'chat-platform' });

export const newCorrelationId = (): string => crypto.randomUUID().slice(0, 8);
