/**
 * Search module — permission-aware full-text search over message history.
 *
 * PostgreSQL replaces SQLite FTS5:
 *   • `messages.search_tsv` is a generated tsvector column (always in sync)
 *   • ranking uses ts_rank_cd (FTS5's bm25 equivalent)
 *   • snippets come from ts_headline
 *   • a trigram index backs substring matching for short queries
 *
 * The JOIN on conversation_members guarantees a user can never see messages
 * from a conversation they are not part of (blueprint §11.3).
 */
import type { PrismaClient } from '@prisma/client';
import type { CachePort } from '../../../shared/application/ports.ts';

export interface SearchHit {
  messageId: string;
  conversationId: string;
  conversationName: string;
  conversationType: 'direct' | 'group';
  senderId: string;
  senderName: string;
  snippet: string;
  createdAt: string;
  seq: number;
}

interface RawHit {
  id: string;
  conversation_id: string;
  sender_id: string;
  created_at: Date;
  seq: number;
  sender_name: string;
  conversation_type: string;
  conversation_name: string;
  snippet: string;
  rank: number;
}

export class SearchService {
  constructor(
    private readonly db: PrismaClient,
    private readonly cache?: CachePort,
  ) {}

  async search(
    userId: string,
    rawQuery: string,
    opts: { conversationId?: string; limit?: number } = {},
  ): Promise<SearchHit[]> {
    const query = rawQuery.trim();
    if (!query) return [];

    const limit = Math.min(opts.limit ?? 30, 100);
    const convFilter = opts.conversationId;

    // Cache search results briefly — they are read-only and expensive.
    const cacheKey = `search:${userId}:${convFilter ?? 'all'}:${limit}:${query.toLowerCase()}`;
    if (this.cache) {
      const hit = await this.cache.get<SearchHit[]>(cacheKey);
      if (hit) return hit;
    }

    // websearch_to_tsquery handles quotes, OR and minus for the user safely.
    const rows = await this.db.$queryRaw<RawHit[]>`
      WITH q AS (SELECT websearch_to_tsquery('english', ${query}) AS tsq)
      SELECT m."id",
             m."conversation_id",
             m."sender_id",
             m."created_at",
             m."seq",
             u."display_name" AS sender_name,
             c."type"         AS conversation_type,
             COALESCE(c."name", (
               SELECT u2."display_name"
               FROM "conversation_members" cm2
               JOIN "users" u2 ON u2."id" = cm2."user_id"
               WHERE cm2."conversation_id" = c."id" AND cm2."user_id" <> ${userId}
               LIMIT 1
             ), 'Direct message') AS conversation_name,
             ts_headline('english', m."body", (SELECT tsq FROM q),
                         'StartSel=⟪, StopSel=⟫, MaxWords=22, MinWords=6, MaxFragments=2') AS snippet,
             ts_rank_cd(m."search_tsv", (SELECT tsq FROM q)) AS rank
      FROM "messages" m
      JOIN "conversation_members" cm
        ON cm."conversation_id" = m."conversation_id" AND cm."user_id" = ${userId}
      JOIN "users" u ON u."id" = m."sender_id"
      JOIN "conversations" c ON c."id" = m."conversation_id"
      WHERE m."search_tsv" @@ (SELECT tsq FROM q)
        AND m."deleted_at" IS NULL
        AND (${convFilter ?? null}::text IS NULL OR m."conversation_id" = ${convFilter ?? null})
      ORDER BY rank DESC, m."created_at" DESC
      LIMIT ${limit}
    `;

    const hits: SearchHit[] = rows.map((r) => ({
      messageId: r.id,
      conversationId: r.conversation_id,
      conversationName: r.conversation_name,
      conversationType: r.conversation_type as 'direct' | 'group',
      senderId: r.sender_id,
      senderName: r.sender_name,
      snippet: r.snippet,
      createdAt: r.created_at.toISOString(),
      seq: r.seq,
    }));

    if (this.cache && hits.length) await this.cache.set(cacheKey, hits, 15);
    return hits;
  }

  /** Typeahead: trigram match, used before the query is a full sentence. */
  async suggest(userId: string, prefix: string, limit = 8): Promise<string[]> {
    const q = prefix.trim();
    if (q.length < 2) return [];
    const rows = await this.db.$queryRaw<{ body: string }[]>`
      SELECT DISTINCT m."body"
      FROM "messages" m
      JOIN "conversation_members" cm
        ON cm."conversation_id" = m."conversation_id" AND cm."user_id" = ${userId}
      WHERE m."body" ILIKE ${'%' + q + '%'}
        AND m."deleted_at" IS NULL
      LIMIT ${Math.min(limit, 20)}
    `;
    return rows.map((r) => r.body.slice(0, 120));
  }
}
