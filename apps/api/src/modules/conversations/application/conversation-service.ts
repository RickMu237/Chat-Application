/**
 * Conversations module — direct & group conversations, membership, roles.
 * Authorization lives here: every read/write verifies membership first.
 *
 * Data access: Prisma + PostgreSQL. Multi-step writes run in interactive
 * transactions so membership changes and their system messages are atomic.
 */
import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import { uuidv7 } from '../../../shared/domain/ids.ts';
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../../../shared/domain/errors.ts';
import type { EventBusPort } from '../../../shared/application/ports.ts';
import type { Logger } from '../../../shared/infrastructure/logger.ts';

export type ConversationRole = 'owner' | 'admin' | 'member';

export interface ConversationRow {
  id: string;
  type: 'direct' | 'group';
  name: string | null;
  description: string;
  avatar_color: string;
  created_by: string;
  direct_key: string | null;
  last_message_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface MemberRow {
  conversation_id: string;
  user_id: string;
  role: ConversationRole;
  joined_at: string;
  last_read_at: string | null;
  last_read_message_id: string | null;
  last_read_seq: number;
  cleared_at: string | null;
  muted: number;
}

export interface ConversationSummary {
  id: string;
  type: 'direct' | 'group';
  name: string;
  description: string;
  avatarColor: string;
  createdBy: string;
  lastMessageAt: string | null;
  createdAt: string;
  role: ConversationRole;
  muted: boolean;
  unreadCount: number;
  lastReadSeq: number;
  members: {
    id: string;
    displayName: string;
    handle: string;
    avatarColor: string;
    role: ConversationRole;
  }[];
  lastMessage: {
    id: string;
    senderId: string;
    senderName: string;
    body: string;
    type: string;
    createdAt: string;
    deletedAt: string | null;
  } | null;
}

const createDirectInput = z.object({ userId: z.string().min(1) });
const createGroupInput = z.object({
  name: z.string().trim().min(1, 'Give the group a name').max(80),
  description: z.string().trim().max(500).optional(),
  memberIds: z.array(z.string()).min(1, 'Add at least one member').max(100),
});
const addMembersInput = z.object({
  memberIds: z.array(z.string()).min(1).max(50),
});
const updateGroupInput = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().max(500).optional(),
});

const GROUP_COLORS = ['#8b5cf6', '#0ea5e9', '#f97316', '#22c55e', '#e11d48', '#eab308'];

const previewOf = (type: string, body: string, deleted: boolean): string => {
  if (deleted) return 'This message was deleted';
  if (type === 'attachment') return '📎 Attachment';
  return body.length > 120 ? `${body.slice(0, 117)}…` : body;
};

