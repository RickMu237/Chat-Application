/**
 * Messages module — the reliable core of the product.
 *
 * Reliability guarantees (blueprint §10, §18):
 *  • Messages are persisted (with an outbox event in the same transaction)
 *    before the client receives an acknowledgement.
 *  • `clientId` makes retries idempotent — a duplicate submit returns the
 *    original message instead of creating a second one.
 *  • Per-conversation `seq` gives a total order and a cheap cursor for
 *    missed-message recovery and unread counting.
 *
 * Data access: Prisma + PostgreSQL. Write paths use an interactive
 * transaction so the message, attachment claim, conversation bump, read cursor
 * and outbox event all commit together.
 */
import { z } from 'zod';
import type { Prisma, PrismaClient } from '@prisma/client';
import { uuidv7 } from '../../../shared/domain/ids.ts';
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../../../shared/domain/errors.ts';
import type { EventBusPort } from '../../../shared/application/ports.ts';
import type { Logger } from '../../../shared/infrastructure/logger.ts';
import type { ConversationRole, ConversationService } from '../../conversations/application/conversation-service.ts';
import { config } from '../../../config/config.ts';

export interface MessageRow {
  id: string;
  conversation_id: string;
  sender_id: string;
  client_id: string | null;
  type: 'text' | 'attachment' | 'system';
  body: string;
  attachment_id: string | null;
  reply_to_id: string | null;
  seq: number;
  edited_at: string | null;
  deleted_at: string | null;
  created_at: string;
}

export interface ReactionSummary {
  emoji: string;
  count: number;
  mine: boolean;
}

export interface AttachmentInfo {
  id: string;
  name: string;
  mime: string;
  size: number;
  url: string;
}

export interface MessageDTO {
  id: string;
  conversationId: string;
  seq: number;
  sender: { id: string; displayName: string; avatarColor: string };
  type: 'text' | 'attachment' | 'system';
  body: string;
  clientId: string | null;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  replyTo: { id: string; body: string; senderName: string } | null;
  attachment: AttachmentInfo | null;
  reactions: ReactionSummary[];
  deliveredToAll: boolean;
  readByAll: boolean;
}

export interface HistoryPage {
  messages: MessageDTO[];
  hasMore: boolean;
  nextCursor: number | null;
}

const sendInput = z.object({
  clientId: z.string().min(1).max(64),
  body: z.string().max(config.limits.messageBodyMax).default(''),
  type: z.enum(['text', 'attachment']).default('text'),
  replyToId: z.string().nullish(),
  attachmentId: z.string().nullish(),
});

type PrismaMessage = {
  id: string;
  conversationId: string;
  senderId: string;
  clientId: string | null;
  type: string;
  body: string;
  attachmentId: string | null;
  replyToId: string | null;
  seq: number;
  editedAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
};

/** Prisma row → legacy snake_case shape used by the presenters. */
export const rowOf = (m: PrismaMessage): MessageRow => ({
  id: m.id,
  conversation_id: m.conversationId,
  sender_id: m.senderId,
  client_id: m.clientId,
  type: m.type as MessageRow['type'],
  body: m.body,
  attachment_id: m.attachmentId,
  reply_to_id: m.replyToId,
  seq: m.seq,
  edited_at: m.editedAt ? m.editedAt.toISOString() : null,
  deleted_at: m.deletedAt ? m.deletedAt.toISOString() : null,
  created_at: m.createdAt.toISOString(),
});

export class MessageService {
  constructor(
    private readonly db: PrismaClient,
    private readonly conversations: ConversationService,
    private readonly events: EventBusPort,
    private readonly log: Logger,
  ) {}

