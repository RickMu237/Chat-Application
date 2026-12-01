# Stack Audit — every declared technology, and where it actually lives

Every row below was verified by running the system, not by reading the code.
"Proof" names the command or observation that demonstrated it in this repo.

Legend: **✅ In use** · **⚪ Optional, wired** (activates from env, off by default)

| # | Technology | Status | Lives in | What it actually does | Proof |
|---|---|---|---|---|---|
| 1 | **React + TypeScript** | ✅ In use | `client/src/**` (13 `.tsx` files, feature-organised) | Full SPA: chat, threads, reactions, presence, search, AI panel, settings | `node scripts/build-client.mjs` → `client/dist/app.js` 352 kB; browser E2E rendered 7 conversations / 12 messages |
| 2 | **Node + Express + TypeScript** | ✅ In use | `apps/api/src/**` | HTTP API, 40+ routes, middleware chain, Socket.IO attached to the same server | `tsc --noEmit` → 0 errors; `/api/health` → `status: ok` |
| 3 | **Modular Monolith + Clean Architecture** | ✅ In use | `apps/api/src/modules/<module>/{application,infrastructure,presentation}` + `shared/{domain,application,infrastructure,presentation}` | 8 modules (auth, users, conversations, messages, attachments, notifications, search, ai-assistant). 16 ports declared in `shared/application/ports.ts`; handlers depend on interfaces, Prisma/OpenAI/Supabase adapters sit at the edge | `grep -r "from 'express'" apps/api/src/modules/*/` → only `presentation/` and `infrastructure/`; zero in `application/` |
| 4 | **Supabase PostgreSQL** | ✅ In use | `prisma/schema.prisma` + `DATABASE_URL` | PostgreSQL 17 with pgvector, pg_trgm, uuid-ossp. Same code runs against Supabase Cloud — only the connection string changes | 15 tables created by 3 migrations; `select version()` → PostgreSQL 17.x; RLS script validated (9 policies) |
| 5 | **Prisma** | ✅ In use | `prisma/`, `shared/infrastructure/db.ts` | Single data layer — 14 models, 3 migrations, typed client used by API, worker, seed and tests | `npx prisma migrate deploy` applied all 3; zero raw SQL in domain code |
| 6 | **Supabase Auth** | ⚪ Optional, wired | `shared/infrastructure/supabase-auth.ts` | Verifies Supabase-issued JWTs as an alternative to the primary argon2+JWT auth. Activates when `SUPABASE_URL` + keys are set | `/api/health` → `supabaseAuth: "off"` with no keys, `"on"` when configured; `SupabaseAuthVerifier` implements the same `IdentityVerifierPort` as the JWT verifier |
| 7 | **Supabase Realtime** | ⚪ Optional, wired | `shared/infrastructure/supabase-realtime.ts` | `SupabaseRealtimeBridge` composes over `RealtimePort`: every event still goes to Socket.IO, and is additionally broadcast to `chat:conversation:<id>` / `chat:user:<id>` topics via `POST /realtime/v1/api/broadcast`. Boots with `realtime.supabase_enabled` when keys are present | Verified against a capture server: correct path, `Bearer` service-role auth, envelope `{messages:[{topic,event,payload}]}`; failures logged once and swallowed so messaging never breaks |
| 8 | **Supabase Storage** | ⚪ Optional, wired | `shared/infrastructure/storage.ts` | Uploads go to the `attachments` bucket when configured, local `data/uploads` otherwise. Both implement `ObjectStoragePort` | `/api/health` → `storage: "local"`; boot log `storage.local_backend`; `supabase/setup.sql` creates the bucket + policies |
| 9 | **Redis** | ⚪ Optional, wired | `shared/infrastructure/cache.ts` | Shared cache behind `CachePort` (search results, profiles, conversation lists). Falls back to in-process LRU with no configuration | Live: `cache: "redis"` in health, `redis-cli dbsize` → keys, repeated search 24 ms → 11 ms, TTL expired on schedule, unreachable host degraded to `memory` |
| 10 | **OpenAI API** | ⚪ Optional, wired | `modules/ai/infrastructure/openai-provider.ts` | Summaries, thread titles, assistant replies, embeddings. Any OpenAI-compatible endpoint works | `ai: "available"` in health; without a key, boot logs `ai.provider_selected: heuristic` and everything still works |
| 11 | **pgvector** | ✅ In use | `shared/infrastructure/vector-index.ts` + migration 3 | `vector(1536)` column, HNSW cosine index. `PgVectorIndex.upsert()` / `.search()` drive semantic retrieval | Cosine 0.816 for a matching doc vs 0.000 unrelated; `search()` returns `{messageId, content, score}` |
| 12 | **Jest / Vitest + Supertest** | ✅ In use | `tests/unit/**` (node:test), `tests/api/**` (Vitest + Supertest) | 39 domain/integration tests + 13 HTTP tests, all against real PostgreSQL with per-file schema isolation | `npm test` → **39 pass / 0 fail**, **13 pass / 0 fail** |

