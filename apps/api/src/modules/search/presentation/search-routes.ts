import { Router } from 'express';
import type { SearchService } from '../application/search-service.ts';
import type { TokenPort } from '../../../shared/application/ports.ts';
import { requireAuth, type AuthedRequest } from '../../../shared/presentation/http.ts';

export function createSearchRouter(deps: { search: SearchService; tokens: TokenPort }): Router {
  const router = Router();
  const auth = requireAuth(deps.tokens);

  router.get('/', auth, async (req: AuthedRequest, res, next) => {
    try {
      const q = String(req.query.q ?? '');
      const conversationId = req.query.conversationId ? String(req.query.conversationId) : undefined;
      res.json({ results: await deps.search.search(req.userId!, q, { conversationId }) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
