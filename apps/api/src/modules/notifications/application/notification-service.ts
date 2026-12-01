/**
 * Notifications module — durable in-app notifications with read state.
 * Delivery to offline users (push/email) is handled by the worker.
 *
 * Data access: Prisma + PostgreSQL.
 */
import type { PrismaClient } from '@prisma/client';
import { uuidv7 } from '../../../shared/domain/ids.ts';

export interface NotificationDTO {
  id: string;
  type: string;
  title: string;
  body: string;
  conversationId: string | null;
  messageId: string | null;
  readAt: string | null;
  createdAt: string;
}

export class NotificationService {
  constructor(private readonly db: PrismaClient) {}

  async create(input: {
    userId: string;
    type: string;
    title: string;
    body: string;
    conversationId?: string;
    messageId?: string;
  }): Promise<NotificationDTO> {
    const row = await this.db.notification.create({
      data: {
        id: uuidv7(),
        userId: input.userId,
        type: input.type,
        title: input.title,
        body: input.body,
        conversationId: input.conversationId ?? null,
        messageId: input.messageId ?? null,
      },
    });

    return {
      id: row.id,
      type: row.type,
      title: row.title,
      body: row.body,
      conversationId: row.conversationId,
      messageId: row.messageId,
      readAt: row.readAt ? row.readAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async list(
    userId: string,
    limit = 30,
  ): Promise<{ items: NotificationDTO[]; unreadCount: number }> {
    const [rows, unreadCount] = await Promise.all([
      this.db.notification.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: Math.min(limit, 100),
      }),
      this.db.notification.count({ where: { userId, readAt: null } }),
    ]);

    return {
      unreadCount,
      items: rows.map((r) => ({
        id: r.id,
        type: r.type,
        title: r.title,
        body: r.body,
        conversationId: r.conversationId,
        messageId: r.messageId,
        readAt: r.readAt ? r.readAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  }

  async markRead(userId: string, notificationId?: string): Promise<void> {
    await this.db.notification.updateMany({
      where: {
        userId,
        readAt: null,
        ...(notificationId ? { id: notificationId } : {}),
      },
      data: { readAt: new Date() },
    });
  }

  /** Idempotent: an outbox event may be relayed more than once. */
  async existsFor(
    userId: string,
    type: string,
    conversationId: string,
    messageId?: string,
  ): Promise<boolean> {
    if (messageId) {
      const hit = await this.db.notification.findFirst({
        where: { userId, type, messageId },
        select: { id: true },
      });
      return Boolean(hit);
    }
    const recent = await this.db.notification.findFirst({
      where: {
        userId,
        type,
        conversationId,
        createdAt: { gt: new Date(Date.now() - 5 * 60_000) },
      },
      select: { id: true },
    });
    return Boolean(recent);
  }

  async unreadCount(userId: string): Promise<number> {
    return this.db.notification.count({ where: { userId, readAt: null } });
  }
}