  // ── send ───────────────────────────────────────────────────────────
  async send(
    actorId: string,
    conversationId: string,
    raw: unknown,
    meta: { correlationId?: string } = {},
  ): Promise<{ message: MessageDTO; duplicate: boolean }> {
    await this.conversations.requireMember(conversationId, actorId);

    const parsed = sendInput.safeParse(raw);
    if (!parsed.success) {
      const first = Object.values(parsed.error.flatten().fieldErrors).flat()[0];
      throw new ValidationError(first ?? 'Invalid message');
    }
    const input = parsed.data;

    const body = input.body.trim();
    if (input.type === 'text' && !body) throw new BadRequestError('Message cannot be empty');

    if (input.attachmentId) {
      const attachment = await this.db.attachment.findUnique({
        where: { id: input.attachmentId },
        select: { id: true, uploaderId: true },
      });
      if (!attachment) throw new NotFoundError('Attachment');
      if (attachment.uploaderId !== actorId) {
        throw new ForbiddenError('That file isn’t yours to send');
      }
    }

    if (input.replyToId) {
      const reply = await this.db.message.findFirst({
        where: { id: input.replyToId, conversationId, deletedAt: null },
        select: { id: true },
      });
      if (!reply) throw new NotFoundError('Reply target');
    }

    const memberIds = await this.conversations.memberIds(conversationId);
    const sender = await this.db.user.findUnique({
      where: { id: actorId },
      select: { displayName: true },
    });

    const id = uuidv7();
    const now = new Date();

    type Outcome =
      | { kind: 'duplicate'; row: PrismaMessage }
      | { kind: 'created'; row: PrismaMessage };

    const outcome = await this.db.$transaction(
      async (t): Promise<Outcome> => {
        // Idempotency: the unique (conversation, sender, clientId) pair wins.
        const existing = await t.message.findFirst({
          where: { conversationId, senderId: actorId, clientId: input.clientId },
        });
        if (existing) return { kind: 'duplicate', row: existing };

        const last = await t.message.findFirst({
          where: { conversationId },
          orderBy: { seq: 'desc' },
          select: { seq: true },
        });
        const seq = (last?.seq ?? 0) + 1;

        const created = await t.message.create({
          data: {
            id,
            conversationId,
            senderId: actorId,
            clientId: input.clientId,
            type: input.type,
            body,
            attachmentId: input.attachmentId ?? null,
            replyToId: input.replyToId ?? null,
            seq,
            createdAt: now,
          },
        });

        if (input.attachmentId) {
          await t.attachment.update({
            where: { id: input.attachmentId },
            data: { status: 'claimed', messageId: id },
          });
        }

        await t.conversation.update({
          where: { id: conversationId },
          data: { lastMessageAt: now, updatedAt: now },
        });

        // The sender has implicitly read everything up to their own message.
        await t.conversationMember.updateMany({
          where: { conversationId, userId: actorId },
          data: { lastReadSeq: seq, lastReadAt: now, lastReadMessageId: id },
        });

        this.events.publish(
          'message.created',
          {
            messageId: id,
            conversationId,
            senderId: actorId,
            senderName: sender?.displayName ?? 'Someone',
            preview: input.type === 'attachment' ? '📎 Attachment' : body.slice(0, 160),
            memberIds,
            createdAt: now.toISOString(),
          },
          { correlationId: meta.correlationId },
        );

        return { kind: 'created', row: created };
      },
      { timeout: 15000 },
    );

    if (outcome.kind === 'created') {
      this.log.info('message.sent', {
        conversationId,
        messageId: outcome.row.id,
        seq: outcome.row.seq,
        correlationId: meta.correlationId,
      });
    }

    return {
      message: await this.toDTO(rowOf(outcome.row), actorId),
      duplicate: outcome.kind === 'duplicate',
    };
  }

