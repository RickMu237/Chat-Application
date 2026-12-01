/**
 * API entrypoint: HTTP + Socket.IO on one port (single deployable),
 * in-process outbox relay, graceful shutdown.
 */
import http from 'node:http';
import { Server } from 'socket.io';
import { createApp } from './app.ts';
import { buildContainer } from './composition/container.ts';
import { closeDb } from './shared/infrastructure/db.ts';
import { config } from './config/config.ts';
import { logger } from './shared/infrastructure/logger.ts';
import { bootstrapSystemUsers } from '../../../scripts/bootstrap.ts';

const container = await buildContainer();
const app = createApp(container);
const server = http.createServer(app);

const io = new Server(server, {
  path: '/socket.io',
  cors: { origin: config.cors.origins.length ? config.cors.origins : true, credentials: true },
  pingInterval: 25_000,
  pingTimeout: 20_000,
  maxHttpBufferSize: 1e6,
});

(container as unknown as { setIo: (io: Server) => void }).setIo(io);

await bootstrapSystemUsers(container);
container.relay.start();

server.listen(config.port, '0.0.0.0', () => {
  logger.info('api.listening', {
    port: config.port,
    env: config.env,
    db: config.databaseUrl.replace(/:[^:@]*@/, ':***@') || '(unset)',
    ai: container.llm.name,
  });
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('api.shutdown_started', { signal });

  container.relay.stop();
  await container.gateway.detach();
  io.close();
  server.close(async () => {
    await closeDb();
    logger.info('api.shutdown_complete');
    process.exit(0);
  });
  // Hard-stop if connections refuse to drain.
  setTimeout(() => process.exit(1), 8000).unref();
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (reason) => {
  logger.error('process.unhandled_rejection', { error: reason instanceof Error ? reason.message : String(reason) });
});
