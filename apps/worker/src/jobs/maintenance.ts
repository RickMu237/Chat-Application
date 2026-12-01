/**
 * Maintenance jobs — orphaned attachment cleanup and expired cache trimming.
 * Scheduled with delayed jobs so the worker stays stateless between restarts.
 */
import type { PrismaClient } from '@prisma/client';
import type { JobQueue } from '../../../api/src/shared/infrastructure/job-queue.ts';
import type { ObjectStoragePort } from '../../../api/src/shared/application/ports.ts';
import type { Logger } from '../../../api/src/shared/infrastructure/logger.ts';

interface Deps {
  queue: JobQueue;
  db: PrismaClient;
  storage: ObjectStoragePort;
  log: Logger;
}

export function registerMaintenanceHandlers(deps: Deps): void {
  const { queue, db, storage, log } = deps;

  queue.register('media.cleanup', async () => {
    // Uploads never attached to a message after 24h are garbage.
    const cutoff = new Date(Date.now() - 24 * 3_600_000);
    const orphans = await db.attachment.findMany({
      where: { messageId: null, status: 'uploaded', createdAt: { lt: cutoff } },
      select: { id: true, storageKey: true },
    });

    for (const row of orphans) {
      await storage.delete(row.storageKey);
      await db.attachment.delete({ where: { id: row.id } });
    }

    // Trim expired AI cache rows.
    await db.aiCache.deleteMany({ where: { expiresAt: { lt: BigInt(Date.now()) } } });

    // Completed jobs older than a week.
    await db.job.deleteMany({
      where: { completedAt: { not: null, lt: new Date(Date.now() - 7 * 86_400_000) } },
    });

    // Orphaned embeddings (message deleted).
    await db.$executeRaw`
      DELETE FROM "message_embeddings" e
      WHERE NOT EXISTS (SELECT 1 FROM "messages" m WHERE m."id" = e."message_id")
    `;

    if (orphans.length) log.info('media.cleanup_done', { removed: orphans.length });

    await queue.enqueue('media.cleanup', {}, 3_600_000); // reschedule hourly
  });

  // Kick off the chain at startup (idempotent enough for a single worker).
  void queue.enqueue('media.cleanup', {}, 60_000);
}