  // ── history ────────────────────────────────────────────────────────
  /** Keyset pagination: pass `before` = the oldest seq you already have. */
  async history(
    actorId: string,
    conversationId: string,
    before?: number,
    limit = 40,
  ): Promise<HistoryPage> {
    const membership = await this.conversations.requireMember(conversationId, actorId);
    const capped = Math.min(Math.max(limit, 1), 100);
    const clearedAt = membership.cleared_at ? new Date(membership.cleared_at) : null;

    const rows = await this.db.message.findMany({
      where: {
        conversationId,
        ...(before ? { seq: { lt: before } } : {}),
        ...(clearedAt ? { createdAt: { gt: clearedAt } } : {}),
      },
      orderBy: { seq: 'desc' },
      take: capped + 1,
    });

    const hasMore = rows.length > capped;
    const page = hasMore ? rows.slice(0, capped) : rows;
    const messages = await Promise.all(page.map((r) => this.toDTO(rowOf(r), actorId)));
    messages.reverse();
    return {
      messages,
      hasMore,
      nextCursor: page.length > 0 ? page[page.length - 1]!.seq : null,
    };
  }

  /** Messages after a known seq — used by reconnecting clients to recover gaps. */
  async since(
    actorId: string,
    conversationId: string,
    afterSeq: number,
    limit = 200,
  ): Promise<MessageDTO[]> {
    await this.conversations.requireMember(conversationId, actorId);
    const rows = await this.db.message.findMany({
      where: { conversationId, seq: { gt: afterSeq } },
      orderBy: { seq: 'asc' },
      take: Math.min(limit, 500),
    });
    return Promise.all(rows.map((r) => this.toDTO(rowOf(r), actorId)));
  }

  async getOne(actorId: string, messageId: string): Promise<MessageDTO> {
    const row = await this.db.message.findUnique({ where: { id: messageId } });
    if (!row) throw new NotFoundError('Message');
    await this.conversations.requireMember(row.conversationId, actorId);
    return this.toDTO(rowOf(row), actorId);
  }

  // ── edit / delete rules ────────────────────────────────────────────
  async edit(actorId: string, messageId: string, raw: unknown): Promise<MessageDTO> {
    const input = z
      .object({ body: z.string().trim().min(1).max(config.limits.messageBodyMax) })
      .safeParse(raw);
    if (!input.success) throw new ValidationError('Message cannot be empty');

    const row = await this.db.message.findUnique({ where: { id: messageId } });
    if (!row) throw new NotFoundError('Message');
    await this.conversations.requireMember(row.conversationId, actorId);
    if (row.senderId !== actorId) throw new ForbiddenError('You can only edit your own messages');
    if (row.deletedAt) throw new BadRequestError('Deleted messages cannot be edited');
    if (row.type !== 'text') throw new BadRequestError('Attachments cannot be edited');

    const updated = await this.db.message.update({
      where: { id: messageId },
      data: { body: input.data.body, editedAt: new Date() },
    });
    return this.toDTO(rowOf(updated), actorId);
  }

  /** Soft delete; moderators can delete others' messages in groups. */
  async softDelete(actorId: string, messageId: string): Promise<MessageDTO> {
    const row = await this.db.message.findUnique({ where: { id: messageId } });
    if (!row) throw new NotFoundError('Message');

    const membership = await this.conversations.requireMember(row.conversationId, actorId);
    const isModerator = membership.role === 'owner' || membership.role === 'admin';
    if (row.senderId !== actorId && !isModerator) {
      throw new ForbiddenError('You can only delete your own messages');
    }
    if (row.deletedAt) return this.toDTO(rowOf(row), actorId);

    const now = new Date();
    const [updated] = await this.db.$transaction([
      this.db.message.update({
        where: { id: messageId },
        data: { deletedAt: now, body: '' },
      }),
      this.db.reaction.deleteMany({ where: { messageId } }),
    ]);
    return this.toDTO(rowOf(updated), actorId);
  }

