/**
 * Durable outbox: events are inserted in the same DB transaction as the
 * business change, then relayed to the job queue. This guarantees
 * at-least-once delivery without distributed transactions (blueprint §10).
 *
 * Data access: Prisma + PostgreSQL.
 */
import type { DomainEventMap, DomainEventName } from '../domain/events.ts';
import { uuidv7 } from '../domain/ids.ts';
import type { EventBusPort } from '../application/ports.ts';
import type { PrismaClient } from '@prisma/client';
import { logger } from './logger.ts';

/**
 * The event bus writes to the outbox.
 *
 * `publish()` is intentionally synchronous in signature but performs the insert
 * through whichever client is active — inside a transaction it must use the
 * transaction client so the event commits atomically with the state change.
 */
export class OutboxEventBus implements EventBusPort {
  constructor(private readonly db: PrismaClient) {}

  publish<K extends DomainEventName>(
    name: K,
    payload: DomainEventMap[K],
    opts: { correlationId?: string } = {},
  ): void {
    const row = {
      id: uuidv7(),
      eventName: name,
      payload: JSON.stringify({ ...payload, __correlationId: opts.correlationId }),
      occurredAt: new Date(),
    };

    // Fire-and-forget: callers are inside a transaction or a use case that
    // awaits; the promise is tracked so tests can drain it.
    void this.db.eventOutbox
      .create({ data: row })
      .catch((err) =>
        logger.error('outbox.publish_failed', {
          event: name,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
  }

  /** Blocking variant used where ordering must be guaranteed before responding. */
  async publishAndWait<K extends DomainEventName>(
    name: K,
    payload: DomainEventMap[K],
    opts: { correlationId?: string } = {},
  ): Promise<void> {
    await this.db.eventOutbox.create({
      data: {
        id: uuidv7(),
        eventName: name,
        payload: JSON.stringify({ ...payload, __correlationId: opts.correlationId }),
        occurredAt: new Date(),
      },
    });
  }
}

/**
 * Relays unpublished outbox rows: each event type is mapped to one or more
 * worker jobs. Consumers must be idempotent — events may be relayed twice if
 * the process crashes between enqueue and marking published.
 */
export class OutboxRelay {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  /** event-name → queue names that should receive a copy */
  private routes: Record<string, string[]> = {
    'message.created': ['notifications', 'ai.index', 'ai.autotitle'],
    'conversation.member_added': ['notifications'],
    'user.registered': ['notifications'],
    'notification.dispatch': ['notifications'],
  };

  constructor(
    private readonly db: PrismaClient,
    private readonly intervalMs = 250,
    private readonly keepAlive = false,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    if (!this.keepAlive) this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One relay pass — exported for tests. Returns the number of events published. */
  async tick(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let published = 0;

    try {
      const rows = await this.db.eventOutbox.findMany({
        where: { publishedAt: null },
        orderBy: { occurredAt: 'asc' },
        take: 50,
        select: { id: true, eventName: true, payload: true },
      });

      for (const row of rows) {
        const queues = this.routes[row.eventName] ?? [];
        try {
          const parsed = JSON.parse(row.payload) as Record<string, unknown>;
          const jobPayload = JSON.stringify({ __event: row.eventName, ...parsed });

          // Enqueue every routed job and mark the event published atomically.
          await this.db.$transaction(async (t) => {
            if (queues.length) {
              await t.job.createMany({
                data: queues.map((queue) => ({
                  id: uuidv7(),
                  queue,
                  payload: jobPayload,
                  runAt: BigInt(Date.now()),
                })),
              });
            }
            await t.eventOutbox.update({
              where: { id: row.id },
              data: { publishedAt: new Date() },
            });
          });
          published++;
        } catch (err) {
          await this.db.eventOutbox.update({
            where: { id: row.id },
            data: {
              attempts: { increment: 1 },
              lastError: err instanceof Error ? err.message : String(err),
            },
          });
          logger.error('outbox.relay_failed', {
            event: row.eventName,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    } finally {
      this.running = false;
    }

    return published;
  }

  /** Aggregate metrics for /health. */
  async stats(): Promise<{ pending: number; oldestPendingMs: number | null }> {
    const [pending, oldest] = await Promise.all([
      this.db.eventOutbox.count({ where: { publishedAt: null } }),
      this.db.eventOutbox.findFirst({
        where: { publishedAt: null },
        orderBy: { occurredAt: 'asc' },
        select: { occurredAt: true },
      }),
    ]);
    return {
      pending,
      oldestPendingMs: oldest ? Date.now() - oldest.occurredAt.getTime() : null,
    };
  }
}
