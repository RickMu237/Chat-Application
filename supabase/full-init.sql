-- ═══════════════════════════════════════════════════════════════════════
--  Chat Platform — Complete Database Initialization for Supabase
--
--  Run this ONCE in the Supabase SQL editor:
--  https://supabase.com/dashboard/project/ahlikqduriwbbfsfwdxa/sql/new
--
--  This script is completely idempotent:
--    1. Enables vector, pg_trgm, uuid-ossp extensions
--    2. Creates all 15 application tables, constraints, & indexes
--    3. Sets up pgvector semantic embeddings & full-text search indexes
--    4. Creates the attachments Storage bucket with security policies
--    5. Enables Row Level Security (RLS) on all tables with policies
--    6. Configures Supabase Realtime publications
-- ═══════════════════════════════════════════════════════════════════════

-- ── 1. Extensions ─────────────────────────────────────────────────────
create extension if not exists vector      with schema extensions;
create extension if not exists pg_trgm     with schema extensions;
create extension if not exists "uuid-ossp" with schema extensions;

alter database postgres set search_path to "$user", public, extensions;

-- ── 2. Create Schema & Core Tables ────────────────────────────────────
CREATE SCHEMA IF NOT EXISTS "public";

-- Users
CREATE TABLE IF NOT EXISTS "users" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "avatar_color" TEXT NOT NULL DEFAULT '#6366f1',
    "bio" TEXT NOT NULL DEFAULT '',
    "is_bot" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- Refresh Sessions
CREATE TABLE IF NOT EXISTS "refresh_sessions" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "user_agent" TEXT NOT NULL DEFAULT '',
    "ip" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "refresh_sessions_pkey" PRIMARY KEY ("id")
);

-- Conversations
CREATE TABLE IF NOT EXISTS "conversations" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "name" TEXT,
    "description" TEXT NOT NULL DEFAULT '',
    "avatar_color" TEXT NOT NULL DEFAULT '#8b5cf6',
    "created_by" TEXT NOT NULL,
    "direct_key" TEXT,
    "last_message_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

-- Conversation Members
CREATE TABLE IF NOT EXISTS "conversation_members" (
    "conversation_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'member',
    "joined_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_read_at" TIMESTAMP(3),
    "last_read_message_id" TEXT,
    "last_read_seq" INTEGER NOT NULL DEFAULT 0,
    "cleared_at" TIMESTAMP(3),
    "muted" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "conversation_members_pkey" PRIMARY KEY ("conversation_id","user_id")
);

-- Messages
CREATE TABLE IF NOT EXISTS "messages" (
    "id" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "sender_id" TEXT NOT NULL,
    "client_id" TEXT,
    "type" TEXT NOT NULL DEFAULT 'text',
    "body" TEXT NOT NULL DEFAULT '',
    "attachment_id" TEXT,
    "reply_to_id" TEXT,
    "seq" INTEGER NOT NULL,
    "edited_at" TIMESTAMP(3),
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "messages_pkey" PRIMARY KEY ("id")
);

-- Message Receipts
CREATE TABLE IF NOT EXISTS "message_receipts" (
    "message_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "delivered_at" TIMESTAMP(3),
    "read_at" TIMESTAMP(3),

    CONSTRAINT "message_receipts_pkey" PRIMARY KEY ("message_id","user_id")
);

-- Reactions
CREATE TABLE IF NOT EXISTS "reactions" (
    "message_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "emoji" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reactions_pkey" PRIMARY KEY ("message_id","user_id","emoji")
);

-- Typing State
CREATE TABLE IF NOT EXISTS "typing_state" (
    "conversation_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "expires_at" BIGINT NOT NULL,

    CONSTRAINT "typing_state_pkey" PRIMARY KEY ("conversation_id","user_id")
);

-- Attachments
CREATE TABLE IF NOT EXISTS "attachments" (
    "id" TEXT NOT NULL,
    "uploader_id" TEXT NOT NULL,
    "original_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "storage_key" TEXT NOT NULL,
    "checksum" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "message_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attachments_pkey" PRIMARY KEY ("id")
);

-- Event Outbox
CREATE TABLE IF NOT EXISTS "event_outbox" (
    "id" TEXT NOT NULL,
    "event_name" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,

    CONSTRAINT "event_outbox_pkey" PRIMARY KEY ("id")
);

-- Jobs
CREATE TABLE IF NOT EXISTS "jobs" (
    "id" TEXT NOT NULL,
    "queue" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "run_at" BIGINT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 5,
    "locked_by" TEXT,
    "locked_until" BIGINT,
    "last_error" TEXT,
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "jobs_pkey" PRIMARY KEY ("id")
);