type PrismaConversation = {
  id: string;
  type: string;
  name: string | null;
  description: string;
  avatarColor: string;
  createdBy: string;
  directKey: string | null;
  lastMessageAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

const rowOfConversation = (c: PrismaConversation): ConversationRow => ({
  id: c.id,
  type: c.type as 'direct' | 'group',
  name: c.name,
  description: c.description,
  avatar_color: c.avatarColor,
  created_by: c.createdBy,
  direct_key: c.directKey,
  last_message_at: c.lastMessageAt ? c.lastMessageAt.toISOString() : null,
  created_at: c.createdAt.toISOString(),
  updated_at: c.updatedAt.toISOString(),
});

const rowOfMember = (m: {
  conversationId: string;
  userId: string;
  role: string;
  joinedAt: Date;
  lastReadAt: Date | null;
  lastReadMessageId: string | null;
  lastReadSeq: number;
  clearedAt: Date | null;
  muted: boolean;
}): MemberRow => ({
  conversation_id: m.conversationId,
  user_id: m.userId,
  role: m.role as ConversationRole,
  joined_at: m.joinedAt.toISOString(),
  last_read_at: m.lastReadAt ? m.lastReadAt.toISOString() : null,
  last_read_message_id: m.lastReadMessageId,
  last_read_seq: m.lastReadSeq,
  cleared_at: m.clearedAt ? m.clearedAt.toISOString() : null,
  muted: m.muted ? 1 : 0,
});

export class ConversationService {
  constructor(
    private readonly db: PrismaClient,
    private readonly events: EventBusPort,
    private readonly log: Logger,
  ) {}

  // ── queries ────────────────────────────────────────────────────────
  async memberOf(conversationId: string, userId: string): Promise<MemberRow | undefined> {
    const m = await this.db.conversationMember.findUnique({
      where: { conversationId_userId: { conversationId, userId } },
    });
    return m ? rowOfMember(m) : undefined;
  }

  async requireMember(conversationId: string, userId: string): Promise<MemberRow> {
    const membership = await this.memberOf(conversationId, userId);
    if (!membership) throw new ForbiddenError('You are not a member of this conversation');
    return membership;
  }

  async requireRole(
    conversationId: string,
    userId: string,
    roles: ConversationRole[],
  ): Promise<MemberRow> {
    const membership = await this.requireMember(conversationId, userId);
    if (!roles.includes(membership.role)) {
      throw new ForbiddenError('Only group admins can do that');
    }
    return membership;
  }

  async getRow(conversationId: string): Promise<ConversationRow | undefined> {
    const c = await this.db.conversation.findUnique({ where: { id: conversationId } });
    return c ? rowOfConversation(c) : undefined;
  }

  async requireRow(conversationId: string, userId: string): Promise<ConversationRow> {
    await this.requireMember(conversationId, userId);
    const row = await this.getRow(conversationId);
    if (!row) throw new NotFoundError('Conversation');
    return row;
  }

  async memberIds(conversationId: string): Promise<string[]> {
    const rows = await this.db.conversationMember.findMany({
      where: { conversationId },
      select: { userId: true },
    });
    return rows.map((r) => r.userId);
  }

  async displayName(row: ConversationRow, viewerId: string): Promise<string> {
    if (row.type === 'group') return row.name ?? 'Group';
    const other = await this.db.conversationMember.findFirst({
      where: { conversationId: row.id, userId: { not: viewerId } },
      include: { user: { select: { displayName: true } } },
    });
    return other?.user.displayName ?? 'Direct message';
  }

  /** List every conversation a user belongs to, newest activity first. */
  async listForUser(userId: string): Promise<ConversationSummary[]> {
    const memberships = await this.db.conversationMember.findMany({
      where: { userId },
      include: { conversation: true },
    });

    const sorted = memberships.sort((a, b) => {
      const aAt = a.conversation.lastMessageAt ?? a.conversation.createdAt;
      const bAt = b.conversation.lastMessageAt ?? b.conversation.createdAt;
      return bAt.getTime() - aAt.getTime();
    });

    return Promise.all(
      sorted.map((m) =>
        this.toSummary(rowOfConversation(m.conversation), userId, {
          role: m.role as ConversationRole,
          muted: m.muted,
          last_read_seq: m.lastReadSeq,
          cleared_at: m.clearedAt ? m.clearedAt.toISOString() : null,
        }),
      ),
    );
  }

  async toSummary(
    row: ConversationRow,
    viewerId: string,
    meta: {
      role: ConversationRole;
      muted: boolean | number;
      last_read_seq: number;
      cleared_at?: string | null;
    },
  ): Promise<ConversationSummary> {
    const [memberRows, lastMessageRaw, unread, name] = await Promise.all([
      this.db.conversationMember.findMany({
        where: { conversationId: row.id },
        include: { user: true },
      }),
      this.db.message.findFirst({
        where: {
          conversationId: row.id,
          ...(meta.cleared_at ? { createdAt: { gt: new Date(meta.cleared_at) } } : {}),
        },
        orderBy: { seq: 'desc' },
        include: { sender: { select: { displayName: true } } },
      }),
      this.db.message.count({
        where: {
          conversationId: row.id,
          seq: { gt: meta.last_read_seq },
          senderId: { not: viewerId },
          deletedAt: null,
        },
      }),
      this.displayName(row, viewerId),
    ]);

    // Deterministic member order: owner → admin → member, then name.
    const roleRank = (r: string) => (r === 'owner' ? 0 : r === 'admin' ? 1 : 2);
    const members = memberRows
      .sort(
        (a, b) =>
          roleRank(a.role) - roleRank(b.role) ||
          a.user.displayName.localeCompare(b.user.displayName),
      )
      .map((m) => ({
        id: m.user.id,
        displayName: m.user.displayName,
        handle: m.user.handle,
        avatarColor: m.user.avatarColor,
        role: m.role as ConversationRole,
      }));

    return {
      id: row.id,
      type: row.type,
      name,
      description: row.description,
      avatarColor: row.avatar_color,
      createdBy: row.created_by,
      lastMessageAt: row.last_message_at,
      createdAt: row.created_at,
      role: meta.role,
      muted: Boolean(meta.muted),
      unreadCount: unread,
      lastReadSeq: meta.last_read_seq,
      members,
      lastMessage: lastMessageRaw
        ? {
            id: lastMessageRaw.id,
            senderId: lastMessageRaw.senderId,
            senderName: lastMessageRaw.sender.displayName,
            body: previewOf(
              lastMessageRaw.type,
              lastMessageRaw.body,
              Boolean(lastMessageRaw.deletedAt),
            ),
            type: lastMessageRaw.type,
            createdAt: lastMessageRaw.createdAt.toISOString(),
            deletedAt: lastMessageRaw.deletedAt ? lastMessageRaw.deletedAt.toISOString() : null,
          }
        : null,
    };
  }

  async getSummary(conversationId: string, userId: string): Promise<ConversationSummary> {
    const row = await this.requireRow(conversationId, userId);
    const membership = await this.requireMember(conversationId, userId);
    return this.toSummary(row, userId, {
      role: membership.role,
      muted: membership.muted,
      last_read_seq: membership.last_read_seq,
      cleared_at: membership.cleared_at,
    });
  }

  // ── commands ───────────────────────────────────────────────────────
  async createDirect(actorId: string, raw: unknown): Promise<ConversationSummary> {
    const input = createDirectInput.safeParse(raw);
    if (!input.success) throw new ValidationError('Choose someone to message');
    const otherId = input.data.userId;
    if (otherId === actorId) throw new BadRequestError('You cannot message yourself');

    const other = await this.db.user.findUnique({ where: { id: otherId }, select: { id: true } });
    if (!other) throw new NotFoundError('User');

    const directKey = [actorId, otherId].sort().join(':');
    const existing = await this.db.conversation.findUnique({ where: { directKey } });

    if (existing) return this.getSummary(existing.id, actorId);

    const id = uuidv7();
    const now = new Date();

    await this.db.$transaction(async (t) => {
      await t.conversation.create({
        data: {
          id,
          type: 'direct',
          directKey,
          createdBy: actorId,
          createdAt: now,
          updatedAt: now,
        },
      });
      await t.conversationMember.createMany({
        data: [
          { conversationId: id, userId: actorId, role: 'member', joinedAt: now },
          { conversationId: id, userId: otherId, role: 'member', joinedAt: now },
        ],
      });
      this.events.publish('conversation.created', {
        conversationId: id,
        type: 'direct',
        actorId,
        memberIds: [actorId, otherId],
        name: null,
      });
    });

    this.log.info('conversation.direct_created', { conversationId: id, actorId });
    return this.getSummary(id, actorId);
  }

  async createGroup(actorId: string, raw: unknown): Promise<ConversationSummary> {
    const input = createGroupInput.safeParse(raw);
    if (!input.success) {
      const first = Object.values(input.error.flatten().fieldErrors).flat()[0];
      throw new ValidationError(first ?? 'Check the group details');
    }
    const { name, description = '', memberIds } = input.data;

    const unique = [...new Set(memberIds.filter((id) => id !== actorId))];
    const found = await this.db.user.count({ where: { id: { in: unique } } });
    if (found !== unique.length) throw new NotFoundError('User');

    const id = uuidv7();
    const now = new Date();
    const color = GROUP_COLORS[Math.floor(Math.random() * GROUP_COLORS.length)]!;

    await this.db.$transaction(async (t) => {
      await t.conversation.create({
        data: {
          id,
          type: 'group',
          name,
          description,
          avatarColor: color,
          createdBy: actorId,
          createdAt: now,
          updatedAt: now,
        },
      });
      await t.conversationMember.createMany({
        data: [
          { conversationId: id, userId: actorId, role: 'owner', joinedAt: now },
          ...unique.map((uid) => ({
            conversationId: id,
            userId: uid,
            role: 'member',
            joinedAt: now,
          })),
        ],
      });
      this.events.publish('conversation.created', {
        conversationId: id,
        type: 'group',
        actorId,
        memberIds: [actorId, ...unique],
        name,
      });
    });

    this.log.info('conversation.group_created', {
      conversationId: id,
      actorId,
      size: unique.length + 1,
    });
    return this.getSummary(id, actorId);
  }

  async updateGroup(
    actorId: string,
    conversationId: string,
    raw: unknown,
  ): Promise<ConversationSummary> {
    const row = await this.requireRow(conversationId, actorId);
    if (row.type !== 'group') throw new BadRequestError('Only groups can be edited');
    await this.requireRole(conversationId, actorId, ['owner', 'admin']);

    const input = updateGroupInput.safeParse(raw);
    if (!input.success) throw new ValidationError('Check the group details');
    const { name, description } = input.data;

    await this.db.conversation.update({
      where: { id: conversationId },
      data: {
        ...(name !== undefined ? { name } : {}),
        ...(description !== undefined ? { description } : {}),
      },
    });
    return this.getSummary(conversationId, actorId);
  }

  async addMembers(
    actorId: string,
    conversationId: string,
    raw: unknown,
  ): Promise<{ added: number; summary: ConversationSummary }> {
    const row = await this.requireRow(conversationId, actorId);
    if (row.type !== 'group') throw new BadRequestError('Only groups have members');
    await this.requireRole(conversationId, actorId, ['owner', 'admin']);

    const input = addMembersInput.safeParse(raw);
    if (!input.success) throw new ValidationError('Choose people to add');

    const existing = new Set(await this.memberIds(conversationId));
    const toAdd = input.data.memberIds.filter((id) => !existing.has(id));
    if (toAdd.length === 0) {
      return { added: 0, summary: await this.getSummary(conversationId, actorId) };
    }

    const found = await this.db.user.count({ where: { id: { in: toAdd } } });
    if (found !== toAdd.length) throw new NotFoundError('User');

    const now = new Date();
    await this.db.$transaction(async (t) => {
      await t.conversationMember.createMany({
        data: toAdd.map((uid) => ({
          conversationId,
          userId: uid,
          role: 'member',
          joinedAt: now,
        })),
      });

      // System message announcing the change.
      const last = await t.message.findFirst({
        where: { conversationId },
        orderBy: { seq: 'desc' },
        select: { seq: true },
      });
      await t.message.create({
        data: {
          id: uuidv7(),
          conversationId,
          senderId: actorId,
          type: 'system',
          body: `${toAdd.length} ${toAdd.length === 1 ? 'person was' : 'people were'} added to the group`,
          seq: (last?.seq ?? 0) + 1,
          createdAt: now,
        },
      });
      await t.conversation.update({
        where: { id: conversationId },
        data: { lastMessageAt: now, updatedAt: now },
      });

      this.events.publish('conversation.member_added', {
        conversationId,
        actorId,
        memberIds: toAdd,
      });
    });

    return { added: toAdd.length, summary: await this.getSummary(conversationId, actorId) };
  }

  async removeMember(
    actorId: string,
    conversationId: string,
    targetId: string,
  ): Promise<ConversationSummary> {
    const row = await this.requireRow(conversationId, actorId);
    if (row.type !== 'group') throw new BadRequestError('Only groups have members');
    if (targetId !== actorId) await this.requireRole(conversationId, actorId, ['owner', 'admin']);

    const target = await this.memberOf(conversationId, targetId);
    if (!target) throw new NotFoundError('Member');
    if (target.role === 'owner') throw new ForbiddenError('The group owner cannot be removed');

    await this.db.$transaction(async (t) => {
      await t.conversationMember.delete({
        where: { conversationId_userId: { conversationId, userId: targetId } },
      });
      this.events.publish('conversation.member_removed', {
        conversationId,
        actorId,
        memberId: targetId,
        reason: targetId === actorId ? 'left' : 'removed',
      });
    });

    const remaining = await this.memberIds(conversationId);
    const nextViewer = actorId === targetId ? (remaining[0] ?? actorId) : actorId;
    return this.getSummary(conversationId, nextViewer);
  }

  async setRole(
    actorId: string,
    conversationId: string,
    targetId: string,
    role: 'admin' | 'member',
  ): Promise<void> {
    const row = await this.requireRow(conversationId, actorId);
    if (row.type !== 'group') throw new BadRequestError('Only groups have roles');
    await this.requireRole(conversationId, actorId, ['owner']);

    const target = await this.memberOf(conversationId, targetId);
    if (!target) throw new NotFoundError('Member');
    if (target.role === 'owner') throw new ForbiddenError('Cannot change the owner’s role');

    await this.db.conversationMember.update({
      where: { conversationId_userId: { conversationId, userId: targetId } },
      data: { role },
    });
  }

  async toggleMute(userId: string, conversationId: string): Promise<{ muted: boolean }> {
    const membership = await this.requireMember(conversationId, userId);
    const muted = !membership.muted;

    await this.db.conversationMember.update({
      where: { conversationId_userId: { conversationId, userId } },
      data: { muted },
    });
    return { muted };
  }

  async leave(actorId: string, conversationId: string): Promise<void> {
    const row = await this.requireRow(conversationId, actorId);
    if (row.type !== 'group') throw new BadRequestError('Leave is only available for groups');
    const membership = await this.requireMember(conversationId, actorId);

    await this.db.$transaction(async (t) => {
      await t.conversationMember.delete({
        where: { conversationId_userId: { conversationId, userId: actorId } },
      });

      // Hand ownership to the longest-standing remaining member.
      if (membership.role === 'owner') {
        const next = await t.conversationMember.findFirst({
          where: { conversationId },
          orderBy: { joinedAt: 'asc' },
        });
        if (next) {
          await t.conversationMember.update({
            where: { conversationId_userId: { conversationId, userId: next.userId } },
            data: { role: 'owner' },
          });
        }
      }

      this.events.publish('conversation.member_removed', {
        conversationId,
        actorId,
        memberId: actorId,
        reason: 'left',
      });
    });
  }

  /** Idempotent fetch-or-create for direct chats (used by AI assistant bootstrap). */
  async ensureDirect(actorId: string, otherId: string): Promise<string> {
    const directKey = [actorId, otherId].sort().join(':');
    const existing = await this.db.conversation.findUnique({
      where: { directKey },
      select: { id: true },
    });
    if (existing) return existing.id;
    const summary = await this.createDirect(actorId, { userId: otherId });
    return summary.id;
  }
}
