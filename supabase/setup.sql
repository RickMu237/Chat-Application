-- ═══════════════════════════════════════════════════════════════════════
--  Supabase project setup
--
--  Run this ONCE in the Supabase SQL editor (Dashboard → SQL → New query)
--  for the project you point DATABASE_URL at. It is idempotent — re-running
--  it is safe.
--
--  What it does
--    1. Enables the extensions the Prisma migrations need.
--    2. Creates the private `attachments` Storage bucket + policies.
--    3. Enables Row Level Security on every app table and installs
--       policies keyed to `auth.uid()`, so a leaked anon key cannot read
--       other people's conversations through the Supabase REST API.
--
--  The app talks to Postgres through Prisma with a real database role, so
--  RLS does not affect normal operation (the connection is not subject to
--  RLS unless you connect as `anon`/`authenticated`). These policies exist
--  to protect the auto-generated PostgREST surface.
-- ═══════════════════════════════════════════════════════════════════════

-- ── 1. Extensions ─────────────────────────────────────────────────────
-- Supabase keeps extensions in the `extensions` schema. The Prisma
-- migrations run `CREATE EXTENSION ... WITH SCHEMA public` and are
-- IF NOT EXISTS, so they no-op when the extension is already present.
create extension if not exists vector      with schema extensions;
create extension if not exists pg_trgm     with schema extensions;
create extension if not exists "uuid-ossp" with schema extensions;

-- Bridge the two schemas so `vector` and `gin_trgm_ops` resolve the same
-- way they do on a plain local PostgreSQL.
alter database postgres set search_path to "$user", public, extensions;

-- ── 2. Storage bucket ─────────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit)
values ('attachments', 'attachments', false, 26214400)   -- 25 MB
on conflict (id) do update
  set public = false,
      file_size_limit = 26214400;

-- Anyone signed in may read an object if they belong to the conversation
-- that the path encodes. Our upload paths look like:
--     <conversationId>/<attachmentId>/<filename>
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

-- The server writes uploads with the service-role key, which bypasses RLS.
-- Nothing else needs delete/update permissions from the client side.

-- ── 3. Row Level Security on app tables ───────────────────────────────
-- Helper: the set of conversation ids the current Supabase user belongs to.
-- `auth.uid()` returns a uuid; our ids are stored as text.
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

-- users: read yourself and anyone you share a conversation with.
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

-- conversations: only the ones you belong to.
drop policy if exists "conversations: members only" on public.conversations;
create policy "conversations: members only"
  on public.conversations for select
  to authenticated
  using (id in (select public.my_conversation_ids()));

-- conversation_members: rows for conversations you belong to.
drop policy if exists "members: own conversations" on public.conversation_members;
create policy "members: own conversations"
  on public.conversation_members for select
  to authenticated
  using ("conversation_id" in (select public.my_conversation_ids()));

-- messages / receipts / reactions / attachments / typing: same rule.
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

-- notifications: strictly your own rows.
drop policy if exists "notifications: own rows" on public.notifications;
create policy "notifications: own rows"
  on public.notifications for select
  to authenticated
  using ("user_id" = auth.uid()::text);

-- ── Deliberately NOT exposed through PostgREST ────────────────────────
-- These hold operational or AI state. RLS is enabled with no policies,
-- which denies every anon/authenticated request; the server reaches them
-- with its own database role and is unaffected.
alter table public.message_embeddings enable row level security;
alter table public.ai_cache          enable row level security;
alter table public.event_outbox      enable row level security;
alter table public.jobs              enable row level security;
alter table public.refresh_sessions  enable row level security;

-- ── Realtime ──────────────────────────────────────────────────────────
-- Broadcast the tables the client subscribes to so Postgres changes stream
-- to subscribed clients. If a table is already in the publication the
-- ALTER raises a duplicate_object notice, which is harmless.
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

-- ── Verify ────────────────────────────────────────────────────────────
-- \dt public.*            → 15 app tables
-- select id, public from storage.buckets where id = 'attachments';
-- select tablename, rowsecurity from pg_tables where schemaname = 'public';
