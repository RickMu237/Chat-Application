/**
 * Notification jobs.
 * Consumers are idempotent: a redelivered event must not duplicate
 * notifications or re-email a user (blueprint §10).
 */
import type { PrismaClient } from '@prisma/client';
import type { JobQueue } from '../../../api/src/shared/infrastructure/job-queue.ts';
import type { NotificationDTO } from '../../../api/src/modules/notifications/application/notification-service.ts';
import type { NotificationService } from '../../../api/src/modules/notifications/application/notification-service.ts';
import type { ConversationService } from '../../../api/src/modules/conversations/application/conversation-service.ts';
import type { RealtimeFanout } from '../../../api/src/realtime/socket-gateway.ts';
import type { Logger } from '../../../api/src/shared/infrastructure/logger.ts';
import type { DomainEventMap } from '../../../api/src/shared/domain/events.ts';
import { config } from '../../../api/src/config/config.ts';
import type { Transporter } from 'nodemailer';

export interface NotificationJobDeps {
  queue: JobQueue;
  db: PrismaClient;
  notifications: NotificationService;
  conversations: ConversationService;
  fanout: RealtimeFanout;
  mailer: Transporter | null;
  log: Logger;
}

type EventJob<T> = T & { __event?: string; __correlationId?: string };

async function maybeEmail(deps: NotificationJobDeps, userId: string, subject: string, text: string): Promise<void> {
  if (!deps.mailer || !config.mail.smtpUrl) {
    deps.log.debug('notify.email_skipped', { userId, subject });
    return;
  }
  const user = await deps.db.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (!user) return;
  try {
    await deps.mailer.sendMail({ from: config.mail.from, to: user.email, subject, text });
    deps.log.info('notify.email_sent', { userId });
  } catch (err) {
    deps.log.warn('notify.email_failed', { userId, error: err instanceof Error ? err.message : String(err) });
  }
}

export function registerNotificationHandlers(deps: NotificationJobDeps): void {
  const { queue, notifications, db, fanout, log } = deps;

  queue.register('notifications', async (payload: EventJob<DomainEventMap['message.created']>) => {
    if (payload.__event !== 'message.created' || !Array.isArray(payload.memberIds)) return;

    for (const memberId of payload.memberIds) {
      if (memberId === payload.senderId) continue;

      const membership = await db.conversationMember.findUnique({
        where: {
          conversationId_userId: {
            conversationId: payload.conversationId,
            userId: memberId,
          },
        },
        select: { muted: true },
      });
      if (!membership || membership.muted) continue;
      if (await notifications.existsFor(memberId, 'message', payload.conversationId, payload.messageId)) {
        continue;
      }

      const notification = await notifications.create({
        userId: memberId,
        type: 'message',
        title: payload.senderName,
        body: payload.preview,
        conversationId: payload.conversationId,
        messageId: payload.messageId,
      });

      fanout.toUsers([memberId], 'notification:new', notification);

      // Offline users get the durable channel (email now, push in production).
      if (!fanout.isUserConnected(memberId)) {
        await maybeEmail(deps, memberId, `${payload.senderName} sent a message`, payload.preview);
      }
    }
  });

  queue.register('notifications', async (payload: EventJob<DomainEventMap['conversation.member_added']>) => {
    if (payload.__event !== 'conversation.member_added' || !Array.isArray(payload.memberIds)) return;
    for (const memberId of payload.memberIds) {
      if (await notifications.existsFor(memberId, 'member_added', payload.conversationId)) continue;
      const summary = await trySummary(deps, payload.conversationId, memberId);
      if (!summary) continue;
      const notification = await notifications.create({
        userId: memberId,
        type: 'member_added',
        title: summary.name,
        body: 'You were added to the conversation',
        conversationId: payload.conversationId,
      });
      fanout.toUsers([memberId], 'conversation:upsert', summary);
      fanout.toUsers([memberId], 'notification:new', notification);
    }
  });

  queue.register('notifications', async (payload: EventJob<DomainEventMap['user.registered']>) => {
    if (payload.__event !== 'user.registered' || !payload.userId) return;
    if (await notifications.existsFor(payload.userId, 'welcome', '')) return;
    const notification = await notifications.create({
      userId: payload.userId,
      type: 'welcome',
      title: 'Welcome to Chat Platform 👋',
      body: 'Start a direct message or create a group. Aria, your AI assistant, is in your sidebar.',
    });
    fanout.toUsers([payload.userId], 'notification:new', notification);
    await maybeEmail(deps, payload.userId, 'Welcome to Chat Platform', 'Say hi to your team — or to Aria, your AI assistant.');
    log.debug('notify.welcome_sent', { userId: payload.userId });
  });
}

/** Safely resolve a summary; a removed member produces no notification. */
async function trySummary(
  deps: NotificationJobDeps,
  conversationId: string,
  memberId: string,
) {
  try {
    return await deps.conversations.getSummary(conversationId, memberId);
  } catch {
    return null;
  }
}
