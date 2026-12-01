/**
 * HTTP presentation helpers: auth middleware, error mapping, rate limiting,
 * request context. Transport concerns only — no business rules here.
 */
import type { NextFunction, Request, Response } from 'express';
import { AppError, RateLimitError, UnauthorizedError } from '../domain/errors.ts';
import type { TokenPort } from '../application/ports.ts';
import { logger, type Logger } from '../infrastructure/logger.ts';

/**
 * Request augmented by middleware. Extra properties are optional so handlers
 * typed with AuthedRequest remain assignable to Express's RequestHandler
 * (parameter contravariance).
 */
export interface AuthedRequest extends Request {
  userId?: string;
  userEmail?: string;
  userName?: string;
  log?: Logger;
}

export const asyncHandler =
  <T extends Request>(fn: (req: T, res: Response, next: NextFunction) => Promise<unknown>) =>
  (req: T, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };

export function requireAuth(tokens: TokenPort) {
  return (req: AuthedRequest, _res: Response, next: NextFunction) => {
    try {
      const header = req.header('authorization') ?? '';
      const token = header.startsWith('Bearer ') ? header.slice(7) : req.query.token;
      if (!token || typeof token !== 'string') throw new UnauthorizedError();
      const claims = tokens.verifyAccessToken(token);
      req.userId = claims.sub;
      req.userEmail = claims.email;
      req.userName = claims.name;
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requestContext(log: Logger) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    const correlationId = req.header('x-correlation-id') ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    req.log = log.child({ correlationId, method: req.method, path: req.path });
    res.setHeader('x-correlation-id', correlationId);
    next();
  };
}

/** Fixed-window rate limiter (Redis INCR+EXPIRE in production). */
export class RateLimiter {
  private buckets = new Map<string, { count: number; resetAt: number }>();

  constructor(private readonly limit: number, private readonly windowMs: number) {}

  check(key: string): void {
    const now = Date.now();
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt < now) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      return;
    }
    bucket.count++;
    if (bucket.count > this.limit) {
      const retry = Math.ceil((bucket.resetAt - now) / 1000);
      throw new RateLimitError(`Too many attempts — try again in ${retry}s`);
    }
  }

  middleware(keyOf: (req: AuthedRequest) => string) {
    return (req: AuthedRequest, _res: Response, next: NextFunction) => {
      try {
        this.check(keyOf(req));
        next();
      } catch (err) {
        next(err);
      }
    };
  }

  sweep(): void {
    const now = Date.now();
    for (const [k, v] of this.buckets) if (v.resetAt < now) this.buckets.delete(k);
  }
}

export function errorHandler(log: Logger) {
  return (err: unknown, req: AuthedRequest, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      if (err.status >= 500) req.log?.error('http.error', { code: err.code, status: err.status });
      res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
      return;
    }
    // Multer & JSON body errors
    const maybe = err as { code?: string; message?: string; type?: string };
    if (maybe?.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: { code: 'FILE_TOO_LARGE', message: 'That file is too large' } });
      return;
    }
    if (maybe?.type === 'entity.parse.failed') {
      res.status(400).json({ error: { code: 'BAD_JSON', message: 'Malformed request body' } });
      return;
    }
    logger.error('http.unhandled', { error: maybe?.message ?? String(err), path: req.path });
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong on our side' } });
  };
}

export const notFound = (_req: Request, res: Response) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Endpoint not found' } });
};
