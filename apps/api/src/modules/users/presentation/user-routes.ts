import { Router } from 'express';
import type { UserService } from '../application/user-service.ts';
import { asyncHandler, requireAuth, type AuthedRequest } from '../../../shared/presentation/http.ts';
import type { TokenPort } from '../../../shared/application/ports.ts';

export function createUserRouter(deps: { users: UserService; tokens: TokenPort }): Router {
  const router = Router();
  const auth = requireAuth(deps.tokens);

  router.get('/me', auth, async (req: AuthedRequest, res, next) => {
    try {
      res.json({ user: await deps.users.me(req.userId!) });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/me', auth, async (req: AuthedRequest, res, next) => {
    try {
      res.json({ user: await deps.users.updateProfile(req.userId!, req.body) });
    } catch (err) {
      next(err);
    }
  });

  router.get('/search', auth, async (req: AuthedRequest, res, next) => {
    try {
      const q = String(req.query.q ?? '');
      res.json({ users: await deps.users.search(req.userId!, q) });
    } catch (err) {
      next(err);
    }
  });

  router.get('/suggestions', auth, async (req: AuthedRequest, res, next) => {
    try {
      res.json({ users: await deps.users.suggestions(req.userId!) });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', auth, async (req: AuthedRequest, res, next) => {
    try {
      res.json({ user: await deps.users.get(req.params.id!) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/presence', auth, async (req: AuthedRequest, res, next) => {
    try {
      const ids = Array.isArray(req.body?.userIds) ? (req.body.userIds as string[]) : [];
      res.json({ presence: await deps.users.presenceOf(ids.slice(0, 200)) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
