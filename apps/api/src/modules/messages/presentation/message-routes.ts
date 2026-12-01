import { Router } from 'express';
import type { MessageService } from '../application/message-service.ts';
import type { RealtimePort, TokenPort } from '../../../shared/application/ports.ts';
import type { ConversationService } from '../../conversations/application/conversation-service.ts';
import { requireAuth, type AuthedRequest } from '../../../shared/presentation/http.ts';

export function createMessageRouter(deps: {
  messages: MessageService;
  conversations: ConversationService;
  tokens: TokenPort;
  realtime: RealtimePort;
}): Router {
  const { messages, conversations, realtime } = deps;
  const router = Router();
  const auth = requireAuth(deps.tokens);

  router.patch('/:id', auth, async (req: AuthedRequest, res, next) => {
    try {
      const message = await messages.edit(req.userId!, req.params.id!, req.body);
      realtime.toConversation(message.conversationId, 'message:updated', message);
      res.json({ message });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', auth, async (req: AuthedRequest, res, next) => {
    try {
      const message = await messages.softDelete(req.userId!, req.params.id!);
      realtime.toConversation(message.conversationId, 'message:updated', message);
      res.json({ message });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/reactions', auth, async (req: AuthedRequest, res, next) => {
    try {
      const message = await messages.getOne(req.userId!, req.params.id!);
      const emoji = String(req.body?.emoji ?? '');
      const reactions = await messages.toggleReaction(req.userId!, req.params.id!, emoji);
      realtime.toConversation(message.conversationId, 'message:reactions', {
        messageId: message.id,
        conversationId: message.conversationId,
        reactions,
      });
      res.json({ reactions });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/receipts', auth, async (req: AuthedRequest, res, next) => {
    try {
      res.json(await messages.receiptDetail(req.userId!, req.params.id!));
    } catch (err) {
      next(err);
    }
  });

  // Convenience: send by conversation id in the path (same rules as REST above).
  router.post('/in/:conversationId', auth, async (req: AuthedRequest, res, next) => {
    try {
      const conversationId = req.params.conversationId!;
      await conversations.requireMember(conversationId, req.userId!);
      const { message, duplicate } = await messages.send(req.userId!, conversationId, req.body);
      if (!duplicate) realtime.toConversation(conversationId, 'message:new', message);
      res.status(duplicate ? 200 : 201).json({ message, duplicate });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