-- Notifications
CREATE TABLE IF NOT EXISTS "notifications" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "conversation_id" TEXT,
    "message_id" TEXT,
    "read_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- AI Cache
CREATE TABLE IF NOT EXISTS "ai_cache" (
    "cache_key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expires_at" BIGINT NOT NULL,

    CONSTRAINT "ai_cache_pkey" PRIMARY KEY ("cache_key")
);

-- ── 3. Indexes ────────────────────────────────────────────────────────
CREATE UNIQUE INDEX IF NOT EXISTS "users_email_key" ON "users"("email");
CREATE UNIQUE INDEX IF NOT EXISTS "users_handle_key" ON "users"("handle");
CREATE UNIQUE INDEX IF NOT EXISTS "refresh_sessions_token_hash_key" ON "refresh_sessions"("token_hash");
CREATE INDEX IF NOT EXISTS "idx_sessions_user" ON "refresh_sessions"("user_id");
CREATE UNIQUE INDEX IF NOT EXISTS "conversations_direct_key_key" ON "conversations"("direct_key");
CREATE INDEX IF NOT EXISTS "idx_members_user" ON "conversation_members"("user_id");
CREATE INDEX IF NOT EXISTS "idx_messages_conv_seq" ON "messages"("conversation_id", "seq" DESC);
CREATE UNIQUE INDEX IF NOT EXISTS "messages_conversation_id_seq_key" ON "messages"("conversation_id", "seq");
CREATE UNIQUE INDEX IF NOT EXISTS "messages_conversation_id_sender_id_client_id_key" ON "messages"("conversation_id", "sender_id", "client_id");
CREATE INDEX IF NOT EXISTS "idx_attachments_message" ON "attachments"("message_id");
CREATE INDEX IF NOT EXISTS "idx_outbox_unpublished" ON "event_outbox"("published_at", "occurred_at");
CREATE INDEX IF NOT EXISTS "idx_jobs_pending" ON "jobs"("queue", "completed_at", "run_at");
CREATE INDEX IF NOT EXISTS "idx_notifications_user" ON "notifications"("user_id", "created_at" DESC);

-- ── 4. Foreign Keys ───────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'refresh_sessions_user_id_fkey') THEN
    ALTER TABLE "refresh_sessions" ADD CONSTRAINT "refresh_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversations_created_by_fkey') THEN
    ALTER TABLE "conversations" ADD CONSTRAINT "conversations_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversation_members_conversation_id_fkey') THEN
    ALTER TABLE "conversation_members" ADD CONSTRAINT "conversation_members_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversation_members_user_id_fkey') THEN
    ALTER TABLE "conversation_members" ADD CONSTRAINT "conversation_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'messages_conversation_id_fkey') THEN
    ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'messages_sender_id_fkey') THEN
    ALTER TABLE "messages" ADD CONSTRAINT "messages_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'message_receipts_message_id_fkey') THEN
    ALTER TABLE "message_receipts" ADD CONSTRAINT "message_receipts_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'message_receipts_user_id_fkey') THEN
    ALTER TABLE "message_receipts" ADD CONSTRAINT "message_receipts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reactions_message_id_fkey') THEN
    ALTER TABLE "reactions" ADD CONSTRAINT "reactions_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reactions_user_id_fkey') THEN
    ALTER TABLE "reactions" ADD CONSTRAINT "reactions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'attachments_uploader_id_fkey') THEN
    ALTER TABLE "attachments" ADD CONSTRAINT "attachments_uploader_id_fkey" FOREIGN KEY ("uploader_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notifications_user_id_fkey') THEN
    ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- ── 5. Vector Embeddings & Full-Text Search ───────────────────────────
CREATE TABLE IF NOT EXISTS "message_embeddings" (
    "message_id" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "embedding" extensions.vector(1536),
    "dim" integer NOT NULL DEFAULT 1536,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_embeddings_pkey" PRIMARY KEY ("message_id")
);

CREATE INDEX IF NOT EXISTS "idx_embeddings_conv" ON "message_embeddings"("conversation_id");
CREATE INDEX IF NOT EXISTS "idx_embeddings_hnsw" ON "message_embeddings" USING hnsw ("embedding" extensions.vector_cosine_ops);
CREATE INDEX IF NOT EXISTS "idx_embeddings_fts" ON "message_embeddings" USING gin (to_tsvector('english', "content"));

ALTER TABLE "messages"
  ADD COLUMN IF NOT EXISTS "search_tsv" tsvector
  GENERATED ALWAYS AS (to_tsvector('english', coalesce("body", ''))) STORED;

CREATE INDEX IF NOT EXISTS "idx_messages_search_tsv" ON "messages" USING gin ("search_tsv");
CREATE INDEX IF NOT EXISTS "idx_messages_body_trgm" ON "messages" USING gin ("body" extensions.gin_trgm_ops);

-- ── 6. Storage Bucket ─────────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit)
values ('attachments', 'attachments', false, 26214400)
on conflict (id) do update
  set public = false,
      file_size_limit = 26214400;