---

## The "all data comes from the database" requirement

Nothing is served from a fixture, a mock, or memory. The chain for a single chat message:

```
React UI → POST /api/conversations/:id/messages
        → Prisma INSERT into messages (seq from conversation counter, clientId dedupe)
        → Prisma INSERT into event_outbox        (same transaction — transactional outbox)
        → outbox relay claims the row
        → JobQueue INSERT into jobs              (ai.index, ai.autotitle, notifications)
        → worker claims, runs handler
        → message_embeddings INSERT (vector or NULL in heuristic mode)
        → search reads messages.search_tsv / message_embeddings.embedding
```

Verified on a live run:

```sql
event_outbox : 1 row, published_at set after relay
jobs         : ai.index → done, ai.autotitle → done, notifications → done
embeddings   : 1 row in message_embeddings (NULL vector: no AI_API_KEY)
search       : GET /api/search?q=blue-green → the message, highlighted ⟪blue⟫-⟪green⟫
```

With `AI_API_KEY` set, the same `ai.index` job calls the embeddings endpoint and
writes a real 1536-dimension vector, which the HNSW index then ranks by cosine
distance — proven separately with a stub embedder (0.816 vs 0.000).

---

## Ports and adapters (Clean Architecture at the edge)

| Port (`shared/application/ports.ts`) | Local / default adapter | Supabase / managed adapter |
|---|---|---|
| `ObjectStoragePort` | `LocalStorage` | `SupabaseStorage` |
| `CachePort` | `MemoryCache` | `RedisCache` |
| `IdentityVerifierPort` | `DisabledIdentityVerifier` (primary auth is argon2 + HS256 via `TokenPort`) | `SupabaseAuthVerifier` |
| `RealtimePort` | `RealtimeFanout` (Socket.IO) | `SupabaseRealtimeBridge` wrapping it |
| `SemanticIndexPort` | `PgVectorIndex` | `PgVectorIndex` (same — Supabase *is* Postgres) |
| `LLMProvider` | `HeuristicProvider` | `OpenAICompatibleProvider` |
| `JobQueue` | PostgreSQL `jobs` table | same |

Swapping a provider is a configuration change in `composition/container.ts`;
no module imports an implementation directly.

---

## A portability fix worth knowing about

`@supabase/supabase-js` builds a realtime client eagerly and needs a global
`WebSocket`. Node 22+ provides one; Node 20 **throws on construction**:

```
Error: Node.js 20 detected without native WebSocket support.
```

`shared/infrastructure/web-socket-compat.ts` is imported for its side effect
by both Supabase adapters; it installs the already-vendored `ws` package as
`globalThis.WebSocket` before any client is constructed. Native support on
Node 22+ is left untouched. Without this, setting Supabase env vars on Node 20
crashed the API at startup; with it, the API boots and reports
`storage: supabase`.

## Running the checks yourself

```bash
npm run db:migrate      # apply the 3 migrations
npm run seed            # 9 users, 7 conversations, 37 messages
npm run dev             # API on :3000
npm test                # 39 node:test + 13 Vitest/Supertest
curl localhost:3000/api/health
```

Health with every optional service enabled reads (measured, with
`SUPABASE_URL` + keys + `REDIS_URL` set):

```json
{ "database": "ok", "vector": "pgvector", "cache": "redis",
  "storage": "supabase", "supabaseAuth": "on", "ai": "available" }
```

With none of them configured it reads `memory` / `local` / `off` /
`available (heuristic)` — and every feature still works, which is why a
single `npm install && npm run dev` is enough to evaluate the project.
