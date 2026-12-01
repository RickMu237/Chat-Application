/**
 * Central configuration. Reads environment once and validates eagerly so the
 * process fails fast on misconfiguration (blueprint §12 — security).
 */
import crypto from 'node:crypto';
import path from 'node:path';

const env = process.env;
const isProd = env.NODE_ENV === 'production';

function requiredInProd(name: string, fallback: string): string {
  const value = env[name];
  if (value && value.length >= 16) return value;
  if (isProd) {
    throw new Error(
      `${name} must be set to a strong value (>=16 chars) in production. ` +
        `Generate one with: node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`,
    );
  }
  return fallback;
}

export const config = {
  env: env.NODE_ENV ?? 'development',
  isProd,
  port: Number(env.PORT ?? 3000),
  dataDir: path.resolve(env.DATA_DIR ?? './data'),
  uploadDir: path.resolve(env.DATA_DIR ?? './data', 'uploads'),

  // PostgreSQL (local instance or Supabase). Required — see .env.example.
  databaseUrl: env.DATABASE_URL ?? '',

  // Supabase platform services. Each degrades gracefully when unset.
  supabase: {
    url: env.SUPABASE_URL ?? '',
    anonKey: env.SUPABASE_ANON_KEY ?? '',
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY ?? '',
    storageBucket: env.SUPABASE_STORAGE_BUCKET ?? 'chat-attachments',
    // On by default when Supabase is configured; set SUPABASE_REALTIME=false
    // to keep realtime local-only while still using Supabase Storage/Auth.
    realtimeEnabled: (env.SUPABASE_REALTIME ?? 'true') !== 'false',
  },

  // Redis is optional; the cache port falls back to in-process LRU.
  redisUrl: env.REDIS_URL ?? '',

  jwt: {
    secret: requiredInProd('JWT_SECRET', crypto.randomBytes(32).toString('base64url')),
    accessTtl: env.ACCESS_TOKEN_TTL ?? '15m',
    refreshDays: Number(env.REFRESH_TOKEN_DAYS ?? 30),
    persistSessions: env.DEV_PERSIST_SESSIONS !== 'false',
  },

  cors: {
    origins: (env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  },

  limits: {
    messageBodyMax: 4000,
    // Configurable via MAX_UPLOAD_MB (default 15 MB).
    attachmentMaxBytes:
      (Number(process.env.MAX_UPLOAD_MB) || 15) * 1024 * 1024,
    groupNameMax: 80,
    displayNameMax: 60,
  },

  ai: {
    baseUrl: (env.AI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/$/, ''),
    apiKey: env.AI_API_KEY ?? '',
    model: env.AI_MODEL ?? 'gpt-4o-mini',
    // auto = use remote provider when a key exists, heuristics otherwise
    provider: (env.AI_PROVIDER ?? 'auto') as 'auto' | 'heuristic' | 'openai',
  },

  mail: {
    smtpUrl: env.SMTP_URL ?? '',
    from: env.SMTP_FROM ?? 'Chat Platform <no-reply@chat.local>',
  },

  vector: {
    // Embedding model used for pgvector semantic search.
    enabled: env.EMBEDDINGS_ENABLED !== 'false',
    model: env.EMBEDDINGS_MODEL ?? 'text-embedding-3-small',
    dims: Number(env.EMBEDDINGS_DIMS ?? 1536),
  },

  cache: {
    // Default TTLs (seconds) for the derived views that are worth caching.
    conversationListTtl: Number(env.CACHE_CONVERSATION_TTL ?? 20),
    userProfileTtl: Number(env.CACHE_PROFILE_TTL ?? 120),
  },
} as const;

export type AppConfig = typeof config;
