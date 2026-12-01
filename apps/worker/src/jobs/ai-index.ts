/**
 * AI background jobs.
 *  ai.index      — embeds new messages into PostgreSQL/pgvector
 *  ai.autotitle  — titles unnamed direct threads from their first messages
 *
 * The index is what lets the assistant answer from real conversation history:
 * every message becomes a row in message_embeddings with a vector attached.
 */
import type { PrismaClient } from '@prisma/client';
import type { JobQueue } from '../../../api/src/shared/infrastructure/job-queue.ts';
import type { SemanticIndexPort } from '../../../api/src/shared/application/ports.ts';
import type { AIService } from '../../../api/src/modules/ai-assistant/application/ai-service.ts';
import type { ConversationService } from '../../../api/src/modules/conversations/application/conversation-service.ts';
import type { MessageService } from '../../../api/src/modules/messages/application/message-service.ts';
import type { Logger } from '../../../api/src/shared/infrastructure/logger.ts';
import type { DomainEventMap } from '../../../api/src/shared/domain/events.ts';

interface Deps {
  queue: JobQueue;
  db: PrismaClient;
  ai: AIService;
  conversations: ConversationService;
  messages: MessageService;
  index: SemanticIndexPort;
  log: Logger;
}

export function registerAIIndexHandlers(deps: Deps): void {
  const { queue, db, ai, conversations, index, log } = deps;

  /**
   * Semantic indexing: write the message text (and its embedding when an
   * embedding provider is configured) into message_embeddings.
   */
  queue.register(
    'ai.index',
    async (payload: DomainEventMap['message.created'] & { __event?: string }) => {
      if (payload.__event !== 'message.created') return;

      const message = await db.message.findUnique({
        where: { id: payload.messageId },
        select: { body: true, type: true, deletedAt: true },
      });
      if (!message || !message.body || message.deletedAt) return;
      if (message.type === 'system') return;

      await index.upsert(payload.messageId, payload.conversationId, message.body.slice(0, 8000));
      log.debug('ai.indexed', { messageId: payload.messageId, engine: index.engine });
    },
  );

  /**
   * Auto-title a direct conversation once its first exchange settles.
   * Group chats carry user-provided names, so only DMs are considered.
   */
  queue.register(
    'ai.autotitle',
    async (payload: DomainEventMap['message.created'] & { __event?: string }) => {
      if (payload.__event !== 'message.created') return;

      const conversation = await db.conversation.findUnique({
        where: { id: payload.conversationId },
        select: { id: true, type: true, name: true },
      });
      if (!conversation || conversation.type !== 'direct' || conversation.name) return;

      const count = await db.message.count({ where: { conversationId: conversation.id } });
      if (count !== 6) return; // exactly when the thread has enough signal

      try {
        const memberIds = await conversations.memberIds(conversation.id);
        const viewer = payload.senderId;
        const title = await ai.makeThreadTitle(viewer, conversation.id);

        await db.aiCache.upsert({
          where: { cacheKey: `title:${conversation.id}` },
          create: {
            cacheKey: `title:${conversation.id}`,
            value: JSON.stringify({ title, memberIds }),
            expiresAt: BigInt(Date.now() + 7 * 86_400_000),
          },
          update: {
            value: JSON.stringify({ title, memberIds }),
            expiresAt: BigInt(Date.now() + 7 * 86_400_000),
          },
        });
        log.info('ai.thread_titled', { conversationId: conversation.id });
      } catch (err) {
        log.warn('ai.autotitle_failed', {
          conversationId: conversation.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );
}