  // ── reactions ──────────────────────────────────────────────────────
  async toggleReaction(actorId: string, messageId: string, emoji: string): Promise<ReactionSummary[]> {
    if (!emoji || emoji.length > 12) throw new BadRequestError('Invalid reaction');

    const row = await this.db.message.findUnique({ where: { id: messageId } });
    if (!row) throw new NotFoundError('Message');
    if (row.deletedAt) throw new BadRequestError('Deleted messages cannot be reacted to');
    await this.conversations.requireMember(row.conversationId, actorId);

    const key = { messageId_userId_emoji: { messageId, userId: actorId, emoji } };
    const existing = await this.db.reaction.findUnique({ where: key });

    if (existing) {
      await this.db.reaction.delete({ where: key });
    } else {
      await this.db.reaction.create({ data: { messageId, userId: actorId, emoji } });
    }

    const map = await this.reactionsFor([messageId], actorId);
    return map.get(messageId) ?? [];
  }

  // ── receipts ───────────────────────────────────────────────────────
  /**
   * Mark everything up to `seq` (or the latest message) as read for the user.
   * Returns the seq the client should persist as its read cursor.
   */
  async markRead(
    actorId: string,
    conversationId: string,
    upToSeq?: number,
  ): Promise<{ lastReadSeq: number; messageId: string | null }> {
    await this.conversations.requireMember(conversationId, actorId);

    const latest = await this.db.message.findFirst({
      where: { conversationId },
      orderBy: { seq: 'desc' },
      select: { id: true, seq: true },
    });
    const target = Math.min(upToSeq ?? latest?.seq ?? 0, latest?.seq ?? 0);
    if (!latest || target <= 0) return { lastReadSeq: 0, messageId: null };

    const now = new Date();
    await this.db.$transaction(async (t) => {
      await t.conversationMember.updateMany({
        where: { conversationId, userId: actorId },
        data: { lastReadSeq: target, lastReadAt: now, lastReadMessageId: latest.id },
      });

      // Receipt rows for every message the user just caught up on.
      const unread = await t.message.findMany({
        where: { conversationId, seq: { lte: target }, senderId: { not: actorId } },
        select: { id: true },
      });

      if (unread.length) {
        await t.messageReceipt.createMany({
          data: unread.map((m) => ({
            messageId: m.id,
            userId: actorId,
            deliveredAt: now,
            readAt: now,
          })),
          skipDuplicates: true,
        });
        await t.messageReceipt.updateMany({
          where: { userId: actorId, messageId: { in: unread.map((m) => m.id) } },
          data: { readAt: now },
        });
      }

      this.events.publish('message.read', {
        conversationId,
        userId: actorId,
        upToMessageId: latest.id,
      });
    });

    return { lastReadSeq: target, messageId: latest.id };
  }

  /** Delivery receipts: stamped for the given user across the conversation. */
  async markDelivered(userId: string, conversationId: string): Promise<void> {
    if (!(await this.conversations.memberOf(conversationId, userId))) return;

    const now = new Date();
    await this.db.$executeRaw`
      INSERT INTO "message_receipts" ("message_id", "user_id", "delivered_at")
      SELECT m."id", ${userId}, ${now}
      FROM "messages" m
      WHERE m."conversation_id" = ${conversationId}
        AND m."sender_id" <> ${userId}
        AND NOT EXISTS (
          SELECT 1 FROM "message_receipts" r
          WHERE r."message_id" = m."id" AND r."user_id" = ${userId}
        )
      ON CONFLICT ("message_id", "user_id")
      DO UPDATE SET "delivered_at" = COALESCE("message_receipts"."delivered_at", EXCLUDED."delivered_at")
    `;
  }

  /** Per-message receipt detail for the “message info” popover. */
  async receiptDetail(
    actorId: string,
    messageId: string,
  ): Promise<{
    delivered: { id: string; displayName: string }[];
    read: { id: string; displayName: string }[];
  }> {
    await this.getOne(actorId, messageId); // authorization

    const rows = await this.db.messageReceipt.findMany({
      where: { messageId },
      include: { user: { select: { id: true, displayName: true } } },
    });

    return {
      delivered: rows
        .filter((r) => r.deliveredAt)
        .map((r) => ({ id: r.user.id, displayName: r.user.displayName })),
      read: rows.filter((r) => r.readAt).map((r) => ({ id: r.user.id, displayName: r.user.displayName })),
    };
  }

