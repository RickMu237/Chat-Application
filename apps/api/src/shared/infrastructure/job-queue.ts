/**
 * Job queue — durable, lease-based, at-least-once.
 *
 * PostgreSQL upgrade: the claim now uses `FOR UPDATE SKIP LOCKED`, so multiple
 * worker processes can drain the same queue concurrently without ever handing
 * the same job to two of them. (Under SQLite this was serialised by the write
 * lock; Postgres makes it genuinely parallel.)
 */
import type { PrismaClient } from '@prisma/client';
import { uuidv7 } from '../domain/ids.ts';
import { logger } from './logger.ts';

export interface Job {
  id: string;
  queue: string;
  payload: unknown;
  attempts: number;
  maxAttempts: number;
}

export type JobHandler = (payload: any, job: Job) => Promise<void> | void;

export class JobQueue {
  /**
   * Multiple handlers may subscribe to one queue; each sees every job. A job
   * only completes when all of its handlers resolve — handlers that do not
   * recognise the event shape return early (cheap, and keeps routing
   * co-located with the consumer that owns it).
   */
  private handlers = new Map<string, JobHandler[]>();
  private timer: NodeJS.Timeout | null = null;
  private draining = false;
  private readonly workerId = uuidv7();

  constructor(
    private readonly db: PrismaClient,
    private readonly opts: {
      pollMs?: number;
      leaseMs?: number;
      /** Keep the event loop alive (standalone worker processes need this). */
      keepAlive?: boolean;
    } = {},
  ) {}

  register(queue: string, handler: JobHandler): this {
    const list = this.handlers.get(queue) ?? [];
    list.push(handler);
    this.handlers.set(queue, list);
    return this;
  }

  async enqueue(queue: string, payload: unknown, delayMs = 0): Promise<string> {
    const id = uuidv7();
    await this.db.job.create({
      data: {
        id,
        queue,
        payload: JSON.stringify(payload),
        runAt: BigInt(Date.now() + delayMs),
      },
    });
    return id;
  }

  start(): void {
    if (this.timer) return;
    const pollMs = this.opts.pollMs ?? 300;
    this.timer = setInterval(() => void this.drainOnce(), pollMs);
    if (!this.opts.keepAlive) this.timer.unref?.();
    logger.info('queue.worker_started', {
      queues: [...this.handlers.keys()],
      keepAlive: Boolean(this.opts.keepAlive),
    });
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    // allow an in-flight drain to finish
    let waited = 0;
    while (this.draining && waited < 5000) {
      await new Promise((r) => setTimeout(r, 25));
      waited += 25;
    }
  }

  /**
   * Claim a batch of due jobs atomically.
   *
   * `FOR UPDATE SKIP LOCKED` is the canonical Postgres queue pattern: each
   * competing worker locks a disjoint row set, so no job is delivered twice.
   */
  private async claim(limit: number): Promise<
    { id: string; queue: string; payload: string; attempts: number; maxAttempts: number }[]
  > {
    const queues = [...this.handlers.keys()];
    if (queues.length === 0) return [];

    const leaseMs = this.opts.leaseMs ?? 30_000;
    const now = BigInt(Date.now());
    const leaseUntil = BigInt(Date.now() + leaseMs);
    const workerId = this.workerId;

    return this.db.$queryRaw<
      { id: string; queue: string; payload: string; attempts: number; maxAttempts: number }[]
    >`
      WITH claimed AS (
        SELECT "id"
        FROM "jobs"
        WHERE "completed_at" IS NULL
          AND "run_at" <= ${now}
          AND ("locked_until" IS NULL OR "locked_until" < ${now})
          AND "queue" = ANY(${queues}::text[])
        ORDER BY "run_at" ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "jobs" j
      SET "locked_by" = ${workerId},
          "locked_until" = ${leaseUntil},
          "attempts" = j."attempts" + 1
      FROM claimed
      WHERE j."id" = claimed."id"
      RETURNING j."id", j."queue", j."payload", j."attempts", j."max_attempts" AS "maxAttempts"
    `;
  }

  /** Claim and execute a batch of due jobs. Exported for tests. */
  async drainOnce(limit = 10): Promise<number> {
    if (this.draining) return 0;
    this.draining = true;
    let processed = 0;

    try {
      const claimed = await this.claim(limit);

      for (const row of claimed) {
        const handlers = this.handlers.get(row.queue);
        if (!handlers || handlers.length === 0) continue;

        const job: Job = {
          id: row.id,
          queue: row.queue,
          payload: JSON.parse(row.payload),
          attempts: row.attempts,
          maxAttempts: row.maxAttempts,
        };

        try {
          const startedAt = Date.now();
          for (const handler of handlers) {
            await handler(job.payload, job);
          }

          await this.db.job.update({
            where: { id: job.id },
            data: { completedAt: new Date(), lastError: null, lockedUntil: null },
          });
          processed++;

          logger.debug('queue.job_done', {
            queue: row.queue,
            jobId: job.id,
            ms: Date.now() - startedAt,
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          logger.error('queue.job_failed', {
            queue: row.queue,
            jobId: job.id,
            attempt: job.attempts,
            error: message,
          });

          if (job.attempts >= job.maxAttempts) {
            await this.db.job.update({
              where: { id: job.id },
              data: {
                completedAt: new Date(),
                lastError: `dead: ${message}`,
                lockedUntil: null,
              },
            });
          } else {
            // exponential backoff: 2s, 4s, 8s … capped at 5 min
            const delay = Math.min(2000 * 2 ** (job.attempts - 1), 300_000);
            await this.db.job.update({
              where: { id: job.id },
              data: {
                lockedUntil: null,
                runAt: BigInt(Date.now() + delay),
                lastError: message,
              },
            });
          }
        }
      }
    } finally {
      this.draining = false;
    }

    return processed;
  }

  async stats(): Promise<{ pending: number; failedLastHour: number }> {
    const [pending, dead] = await Promise.all([
      this.db.job.count({ where: { completedAt: null } }),
      this.db.job.count({
        where: { completedAt: { not: null }, lastError: { startsWith: 'dead:' } },
      }),
    ]);
    return { pending, failedLastHour: dead };
  }
}
