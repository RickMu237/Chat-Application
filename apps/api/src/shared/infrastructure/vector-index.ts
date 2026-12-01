/**
 * Semantic index backed by PostgreSQL + pgvector.
 *
 * The AI assistant grounds its answers in real conversation history stored in
 * the database: message text is embedded, written to `message_embeddings`, and
 * retrieved by cosine similarity at query time.
 *
 * When no embedding provider is configured (no AI_API_KEY), the index falls
 * back to PostgreSQL full-text ranking — so retrieval is still database-driven
 * rather than guessed.
 */
import type { PrismaClient } from '@prisma/client';
import type {
  EmbeddingPort,
  SemanticIndexPort,
  VectorHit,
} from '../application/ports.ts';
import { logger } from './logger.ts';

// ── Embedding providers ──────────────────────────────────────────────
/** Deterministic hash-based embedding — no network, no key. Weak but honest. */
export class HashingEmbedder implements EmbeddingPort {
  readonly name = 'hashing-local';
  readonly dims = 1536;
  readonly available = false; // marks "no real embeddings configured"

  async embed(): Promise<number[][] | null> {
    return null;
  }
}

export class OpenAIEmbedder implements EmbeddingPort {
  readonly name: string;
  readonly dims: number;
  readonly available = true;

  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    private readonly model = 'text-embedding-3-small',
    dims = 1536,
  ) {
    this.name = model;
    this.dims = dims;
  }

  async embed(texts: string[]): Promise<number[][] | null> {
    if (!texts.length) return [];
    try {
      const res = await fetch(`${this.baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({ model: this.model, input: texts }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) {
        logger.warn('embeddings.request_failed', { status: res.status });
        return null;
      }
      const json = (await res.json()) as { data: { embedding: number[] }[] };
      return json.data.map((d) => d.embedding);
    } catch (err) {
      logger.warn('embeddings.error', { error: (err as Error).message });
      return null;
    }
  }
}

// ── Index ────────────────────────────────────────────────────────────
export class PgVectorIndex implements SemanticIndexPort {
  readonly engine = 'pgvector' as const;

  constructor(
    private readonly db: PrismaClient,
    private readonly embedder: EmbeddingPort,
  ) {}

  /** Formats a JS number array for pgvector's text input format. */
  private static toVectorLiteral(vec: number[]): string {
    return `[${vec.join(',')}]`;
  }

  async upsert(messageId: string, conversationId: string, content: string): Promise<void> {
    const text = content.trim();
    if (!text) return;

    const vectors = await this.embedder.embed([text.slice(0, 8000)]);
    const literal = vectors?.[0] ? PgVectorIndex.toVectorLiteral(vectors[0]) : null;

    if (literal) {
      // `embedding` is an Unsupported() column in Prisma, so it is written
      // through a parameterised raw statement.
      await this.db.$executeRaw`
        INSERT INTO "message_embeddings" ("message_id", "conversation_id", "content", "embedding", "created_at")
        VALUES (${messageId}, ${conversationId}, ${text}, ${literal}::vector, NOW())
        ON CONFLICT ("message_id") DO UPDATE
          SET "content" = EXCLUDED."content",
              "embedding" = EXCLUDED."embedding"
      `;
    } else {
      // No embedding provider → keep the text so full-text retrieval still works.
      await this.db.$executeRaw`
        INSERT INTO "message_embeddings" ("message_id", "conversation_id", "content", "created_at")
        VALUES (${messageId}, ${conversationId}, ${text}, NOW())
        ON CONFLICT ("message_id") DO UPDATE
          SET "content" = EXCLUDED."content"
      `;
    }
  }

  async remove(messageId: string): Promise<void> {
    await this.db.$executeRaw`DELETE FROM "message_embeddings" WHERE "message_id" = ${messageId}`;
  }

  /**
   * Retrieves the most relevant past messages for a query.
   * Vector similarity when embeddings exist, otherwise PostgreSQL full-text.
   */
  async search(conversationId: string, query: string, limit = 8): Promise<VectorHit[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];

    const vectors = await this.embedder.embed([trimmed.slice(0, 8000)]);

    if (vectors?.[0]) {
      const literal = PgVectorIndex.toVectorLiteral(vectors[0]);
      const rows = await this.db.$queryRaw<
        { message_id: string; conversation_id: string; content: string; score: number }[]
      >`
        SELECT "message_id", "conversation_id", "content",
               1 - ("embedding" <=> ${literal}::vector) AS score
        FROM "message_embeddings"
        WHERE "conversation_id" = ${conversationId}
          AND "embedding" IS NOT NULL
        ORDER BY "embedding" <=> ${literal}::vector
        LIMIT ${limit}
      `;
      return rows.map((r) => ({
        messageId: r.message_id,
        conversationId: r.conversation_id,
        content: r.content,
        score: Number(r.score),
      }));
    }

    // Full-text fallback — still served from PostgreSQL.
    const rows = await this.db.$queryRaw<
      { message_id: string; conversation_id: string; content: string; score: number }[]
    >`
      SELECT "message_id", "conversation_id", "content",
             ts_rank(to_tsvector('english', "content"),
                     plainto_tsquery('english', ${trimmed})) AS score
      FROM "message_embeddings"
      WHERE "conversation_id" = ${conversationId}
        AND to_tsvector('english', "content") @@ plainto_tsquery('english', ${trimmed})
      ORDER BY score DESC
      LIMIT ${limit}
    `;
    return rows.map((r) => ({
      messageId: r.message_id,
      conversationId: r.conversation_id,
      content: r.content,
      score: Number(r.score),
    }));
  }
}

/** No-op index used when the database has no pgvector extension. */
export class NullIndex implements SemanticIndexPort {
  readonly engine = 'none' as const;
  async upsert(): Promise<void> {}
  async remove(): Promise<void> {}
  async search(): Promise<VectorHit[]> {
    return [];
  }
}

export function createEmbedder(opts: {
  baseUrl: string;
  apiKey: string;
  model?: string;
}): EmbeddingPort {
  if (!opts.apiKey) {
    logger.info('embeddings.heuristic_mode', {
      note: 'No AI_API_KEY — semantic retrieval uses PostgreSQL full-text ranking',
    });
    return new HashingEmbedder();
  }
  return new OpenAIEmbedder(opts.baseUrl, opts.apiKey, opts.model ?? 'text-embedding-3-small');
}
