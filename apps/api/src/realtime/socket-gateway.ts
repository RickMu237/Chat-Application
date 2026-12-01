/**
 * Socket.IO gateway — the realtime presentation layer.
 *
 * Sockets are used for *delivery and ephemeral signals* (presence, typing,
 * receipts, fan-out). Durable writes go through REST/use-cases so retries and
 * idempotency stay simple and auditable; the socket layer never owns state.
 *
 * Rooms:
 *   user:{userId}        — every socket of one user (multi-tab)
 *   conv:{conversationId} — every member socket of a conversation
 */
import type { Server } from 'socket.io';
import type { PrismaClient } from '@prisma/client';
import type { PresencePort, RealtimePort, TokenPort } from '../shared/application/ports.ts';
import type { ConversationService } from '../modules/conversations/application/conversation-service.ts';
import type { MessageService } from '../modules/messages/application/message-service.ts';
import type { UserService } from '../modules/users/application/user-service.ts';
import type { Logger } from '../shared/infrastructure/logger.ts';
import { logger as rootLogger } from '../shared/infrastructure/logger.ts';

interface SocketData {
  userId: string;
  displayName: string;
}

export class RealtimeFanout implements RealtimePort {
  constructor(private readonly io: () => Server | null) {}

  toUsers(userIds: string[], event: string, payload: unknown): void {
    const io = this.io();
    if (!io) return;
    for (const id of userIds) io.to(`user:${id}`).emit(event, payload);
  }

  toConversation(conversationId: string, event: string, payload: unknown): void {
    this.io()?.to(`conv:${conversationId}`).emit(event, payload);
  }

  isUserConnected(userId: string): boolean {
    const io = this.io();
    if (!io) return false;
    return (io.sockets.adapter.rooms.get(`user:${userId}`)?.size ?? 0) > 0;
  }

  /** Ensure a user's live sockets are subscribed to a conversation room. */
  joinConversation(userId: string, conversationId: string): void {
    this.io()?.in(`user:${userId}`).socketsJoin(`conv:${conversationId}`);
  }

  leaveConversation(userId: string, conversationId: string): void {
    this.io()?.in(`user:${userId}`).socketsLeave(`conv:${conversationId}`);
  }
}

