/**
 * Application ports — the interfaces the application layer depends on.
 * Infrastructure provides adapters; the composition root wires them.
 * (Dependency inversion — blueprint §3.)
 */

// ── Domain event publishing (outbox-backed) ──────────────────────────
import type { DomainEventName, DomainEventMap } from '../domain/events.ts';

export interface EventBusPort {
  publish<K extends DomainEventName>(
    name: K,
    payload: DomainEventMap[K],
    opts?: { correlationId?: string },
  ): void;
}

// ── Presence / ephemeral state (Redis in production) ─────────────────
export interface PresencePort {
  connect(userId: string, socketId: string, ttlMs?: number): void;
  heartbeat(socketId: string, ttlMs?: number): void;
  disconnect(socketId: string): { userId: string; online: boolean } | null;
  isOnline(userId: string): boolean;
  lastSeenAt(userId: string): string | null;
  onlineUserIds(): string[];
  setTyping(conversationId: string, userId: string, ttlMs?: number): void;
  clearTyping(conversationId: string, userId: string): void;
  typingIn(conversationId: string): string[];
  clearTypingEverywhere?(userId: string): void;
  sweep(): void;
}

// ── Real-time fan-out to connected clients (Socket.IO adapter) ───────
export interface RealtimePort {
  toUsers(userIds: string[], event: string, payload: unknown): void;
  toConversation(conversationId: string, event: string, payload: unknown): void;
  isUserConnected(userId: string): boolean;
}

// ── Password hashing (Argon2id) ──────────────────────────────────────
export interface PasswordHasherPort {
  hash(plain: string): Promise<string>;
  verify(hash: string, plain: string): Promise<boolean>;
}

// ── Token signing ────────────────────────────────────────────────────
export interface TokenPort {
  signAccessToken(payload: { sub: string; email: string; name: string }): string;
  verifyAccessToken(token: string): { sub: string; email: string; name: string };
  accessTtlSeconds(): number;
}

// ── Clock (testable) ─────────────────────────────────────────────────
export interface ClockPort {
  now(): Date;
  nowIso(): string;
}

// ── AI providers (provider-independent, blueprint §11) ───────────────
export interface AICompletionRequest {
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
}
export interface AICompletionResult {
  text: string;
  provider: string;
  model: string;
  tokensUsed?: number;
}
export interface LLMProvider {
  readonly name: string;
  readonly available: boolean;
  complete(req: AICompletionRequest): Promise<AICompletionResult>;
}

// ── Attachment storage (S3-compatible in production) ─────────────────
export interface ObjectStoragePort {
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
  exists(key: string): boolean;
  signedUrl(key: string, ttlSeconds: number): string;
}

// ── Mail (SMTP when configured; logged otherwise) ────────────────────
export interface MailerPort {
  send(to: string, subject: string, text: string): Promise<void>;
}

// ── Cache (Redis when configured; in-process LRU otherwise) ──────────
export interface CachePort {
  /** Returns undefined on miss. Values are JSON-serialised internally. */
  get<T = unknown>(key: string): Promise<T | undefined>;
  set<T = unknown>(key: string, value: T, ttlSeconds?: number): Promise<void>;
  del(key: string): Promise<void>;
  /** `del` for every key sharing a prefix — used to bust derived views. */
  delByPrefix(prefix: string): Promise<void>;
  readonly backend: 'redis' | 'memory';
  healthy(): Promise<boolean>;
}

// ── Semantic / full-text retrieval for the AI assistant ──────────────
export interface EmbeddingPort {
  readonly name: string;
  readonly dims: number;
  readonly available: boolean;
  /** Returns null when the provider is unavailable (heuristic mode). */
  embed(texts: string[]): Promise<number[][] | null>;
}

export interface VectorHit {
  messageId: string;
  conversationId: string;
  content: string;
  score: number;
}

export interface SemanticIndexPort {
  upsert(messageId: string, conversationId: string, content: string): Promise<void>;
  remove(messageId: string): Promise<void>;
  search(conversationId: string, query: string, limit?: number): Promise<VectorHit[]>;
  readonly engine: 'pgvector' | 'none';
}

// ── Identity verification (Supabase Auth JWT, optional) ──────────────
export interface IdentityVerifierPort {
  readonly enabled: boolean;
  /** Verifies a Supabase-issued access token; returns the identity or null. */
  verify(token: string): Promise<{ externalId: string; email?: string } | null>;
}
