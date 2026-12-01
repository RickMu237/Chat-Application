import { Router } from 'express';
import type { AIService } from '../application/ai-service.ts';
import type { TokenPort } from '../../../shared/application/ports.ts';
import { asyncHandler, requireAuth, type AuthedRequest } from '../../../shared/presentation/http.ts';
import { RateLimiter } from '../../../shared/presentation/http.ts';
import { BadRequestError } from '../../../shared/domain/errors.ts';

export function createAIRouter(deps: { ai: AIService; tokens: TokenPort }): Router {
  const router = Router();
  const auth = requireAuth(deps.tokens);
  const limiter = new RateLimiter(20, 60_000); // AI calls are expensive → tighter limit

  router.use(auth, limiter.middleware((req) => `ai:${req.userId ?? req.ip}`));

  router.get('/status', async (_req, res) => {
    res.json(await deps.ai.status());
  });

  router.get('/thread', async (req: AuthedRequest, res, next) => {
    try {
      const conversationId = await deps.ai.ensureAssistantThread(req.userId!);
      res.json({ conversationId });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/chat',
    asyncHandler(async (req: AuthedRequest, res) => {
      const { conversationId, message, contextConversationId } = req.body ?? {};
      if (!conversationId || !message) throw new BadRequestError('conversationId and message are required');
      const reply = await await deps.ai.chat(
        req.userId!,
        String(conversationId),
        String(message).slice(0, 2000),
        contextConversationId ? String(contextConversationId) : undefined,
      );
      res.json({ message: reply });
    }),
  );

  router.post(
    '/summarize',
    asyncHandler(async (req: AuthedRequest, res) => {
      const { conversationId } = req.body ?? {};
      if (!conversationId) throw new BadRequestError('conversationId is required');
      res.json(await await deps.ai.summarize(req.userId!, String(conversationId)));
    }),
  );

  router.post(
    '/action-items',
    asyncHandler(async (req: AuthedRequest, res) => {
      const { conversationId } = req.body ?? {};
      if (!conversationId) throw new BadRequestError('conversationId is required');
      res.json(await await deps.ai.actionItems(req.userId!, String(conversationId)));
    }),
  );

  router.post(
    '/suggest-replies',
    asyncHandler(async (req: AuthedRequest, res) => {
      const { conversationId } = req.body ?? {};
      if (!conversationId) throw new BadRequestError('conversationId is required');
      res.json(await await deps.ai.suggestReplies(req.userId!, String(conversationId)));
    }),
  );

  router.post(
    '/translate',
    asyncHandler(async (req: AuthedRequest, res) => {
      const { conversationId, targetLanguage } = req.body ?? {};
      if (!conversationId || !targetLanguage) throw new BadRequestError('conversationId and targetLanguage are required');
      res.json(await await deps.ai.translate(req.userId!, String(conversationId), String(targetLanguage).slice(0, 40)));
    }),
  );

  return router;
}
