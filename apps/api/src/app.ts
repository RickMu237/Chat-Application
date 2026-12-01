/**
 * Express application factory — routes, middleware, error mapping.
 * (The socket server is attached in server.ts around this app.)
 */
import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import type { Container } from './composition/container.ts';
import { config } from './config/config.ts';
import { RateLimiter, errorHandler, notFound, requestContext } from './shared/presentation/http.ts';
import { createAuthRouter } from './modules/auth/presentation/auth-routes.ts';
import { createUserRouter } from './modules/users/presentation/user-routes.ts';
import { createConversationRouter } from './modules/conversations/presentation/conversation-routes.ts';
import { createMessageRouter } from './modules/messages/presentation/message-routes.ts';
import { createAttachmentRouter } from './modules/attachments/presentation/attachment-routes.ts';
import { createNotificationRouter } from './modules/notifications/presentation/notification-routes.ts';
import { createSearchRouter } from './modules/search/presentation/search-routes.ts';
import { createAIRouter } from './modules/ai-assistant/presentation/ai-routes.ts';

export function createApp(c: Container) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  const authLimiter = new RateLimiter(20, 60_000); // login/register per IP
  const messageLimiter = new RateLimiter(120, 60_000); // per user
  setInterval(() => authLimiter.sweep(), 60_000).unref?.();

  app.use(
    cors({
      origin: config.cors.origins.length > 0 ? config.cors.origins : true,
      credentials: true,
    }),
  );
  app.use(requestContext(c.log));
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  // ── health & readiness (blueprint §14) ───────────────────────────
  app.get('/api/health', async (_req, res) => {
    let dbOk = false;
    try {
      await c.db.$queryRaw`SELECT 1`;
      dbOk = true;
    } catch {
      dbOk = false;
    }
    const [outbox, queue] = await Promise.all([c.relay.stats(), c.queue.stats()]);
    const healthy = dbOk && (outbox.oldestPendingMs ?? 0) < 60_000;
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'degraded',
      uptimeSeconds: Math.round(process.uptime()),
      checks: {
        database: dbOk ? 'ok' : 'down',
        outboxPending: outbox.pending,
        outboxOldestMs: outbox.oldestPendingMs,
        queuePending: queue.pending,
        queueDeadLetters: queue.failedLastHour,
        ai: c.llm.available ? 'available' : 'degraded',
        cache: c.cache.backend,
        vector: c.index.engine,
        storage: (c.storage as { kind?: string }).kind ?? 'local',
        supabaseAuth: c.identity.enabled ? 'on' : 'off',
      },
      version: '1.0.0',
    });
  });

  app.get('/api/ready', async (_req, res) => {
    try {
      await c.db.$queryRaw`SELECT 1`;
      res.json({ ready: true });
    } catch {
      res.status(503).json({ ready: false });
    }
  });

  // ── REST modules ──────────────────────────────────────────────────
  app.use('/api/auth', authLimiter.middleware((req) => `auth:${req.ip}`), createAuthRouter({
    auth: c.auth, log: c.log.child({ module: 'auth' }),
  }));
  app.use('/api/users', createUserRouter({ users: c.users, tokens: c.tokens }));
  app.use(
    '/api/conversations',
    messageLimiter.middleware((req) => `msg:${(req as { userId?: string }).userId ?? req.ip}`),
    createConversationRouter({ conversations: c.conversations, messages: c.messages, tokens: c.tokens, realtime: c.fanout }),
  );
  app.use('/api/messages', createMessageRouter({
    messages: c.messages, conversations: c.conversations, tokens: c.tokens, realtime: c.fanout,
  }));
  app.use('/api/attachments', createAttachmentRouter({ attachments: c.attachments, tokens: c.tokens }));
  app.use('/api/notifications', createNotificationRouter({ notifications: c.notifications, tokens: c.tokens }));
  app.use('/api/search', createSearchRouter({ search: c.search, tokens: c.tokens }));
  app.use('/api/ai', createAIRouter({ ai: c.ai, tokens: c.tokens }));

  app.use('/api', notFound);

  // ── static web client (single deployable, blueprints §4 client/) ──
  const clientDir = path.resolve('client/dist');
  if (fs.existsSync(clientDir)) {
    app.use(express.static(clientDir, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/|socket\.io\/).*/, (_req, res) => {
      res.sendFile(path.resolve(clientDir, 'index.html'));
    });
  }

  app.use(errorHandler(c.log));
  return app;
}
