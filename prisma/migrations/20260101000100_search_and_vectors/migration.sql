-- Semantic index (pgvector) + full-text search.
-- Depends on 20260101000050_extensions.
--
-- `vector` and `gin_trgm_ops` live in whichever schema the extension was
-- installed into: `public` on a stock local PostgreSQL, `extensions` on
-- Supabase. The first block finds that schema and stores it in a setting;
-- the vector-dependent DDL below is then executed with it qualified, so this
-- migration works unchanged locally, on Supabase, and inside an isolated
-- schema (where `public` is not on the search_path).

-- ── Locate the extension schema ───────────────────────────────────────
DO $$
DECLARE
  ext_schema text;
BEGIN
  SELECT n.nspname INTO ext_schema
  FROM pg_extension e
  JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'vector';

  IF ext_schema IS NULL THEN
    RAISE EXCEPTION
      'The pgvector extension is not installed in this database. Run, as an administrator: CREATE EXTENSION vector;';
  END IF;

  -- Referenced by the dynamic statements below.
  PERFORM set_config('chat.ext_schema', ext_schema, false);
END
$$;

-- ── CreateTable ───────────────────────────────────────────────────────
DO $$
DECLARE
  s text := current_setting('chat.ext_schema');
BEGIN
  EXECUTE format($ddl$
    CREATE TABLE "message_embeddings" (
        "message_id" TEXT NOT NULL,
        "conversation_id" TEXT NOT NULL,
        "content" TEXT NOT NULL,
        "embedding" %I.vector(1536),
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

        CONSTRAINT "message_embeddings_pkey" PRIMARY KEY ("message_id")
    )
  $ddl$, s);
END
$$;

CREATE INDEX "idx_embeddings_conv" ON "message_embeddings"("conversation_id");

-- Chat Platform — PostgreSQL-specific objects Prisma cannot express.
-- Applies to local PostgreSQL 17 and Supabase (identical target).

-- ── pgvector: semantic search for the AI assistant ─────────────────────

-- 1536 dims = text-embedding-3-small / ada-002.
-- NULL until an embedding is generated, so the local heuristic provider
-- (no API key) can still store memories without a vector.
ALTER TABLE "message_embeddings"
  ADD COLUMN IF NOT EXISTS "dim" integer NOT NULL DEFAULT 1536;

-- HNSW index for cosine similarity; built for tables of any size.
DO $$
DECLARE
  s text := current_setting('chat.ext_schema');
BEGIN
  EXECUTE format(
    'CREATE INDEX IF NOT EXISTS "idx_embeddings_hnsw" ON "message_embeddings" USING hnsw ("embedding" %I.vector_cosine_ops)',
    s);
END
$$;

CREATE INDEX IF NOT EXISTS "idx_embeddings_fts"
  ON "message_embeddings"
  USING gin (to_tsvector('english', "content"));

-- ── Full-text search ──────────────────────────────────────────────────
-- A generated tsvector column keeps messages in sync automatically — no
-- triggers to maintain.
ALTER TABLE "messages"
  ADD COLUMN IF NOT EXISTS "search_tsv" tsvector
  GENERATED ALWAYS AS (to_tsvector('english', coalesce("body", ''))) STORED;

CREATE INDEX IF NOT EXISTS "idx_messages_search_tsv"
  ON "messages" USING gin ("search_tsv");

-- Trigram index for substring / fuzzy matching (search-as-you-type).
DO $$
DECLARE
  s text := current_setting('chat.ext_schema');
BEGIN
  EXECUTE format(
    'CREATE INDEX IF NOT EXISTS "idx_messages_body_trgm" ON "messages" USING gin ("body" %I.gin_trgm_ops)',
    s);
END
$$;

-- ── Constraints that pin the allowed enum-like values ─────────────────
ALTER TABLE "conversations"
  ADD CONSTRAINT "conversations_type_check"
  CHECK ("type" IN ('direct', 'group')) NOT VALID;

ALTER TABLE "messages"
  ADD CONSTRAINT "messages_type_check"
  CHECK ("type" IN ('text', 'attachment', 'system')) NOT VALID;

ALTER TABLE "conversation_members"
  ADD CONSTRAINT "conversation_members_role_check"
  CHECK ("role" IN ('owner', 'admin', 'member')) NOT VALID;

-- A direct conversation must have a deterministic dedupe key.
ALTER TABLE "conversations"
  ADD CONSTRAINT "conversations_direct_key_check"
  CHECK (("type" <> 'direct') OR ("direct_key" IS NOT NULL)) NOT VALID;