  // ── mapping ────────────────────────────────────────────────────────
  async toDTO(row: MessageRow, viewerId: string): Promise<MessageDTO> {
    const [sender, reply, att, reactionsMap, others] = await Promise.all([
      this.db.user.findUnique({
        where: { id: row.sender_id },
        select: { id: true, displayName: true, avatarColor: true },
      }),
      row.reply_to_id
        ? this.db.message.findUnique({
            where: { id: row.reply_to_id },
            include: { sender: { select: { displayName: true } } },
          })
        : Promise.resolve(null),
      row.attachment_id
        ? this.db.attachment.findUnique({ where: { id: row.attachment_id } })
        : Promise.resolve(null),
      this.reactionsFor([row.id], viewerId),
      this.conversations.memberIds(row.conversation_id),
    ]);

    const replyTo: MessageDTO['replyTo'] = reply
      ? {
          id: reply.id,
          body: reply.deletedAt ? 'Message deleted' : reply.body.slice(0, 140),
          senderName: reply.sender.displayName,
        }
      : null;

    const attachment: AttachmentInfo | null = att
      ? {
          id: att.id,
          name: att.originalName,
          mime: att.mimeType,
          size: att.sizeBytes,
          url: `/api/attachments/${att.id}/content`,
        }
      : null;

    const reactions = reactionsMap.get(row.id) ?? [];
    const recipients = others.filter((id) => id !== row.sender_id);

    let deliveredToAll = recipients.length === 0;
    let readByAll = recipients.length === 0;
    if (recipients.length > 0 && row.type !== 'system') {
      const grouped = await this.db.messageReceipt.groupBy({
        by: ['readAt', 'deliveredAt'],
        where: { messageId: row.id },
        _count: { _all: true },
      });
      let delivered = 0;
      let read = 0;
      for (const g of grouped) {
        if (g.deliveredAt) delivered += g._count._all;
        if (g.readAt) read += g._count._all;
      }
      deliveredToAll = delivered >= recipients.length;
      readByAll = read >= recipients.length;
    }

    return {
      id: row.id,
      conversationId: row.conversation_id,
      seq: row.seq,
      sender: sender
        ? { id: sender.id, displayName: sender.displayName, avatarColor: sender.avatarColor }
        : { id: row.sender_id, displayName: 'Unknown', avatarColor: '#94a3b8' },
      type: row.type,
      body: row.deleted_at ? '' : row.body,
      clientId: row.client_id,
      createdAt: row.created_at,
      editedAt: row.edited_at,
      deletedAt: row.deleted_at,
      replyTo,
      attachment,
      reactions,
      deliveredToAll,
      readByAll,
    };
  }

  private async reactionsFor(
    messageIds: string[],
    viewerId: string,
  ): Promise<Map<string, ReactionSummary[]>> {
    if (messageIds.length === 0) return new Map();

    const rows = await this.db.reaction.findMany({
      where: { messageId: { in: messageIds } },
      select: { messageId: true, emoji: true, userId: true },
    });

    const map = new Map<string, ReactionSummary[]>();
    for (const r of rows) {
      const list = map.get(r.messageId) ?? [];
      let entry = list.find((e) => e.emoji === r.emoji);
      if (!entry) {
        entry = { emoji: r.emoji, count: 0, mine: false };
        list.push(entry);
      }
      entry.count++;
      if (r.userId === viewerId) entry.mine = true;
      map.set(r.messageId, list);
    }
    return map;
  }

  /** Exposed for search + AI modules (read-only, permission-checked there). */
  async toDTOForSearch(row: MessageRow, viewerId: string): Promise<MessageDTO> {
    return this.toDTO(row, viewerId);
  }
}

export type { ConversationRole };
export type MessageSeed = Prisma.MessageUncheckedCreateInput;
