import { Router } from 'express';
import type { ConversationService } from '../application/conversation-service.ts';
import type { MessageService } from '../../messages/application/message-service.ts';
import type { RealtimePort, TokenPort } from '../../../shared/application/ports.ts';
import { requireAuth, type AuthedRequest } from '../../../shared/presentation/http.ts';

/**
 * REST surface for conversations. Realtime broadcasts are emitted here after
 * successful state changes (presentation owns transport concerns).
 */
export function createConversationRouter(deps: {
  conversations: ConversationService;
  messages: MessageService;
  tokens: TokenPort;
  realtime: RealtimePort;
}): Router {
  const { conversations, messages, realtime } = deps;
  const router = Router();
  const auth = requireAuth(deps.tokens);

  const broadcast = (conversationId: string, type: string, data: unknown) => {
    realtime.toConversation(conversationId, 'conversation:changed', { conversationId, type, data });
  };

  router.get('/', auth, async (req: AuthedRequest, res, next) => {
    try {
      res.json({ conversations: await conversations.listForUser(req.userId!) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/direct', auth, async (req: AuthedRequest, res, next) => {
    try {
      const summary = await conversations.createDirect(req.userId!, req.body);
      const memberIds = await conversations.memberIds(summary.id);
      realtime.toUsers(memberIds, 'conversation:upsert', summary);
      res.status(201).json({ conversation: summary });
    } catch (err) {
      next(err);
    }
  });

  router.post('/group', auth, async (req: AuthedRequest, res, next) => {
    try {
      const summary = await conversations.createGroup(req.userId!, req.body);
      realtime.toUsers(await conversations.memberIds(summary.id), 'conversation:upsert', summary);
      res.status(201).json({ conversation: summary });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', auth, async (req: AuthedRequest, res, next) => {
    try {
      res.json({ conversation: await conversations.getSummary(req.params.id!, req.userId!) });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:id', auth, async (req: AuthedRequest, res, next) => {
    try {
      const summary = await conversations.updateGroup(req.userId!, req.params.id!, req.body);
      broadcast(summary.id, 'group_updated', summary);
      realtime.toUsers(await conversations.memberIds(summary.id), 'conversation:upsert', summary);
      res.json({ conversation: summary });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/messages', auth, async (req: AuthedRequest, res, next) => {
    try {
      const before = req.query.before ? Number(req.query.before) : undefined;
      const page = await messages.history(req.userId!, req.params.id!, before, Number(req.query.limit ?? 40));
      res.json(page);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/messages', auth, async (req: AuthedRequest, res, next) => {
    try {
      const conversationId = req.params.id!;
      const { message, duplicate } = await messages.send(req.userId!, conversationId, req.body);
      if (!duplicate) {
        realtime.toConversation(conversationId, 'message:new', message);
        const memberIds = await conversations.memberIds(conversationId);
        realtime.toUsers(memberIds, 'conversation:touch', {
          conversationId,
          lastMessageAt: message.createdAt,
          preview: message.type === 'attachment' ? '📎 Attachment' : message.body.slice(0, 120),
          senderName: message.sender.displayName,
          seq: message.seq,
          senderId: message.sender.id,
        });
      }
      res.status(duplicate ? 200 : 201).json({ message, duplicate });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/messages/since', auth, async (req: AuthedRequest, res, next) => {
    try {
      const after = Number(req.query.after ?? 0);
      res.json({ messages: await messages.since(req.userId!, req.params.id!, after) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/read', auth, async (req: AuthedRequest, res, next) => {
    try {
      const conversationId = req.params.id!;
      const result = await messages.markRead(req.userId!, conversationId, req.body?.upToSeq);
      realtime.toConversation(conversationId, 'message:read', {
        conversationId,
        userId: req.userId,
        lastReadSeq: result.lastReadSeq,
        messageId: result.messageId,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/members', auth, async (req: AuthedRequest, res, next) => {
    try {
      const { added, summary } = await conversations.addMembers(req.userId!, req.params.id!, req.body);
      realtime.toUsers(await conversations.memberIds(summary.id), 'conversation:upsert', summary);
      broadcast(summary.id, 'members_added', { added });
      res.json({ added, conversation: summary });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id/members/:userId', auth, async (req: AuthedRequest, res, next) => {
    try {
      const conversationId = req.params.id!;
      const removedId = req.params.userId!;
      const remaining = (await conversations.memberIds(conversationId)).filter((id) => id !== removedId);
      await conversations.removeMember(req.userId!, conversationId, removedId);
      realtime.toUsers([...remaining, removedId], 'conversation:removed', {
        conversationId,
        userId: removedId,
        reason: removedId === req.userId ? 'left' : 'removed',
      });
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/members/:userId/role', auth, async (req: AuthedRequest, res, next) => {
    try {
      const role = req.body?.role === 'admin' ? 'admin' : 'member';
      await conversations.setRole(req.userId!, req.params.id!, req.params.userId!, role);
      broadcast(req.params.id!, 'role_changed', { userId: req.params.userId, role });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/mute', auth, async (req: AuthedRequest, res, next) => {
    try {
      res.json(await conversations.toggleMute(req.userId!, req.params.id!));
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/leave', auth, async (req: AuthedRequest, res, next) => {
    try {
      const conversationId = req.params.id!;
      const memberIds = await conversations.memberIds(conversationId);
      await conversations.leave(req.userId!, conversationId);
      realtime.toUsers(memberIds, 'conversation:removed', {
        conversationId,
        userId: req.userId,
        reason: 'left',
      });
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  return router;
}
