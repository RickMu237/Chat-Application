import { Router } from 'express';
import type { NotificationService } from '../application/notification-service.ts';
import type { TokenPort } from '../../../shared/application/ports.ts';
import { requireAuth, type AuthedRequest } from '../../../shared/presentation/http.ts';

export function createNotificationRouter(deps: { notifications: NotificationService; tokens: TokenPort }): Router {
  const router = Router();
  const auth = requireAuth(deps.tokens);

  router.get('/', auth, async (req: AuthedRequest, res, next) => {
    try {
      res.json(await deps.notifications.list(req.userId!));
    } catch (err) {
      next(err);
    }
  });

  router.post('/read', auth, async (req: AuthedRequest, res, next) => {
    try {
      await deps.notifications.markRead(req.userId!, req.body?.id);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
