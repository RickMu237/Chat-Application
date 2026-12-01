/**
 * Worker entrypoint — event-driven background processing (blueprint §10).
 * Runs the outbox relay and consumes queues:
 *   notifications  — in-app + outbound delivery for offline users
 *   ai.index       — incremental AI indexing hooks
 *   ai.autotitle   — names unnamed DM threads
 *   media.cleanup  — removes orphaned pending attachments
 */
import nodemailer from 'nodemailer';
import { buildContainer } from '../../api/src/composition/container.ts';
import { config } from '../../api/src/config/config.ts';
import { logger } from '../../api/src/shared/infrastructure/logger.ts';
import { registerNotificationHandlers } from './jobs/notifications.ts';
import { registerAIIndexHandlers } from './jobs/ai-index.ts';
import { registerMaintenanceHandlers } from './jobs/maintenance.ts';
import { JobQueue } from '../../api/src/shared/infrastructure/job-queue.ts';
import { OutboxRelay } from '../../api/src/shared/infrastructure/outbox.ts';

const log = logger.child({ service: 'chat-worker' });
const container = await buildContainer();
const { fanout } = container;

// The worker owns its own relay + queue with foreground timers: in a split
// deployment the API process must not be what keeps the consumer alive.
const relay = new OutboxRelay(container.db, 400, true);
const queue = new JobQueue(container.db, { pollMs: 300, keepAlive: true });

const mailer = config.mail.smtpUrl
  ? nodemailer.createTransport(config.mail.smtpUrl)
  : null;
if (!mailer) {
  log.info('worker.mail_disabled', { note: 'SMTP_URL not set — outbound email will be logged, not sent' });
}

registerNotificationHandlers({
  queue,
  db: container.db,
  notifications: container.notifications,
  conversations: container.conversations,
  fanout,
  mailer,
  log,
});
registerAIIndexHandlers({
  queue,
  db: container.db,
  ai: container.ai,
  conversations: container.conversations,
  messages: container.messages,
  index: container.index,
  log,
});
registerMaintenanceHandlers({ queue, db: container.db, storage: container.storage, log });

relay.start();
queue.start();

log.info('worker.started', { queues: ['notifications', 'ai.index', 'ai.autotitle', 'media.cleanup'] });

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info('worker.shutdown', { signal });
  relay.stop();
  await queue.stop();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