export class SocketGateway {
  private io: Server | null = null;
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly deps: {
      db: PrismaClient;
      tokens: TokenPort;
      presence: PresencePort;
      conversations: ConversationService;
      messages: MessageService;
      users: UserService;
      fanout: RealtimeFanout;
      log: Logger;
    },
  ) {}

  attach(io: Server): void {
    this.io = io;
    const { tokens, presence, conversations, messages } = this.deps;

    io.use((socket, next) => {
      try {
        const token =
          (socket.handshake.auth?.token as string | undefined) ??
          (socket.handshake.query?.token as string | undefined) ??
          '';
        const claims = tokens.verifyAccessToken(token);
        (socket.data as SocketData).userId = claims.sub;
        (socket.data as SocketData).displayName = claims.name;
        next();
      } catch {
        next(new Error('unauthorized'));
      }
    });

    io.on('connection', async (socket) => {
      const { userId, displayName } = socket.data as SocketData;
      const log = this.deps.log.child({ userId, socketId: socket.id });
      log.debug('socket.connected');

      const wasOnline = presence.isOnline(userId);
      socket.join(`user:${userId}`);
      presence.connect(userId, socket.id);

      // Subscribe to every conversation the user is a member of.
      const conversationIds = (
        await this.deps.db.conversationMember.findMany({
          where: { userId },
          select: { conversationId: true },
        })
      ).map((r) => r.conversationId);
      for (const id of conversationIds) socket.join(`conv:${id}`);

      // First connection → tell everyone who shares a conversation.
      if (!wasOnline) {
        await this.broadcastPresence(userId, true, null);
      }
      socket.emit('presence:self', { userId, online: true });

      // Offline → online: stamp delivery receipts for every conversation.
      for (const conversationId of conversationIds) {
        await messages.markDelivered(userId, conversationId);
        this.deps.fanout.toConversation(conversationId, 'message:delivered', {
          conversationId,
          userId,
        });
        const typing = presence.typingIn(conversationId);
        if (typing.length) socket.emit('typing:snapshot', { conversationId, userIds: typing });
      }

      // ── typing indicators ─────────────────────────────────────────
      socket.on('typing:start', async (payload: { conversationId?: string }) => {
        const conversationId = payload?.conversationId;
        if (!conversationId || !await conversations.memberOf(conversationId, userId)) return;
        presence.setTyping(conversationId, userId);
        socket.to(`conv:${conversationId}`).emit('typing', {
          conversationId,
          userId,
          displayName,
          typing: true,
        });
      });

      socket.on('typing:stop', async (payload: { conversationId?: string }) => {
        const conversationId = payload?.conversationId;
        if (!conversationId) return;
        presence.clearTyping(conversationId, userId);
        socket.to(`conv:${conversationId}`).emit('typing', {
          conversationId,
          userId,
          displayName,
          typing: false,
        });
      });

      // ── read receipts over the socket (REST covered by /read too) ──
      socket.on('conversation:read', async (payload: { conversationId?: string; upToSeq?: number }) => {
        const conversationId = payload?.conversationId;
        if (!conversationId || !await conversations.memberOf(conversationId, userId)) return;
        const result = await messages.markRead(userId, conversationId, payload.upToSeq);
        this.deps.fanout.toConversation(conversationId, 'message:read', {
          conversationId,
          userId,
          lastReadSeq: result.lastReadSeq,
          messageId: result.messageId,
        });
      });

      // ── durable send over the socket, with ack for the UI ─────────
      socket.on(
        'message:send',
        async (
          payload: { conversationId?: string; body?: string; clientId?: string; replyToId?: string | null },
          ack?: (res: unknown) => void,
        ) => {
          try {
            const conversationId = payload?.conversationId;
            if (!conversationId) throw new Error('conversationId required');
            const { message, duplicate } = await messages.send(userId, conversationId, {
              clientId: payload.clientId ?? `${socket.id}-${Date.now()}`,
              body: payload.body ?? '',
              type: 'text',
              replyToId: payload.replyToId ?? null,
            });
            if (!duplicate) {
              this.deps.fanout.toConversation(conversationId, 'message:new', message);
              this.deps.fanout.toUsers(await conversations.memberIds(conversationId), 'conversation:touch', {
                conversationId,
                lastMessageAt: message.createdAt,
                preview: message.body.slice(0, 120),
                senderName: message.sender.displayName,
                seq: message.seq,
                senderId: message.sender.id,
              });
            }
            ack?.({ ok: true, message, duplicate });
          } catch (err) {
            ack?.({ ok: false, error: err instanceof Error ? err.message : 'send failed' });
          }
        },
      );

      socket.on('heartbeat', () => presence.heartbeat(socket.id));

      socket.on('disconnect', async (reason) => {
        const result = presence.disconnect(socket.id);
        log.debug('socket.disconnected', { reason });
        if (result && !result.online) {
          presence.clearTypingEverywhere?.(userId);
          this.broadcastPresence(userId, false, new Date().toISOString());
          // propagate typing=stop so UI doesn't show ghosts
          for (const conversationId of conversationIds) {
            presence.clearTyping(conversationId, userId);
          }
        }
      });
    });

    this.sweepTimer = setInterval(() => presence.sweep(), 30_000);
    this.sweepTimer.unref?.();
    rootLogger.info('socket.gateway_attached');
  }

  private async broadcastPresence(
    userId: string,
    online: boolean,
    lastSeenAt: string | null,
  ): Promise<void> {
    const io = this.io;
    if (!io) return;

    // Everyone who shares at least one conversation with this user.
    const mine = await this.deps.db.conversationMember.findMany({
      where: { userId },
      select: { conversationId: true },
    });
    const shared = await this.deps.db.conversationMember.findMany({
      where: {
        conversationId: { in: mine.map((m) => m.conversationId) },
        userId: { not: userId },
      },
      select: { userId: true },
      distinct: ['userId'],
    });

    const payload = { userId, online, lastSeenAt };
    for (const row of shared) io.to(`user:${row.userId}`).emit('presence:update', payload);
  }

  detach(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
    this.io?.close();
    this.io = null;
  }
}
