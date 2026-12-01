/**
 * Auth presentation: HTTP routes + cookie/session plumbing.
 * Controllers stay thin — validation and rules live in AuthService.
 */
import { Router, type Request, type Response } from 'express';
import type { AuthService } from '../application/auth-service.ts';
import { UnauthorizedError } from '../../../shared/domain/errors.ts';
import { config } from '../../../config/config.ts';
import type { Logger } from '../../../shared/infrastructure/logger.ts';

export const REFRESH_COOKIE = 'chat_rt';

const refreshCookieOptions = (req: Request) => {
  // The preview environment terminates TLS at the proxy; mark cookies Secure
  // only when the browser actually speaks HTTPS to us.
  const secure = req.protocol === 'https' || (req.headers['x-forwarded-proto'] ?? '') === 'https';
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure,
    path: '/api/auth',
    maxAge: config.jwt.refreshDays * 86_400_000,
  };
};

const metaOf = (req: Request) => ({
  userAgent: req.header('user-agent') ?? '',
  ip: req.ip ?? '',
});

export function createAuthRouter(deps: { auth: AuthService; log: Logger }): Router {
  const { auth, log } = deps;
  const router = Router();

  router.post('/register', async (req, res, next) => {
    try {
      const session = await auth.register(req.body, metaOf(req));
      res.cookie(REFRESH_COOKIE, session.refreshToken, refreshCookieOptions(req));
      res.status(201).json({
        accessToken: session.accessToken,
        expiresIn: session.expiresInSeconds,
        user: session.user,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', async (req, res, next) => {
    try {
      const session = await auth.login(req.body, metaOf(req));
      res.cookie(REFRESH_COOKIE, session.refreshToken, refreshCookieOptions(req));
      res.json({
        accessToken: session.accessToken,
        expiresIn: session.expiresInSeconds,
        user: session.user,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/refresh', async (req, res, next) => {
    try {
      const token = req.cookies?.[REFRESH_COOKIE] as string | undefined;
      const session = await auth.refresh(token ?? '', metaOf(req));
      res.cookie(REFRESH_COOKIE, session.refreshToken, refreshCookieOptions(req));
      res.json({
        accessToken: session.accessToken,
        expiresIn: session.expiresInSeconds,
        user: session.user,
      });
    } catch (err) {
      res.clearCookie(REFRESH_COOKIE, { path: '/api/auth' });
      next(err);
    }
  });

  router.post('/logout', async (req, res, next) => {
    try {
      const token = req.cookies?.[REFRESH_COOKIE] as string | undefined;
      await auth.logout(token ?? '');
      res.clearCookie(REFRESH_COOKIE, { path: '/api/auth' });
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout-all', async (req: Request & { userId?: string }, res: Response, next) => {
    try {
      if (!req.userId) throw new UnauthorizedError();
      void await auth.logoutAll(req.userId);
      res.clearCookie(REFRESH_COOKIE, { path: '/api/auth' });
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', async (req: Request & { userId?: string }, res, next) => {
    try {
      if (!req.userId) throw new UnauthorizedError();
      res.json(await auth.sessionInfo(req.userId));
    } catch (err) {
      next(err);
    }
  });

  log.debug('auth.routes_mounted');
  return router;
}
