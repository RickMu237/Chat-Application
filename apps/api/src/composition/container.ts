/**
 * Composition root — the only place concrete adapters are wired to
 * application ports (blueprint §3).
 *
 * Data:        Prisma + PostgreSQL (local instance or Supabase)
 * Storage:     Supabase Storage when configured, local disk otherwise
 * Cache:       Redis when REDIS_URL is set, in-process LRU otherwise
 * Retrieval:   pgvector semantic index, full-text fallback
 * Identity:    Supabase Auth tokens accepted alongside native JWTs
 * AI:          OpenAI-compatible provider, heuristic fallback
 *
 * Swapping any of these happens here and nowhere else.
 */
import { config } from '../config/config.ts';
import { getDb, type PrismaClient } from '../shared/infrastructure/db.ts';
import { createLogger, type Logger } from '../shared/infrastructure/logger.ts';
import { OutboxEventBus, OutboxRelay } from '../shared/infrastructure/outbox.ts';
import { InMemoryPresenceStore } from '../shared/infrastructure/presence-store.ts';
import { JobQueue } from '../shared/infrastructure/job-queue.ts';
import { createCache } from '../shared/infrastructure/cache.ts';
import {
  createStorage,
  type StorageAdapter,
} from '../shared/infrastructure/storage.ts';
import { PgVectorIndex, createEmbedder } from '../shared/infrastructure/vector-index.ts';
import { createIdentityVerifier } from '../shared/infrastructure/supabase-auth.ts';

import { Argon2PasswordHasher } from '../modules/auth/infrastructure/password-hasher.ts';
import { JwtTokenService } from '../modules/auth/infrastructure/tokens.ts';
import { AuthService } from '../modules/auth/application/auth-service.ts';
import { UserService } from '../modules/users/application/user-service.ts';
import { ConversationService } from '../modules/conversations/application/conversation-service.ts';
import { MessageService } from '../modules/messages/application/message-service.ts';
import { AttachmentService } from '../modules/attachments/application/attachment-service.ts';
import { NotificationService } from '../modules/notifications/application/notification-service.ts';
import { SearchService } from '../modules/search/application/search-service.ts';
import { AIService } from '../modules/ai-assistant/application/ai-service.ts';
import { OpenAICompatibleProvider } from '../modules/ai-assistant/infrastructure/openai-provider.ts';
import { HeuristicProvider } from '../modules/ai-assistant/infrastructure/heuristic-provider.ts';
import { RealtimeFanout, SocketGateway } from '../realtime/socket-gateway.ts';
import { createRealtime } from '../shared/infrastructure/supabase-realtime.ts';
import type {
  CachePort,
  IdentityVerifierPort,
  LLMProvider,
  SemanticIndexPort,
} from '../shared/application/ports.ts';

export interface Container {
  db: PrismaClient;
  log: Logger;
  tokens: JwtTokenService;
  presence: InMemoryPresenceStore;
  fanout: RealtimeFanout;
  gateway: SocketGateway;
  outbox: OutboxEventBus;
  relay: OutboxRelay;
  queue: JobQueue;
  auth: AuthService;
  users: UserService;
  conversations: ConversationService;
  messages: MessageService;
  attachments: AttachmentService;
  notifications: NotificationService;
  search: SearchService;
  ai: AIService;
  llm: LLMProvider;
  storage: StorageAdapter;
  cache: CachePort;
  index: SemanticIndexPort;
  identity: IdentityVerifierPort;
}

let container: Container | null = null;

function chooseLLM(log: Logger): LLMProvider {
  const heuristic = new HeuristicProvider();
  const remote = new OpenAICompatibleProvider(config.ai.baseUrl, config.ai.apiKey, config.ai.model);
  if (config.ai.provider === 'heuristic') {
    log.info('ai.provider_selected', { provider: 'heuristic (forced)' });
    return heuristic;
  }
  if (remote.available) {
    log.info('ai.provider_selected', { provider: 'openai-compatible', model: config.ai.model });
    return remote;
  }
  log.info('ai.provider_selected', { provider: 'heuristic (no AI_API_KEY configured)' });
  return heuristic;
}

export async function buildContainer(
  overrides: { db?: PrismaClient; log?: Logger } = {},
): Promise<Container> {
  if (container && !overrides.db) return container;

  const log = (overrides.log ?? createLogger({ service: 'chat-api' })) as Logger;
  const db = overrides.db ?? getDb();

  const tokens = new JwtTokenService();
  const presence = new InMemoryPresenceStore();
  let sioref: import('socket.io').Server | null = null;
  // Realtime: Socket.IO in-process, mirrored to Supabase Realtime when
  // SUPABASE_URL + service-role key are configured.
  const fanout = createRealtime(
    new RealtimeFanout(() => sioref),
    {
      url: config.supabase.url,
      serviceRoleKey: config.supabase.serviceRoleKey,
      enabled: config.supabase.realtimeEnabled,
    },
    log.child({ module: 'realtime' }),
  ) as RealtimeFanout;

  const outbox = new OutboxEventBus(db);
  const relay = new OutboxRelay(db);
  const queue = new JobQueue(db);

  // ── optional infrastructure (each degrades gracefully) ─────────────
  const cache = await createCache({ url: config.redisUrl });
  const storage = await createStorage({
    supabaseUrl: config.supabase.url,
    supabaseServiceKey: config.supabase.serviceRoleKey,
    supabaseBucket: config.supabase.storageBucket,
    localDir: config.uploadDir,
    publicBaseUrl: `http://localhost:${config.port}`,
  });
  const embedder = createEmbedder({
    baseUrl: config.ai.baseUrl,
    apiKey: config.ai.apiKey,
    model: config.vector.model,
  });
  const index = new PgVectorIndex(db, embedder);
  const identity = createIdentityVerifier({
    supabaseUrl: config.supabase.url,
    supabaseAnonKey: config.supabase.anonKey,
  });

  const hasher = new Argon2PasswordHasher();
  const users = new UserService(db, presence, cache);
  const conversations = new ConversationService(db, outbox, log.child({ module: 'conversations' }));
  const messages = new MessageService(db, conversations, outbox, log.child({ module: 'messages' }));
  const attachments = new AttachmentService(db, storage, log.child({ module: 'attachments' }));
  const notifications = new NotificationService(db);
  const search = new SearchService(db, cache);
  const llm = chooseLLM(log);

  const auth = new AuthService(db, hasher, tokens, outbox, log.child({ module: 'auth' }), identity);
  const ai = new AIService(
    db,
    llm,
    messages,
    conversations,
    users,
    fanout,
    log.child({ module: 'ai' }),
    index,
    cache,
  );

  const gateway = new SocketGateway({
    db, tokens, presence, conversations, messages, users, fanout,
    log: log.child({ module: 'realtime' }),
  });

  container = {
    db, log, tokens, presence, fanout, gateway, outbox, relay, queue,
    auth, users, conversations, messages, attachments, notifications, search, ai, llm,
    storage, cache, index, identity,
  };

  // Allow tests/integration to attach a later-created io.Server instance.
  (container as Container & { setIo?: (io: import('socket.io').Server) => void }).setIo = (io) => {
    sioref = io;
    gateway.attach(io);
  };

  return container;
}

export function resetContainer(): void {
  container = null;
}