drop policy if exists "attachments: members can read" on storage.objects;
create policy "attachments: members can read"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'attachments'
    and exists (
      select 1
      from public.conversation_members m
      where m.conversation_id = split_part(storage.objects.name, '/', 1)
        and m.user_id = auth.uid()::text
    )
  );

drop policy if exists "attachments: members can write" on storage.objects;
create policy "attachments: members can write"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'attachments'
    and exists (
      select 1
      from public.conversation_members m
      where m.conversation_id = split_part(storage.objects.name, '/', 1)
        and m.user_id = auth.uid()::text
    )
  );

-- ── 7. Row Level Security (RLS) ───────────────────────────────────────
create or replace function public.my_conversation_ids()
returns setof text
language sql
stable
security definer
set search_path = public
as $$
  select m.conversation_id
  from public.conversation_members m
  where m.user_id = auth.uid()::text;
$$;

alter table public.users                enable row level security;
alter table public.conversations        enable row level security;
alter table public.conversation_members enable row level security;
alter table public.messages             enable row level security;
alter table public.message_receipts     enable row level security;
alter table public.reactions            enable row level security;
alter table public.attachments          enable row level security;
alter table public.notifications        enable row level security;
alter table public.typing_state         enable row level security;
alter table public.message_embeddings   enable row level security;
alter table public.ai_cache             enable row level security;
alter table public.event_outbox         enable row level security;
alter table public.jobs                 enable row level security;
alter table public.refresh_sessions     enable row level security;

drop policy if exists "users: self or co-member" on public.users;
create policy "users: self or co-member"
  on public.users for select
  to authenticated
  using (
    id = auth.uid()::text
    or exists (
      select 1
      from public.conversation_members me
      join public.conversation_members them
        on them.conversation_id = me.conversation_id
      where me.user_id = auth.uid()::text
        and them.user_id = public.users.id
    )
  );

drop policy if exists "conversations: members only" on public.conversations;
create policy "conversations: members only"
  on public.conversations for select
  to authenticated
  using (id in (select public.my_conversation_ids()));

drop policy if exists "members: own conversations" on public.conversation_members;
create policy "members: own conversations"
  on public.conversation_members for select
  to authenticated
  using ("conversation_id" in (select public.my_conversation_ids()));

drop policy if exists "messages: members only" on public.messages;
create policy "messages: members only"
  on public.messages for select
  to authenticated
  using ("conversation_id" in (select public.my_conversation_ids()));

drop policy if exists "receipts: members only" on public.message_receipts;
create policy "receipts: members only"
  on public.message_receipts for select
  to authenticated
  using (
    "message_id" in (
      select msg.id from public.messages msg
      where msg."conversation_id" in (select public.my_conversation_ids())
    )
  );

drop policy if exists "reactions: members only" on public.reactions;
create policy "reactions: members only"
  on public.reactions for select
  to authenticated
  using (
    "message_id" in (
      select msg.id from public.messages msg
      where msg."conversation_id" in (select public.my_conversation_ids())
    )
  );

drop policy if exists "attachments: members only" on public.attachments;
create policy "attachments: members only"
  on public.attachments for select
  to authenticated
  using (
    "message_id" is null
    or "message_id" in (
      select msg.id from public.messages msg
      where msg."conversation_id" in (select public.my_conversation_ids())
    )
  );

drop policy if exists "typing: members only" on public.typing_state;
create policy "typing: members only"
  on public.typing_state for select
  to authenticated
  using ("conversation_id" in (select public.my_conversation_ids()));

drop policy if exists "notifications: own rows" on public.notifications;
create policy "notifications: own rows"
  on public.notifications for select
  to authenticated
  using ("user_id" = auth.uid()::text);

-- ── 8. Realtime Publications ──────────────────────────────────────────
do $$
begin
  begin
    alter publication supabase_realtime add table public.messages;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.conversations;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.conversation_members;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.notifications;
  exception when duplicate_object then null;
  end;
end $$;
