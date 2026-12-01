# Chat Platform

A production-shaped **real-time chat application** implementing the architecture blueprint:
**Modular Monolith + Clean Architecture**, **Socket.IO** real-time transport, an **event-driven outbox → job queue** for asynchronous work, and an **isolated, provider-independent AI assistant**.

Everything runs locally with **zero external services** — one `npm run dev` gives you the API, the worker, and the React client against your own PostgreSQL. Every infrastructure adapter (cache, storage, LLM, auth verification, realtime) sits behind a port, so moving to Supabase, Redis or a hosted model is a composition-root change only.

```
┌──────────────────────── WEB CLIENT (React + TS) ────────────────────────┐
│  Sidebar · Chat · Composer · Details/AI drawers · ⌘K palette            │
└───────────────┬─────────────────────────────────────────┬───────────────┘
                │ HTTPS REST                              │ WebSocket (Socket.IO)
┌───────────────▼─────────────────────────────────────────▼───────────────┐
│                          API  (apps/api)                                 │
│  Auth · Users · Conversations · Messages · Attachments · Search · AI     │
│  ── every state change goes through a use case ──                        │
└───────────────┬─────────────────────────────────────────────────────────┘
                │ same transaction
        ┌───────▼────────┐   relay    ┌──────────────┐  poll   ┌─────────────┐
        │ event_outbox   │ ─────────▶ │   jobs       │ ──────▶ │  WORKER     │
        └───────┬────────┘            └──────────────┘         └─────────────┘
                │                                              notifications
        ┌───────▼────────┐                                     ai.index / autotitle
        │ PostgreSQL 17  │                                     media.cleanup
        │ + pgvector     │
        └────────────────┘
```

## Quick start

**Prerequisites:** Node.js 20+ ([download LTS](https://nodejs.org)). Docker users can skip Node entirely — see below.

```bash
npm run doctor       # check your machine (Node, disk, port, native builds)
npm run setup        # install dependencies + build the web client
npm run dev          # start API + worker
```

Then open **http://localhost:3000**.

> **Setting this up on your own computer, Windows included?**
> Follow **[INSTALL.md](INSTALL.md)** — it has step-by-step instructions, a Docker
> path that needs no Node, a server-deployment path, and a troubleshooting section.

### Docker (no Node required)

```bash
JWT_SECRET="any-long-random-string" docker compose up --build
# Windows PowerShell: $env:JWT_SECRET="..."; docker compose up --build
```

Open **http://localhost:3000**. Data persists in the `chat-platform-data` volume.

Sign in with the seeded demo account:

| Email | Password |
|---|---|
| `maya@northwind.dev` | `password123` |

Seven teammates and six conversations (two DMs, three groups, one AI thread) are seeded on first boot.

Other commands:

```bash
npm test             # 38 unit + integration tests (node:test)
npm run test:e2e     # browser E2E: realtime, receipts, typing, AI, mobile
npm run typecheck    # strict TS across server + client
npm run seed         # reset the database and re-seed demo data
npm run build        # bundle the client into client/dist
npm start            # production mode: API + worker (builds client if needed)
```

## What's implemented

| Blueprint item | Status | Where |
|---|---|---|
| Modular monolith, Clean Architecture per module | ✅ | `apps/api/src/modules/*/{domain,application,infrastructure,presentation}` |
| Registration, login, rotating refresh sessions, Argon2id | ✅ | `modules/auth` |
| Direct & group conversations, roles, membership rules | ✅ | `modules/conversations` |
| Durable messaging, idempotent retries, keyset pagination | ✅ | `modules/messages` |
| Socket.IO: rooms, acks, reconnect gap recovery | ✅ | `realtime/socket-gateway.ts` |
| Sent / delivered / read receipts | ✅ | `message_receipts`, `message:read` events |
| Presence (online, last seen) & typing indicators | ✅ | `shared/infrastructure/presence-store.ts` |
| Attachments with validation + authorized access | ✅ | `modules/attachments` |
| In-app + email notifications (offline path) | ✅ | `apps/worker/src/jobs/notifications.ts` |
| Full-text + semantic, permission-aware search | ✅ | `modules/search` (PostgreSQL FTS + pgvector HNSW) |
| AI: summaries, action items, suggestions, translation, chat | ✅ | `modules/ai-assistant` |
| Durable outbox → queue → worker, retries, idempotency | ✅ | `shared/infrastructure/{outbox,job-queue}.ts` |
| Health/readiness, structured logs, correlation IDs | ✅ | `/api/health`, `shared/infrastructure/logger.ts` |
| Tests: domain, use cases, HTTP, E2E browser | ✅ | `tests/` |

Deliberately **not** built (per the blueprint's "prove the core first" guidance): push notifications to a
mobile OS, video transcoding, E2E encryption, and horizontal scale-out. Each has a designated seam —
see [docs/architecture.md](docs/architecture.md#future-work).

## Configuration

Copy `.env.example` to `.env`. Everything has a safe development default; `JWT_SECRET` is
**required** in production and the process refuses to start without it.

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string (local, Docker or Supabase) — **required** |
| `JWT_SECRET` | Access-token signing key (required in production) |
| `PORT`, `DATA_DIR` | Where the API listens and where local uploads live |
| `ACCESS_TOKEN_TTL`, `REFRESH_TOKEN_DAYS` | Session lifetimes (default 15m / 30d) |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Enable Supabase Auth verification, Storage and Realtime — all optional |
| `REDIS_URL` | Shared cache across replicas; empty → in-process cache |
| `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL` | Any OpenAI-compatible endpoint (OpenAI, Groq, OpenRouter, Ollama, vLLM…) |
| `EMBEDDINGS_MODEL`, `EMBEDDINGS_DIMS` | pgvector semantic search (dims must match the migration) |
| `SMTP_URL`, `SMTP_FROM` | Outbound email; without it emails are logged, not sent |

### Point it at Supabase (optional)

The app runs fully on local PostgreSQL. To use a hosted Supabase project:

1. Create a project, then copy the **Session pooler** connection string into
   `DATABASE_URL` (append `?sslmode=require&pgbouncer=true`).
2. Run `supabase/setup.sql` once in the SQL editor — it enables the extensions,
   creates the private `attachments` bucket with path-scoped Storage policies,
   turns on Row Level Security with 9 membership-based policies, and adds the
   chat tables to the `supabase_realtime` publication.
3. Fill in `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`.
4. `npm run db:migrate && npm run seed && npm run dev`.

`GET /api/health` then reports `storage: "supabase"`, `supabaseAuth: "on"`.
Leave those variables empty and it reports `local` / `off` and behaves
identically — the adapters are selected in `composition/container.ts` and
nowhere else.

**AI is optional.** With no `AI_API_KEY`, the assistant uses a local heuristic provider
(deterministic summaries, action-item extraction, reply suggestions) so the feature demos fully
offline. With a key, the same use cases call the remote model. Either way, core chat never depends
on AI availability.

## Project layout

```
chat-platform/
├── apps/
│   ├── api/src/
│   │   ├── modules/          # business capabilities (Clean Architecture inside)
│   │   │   ├── auth/  users/  conversations/  messages/
│   │   │   ├── attachments/  notifications/  search/  ai-assistant/
│   │   ├── realtime/         # Socket.IO gateway + fan-out adapter
│   │   ├── shared/           # domain kernel, ports, infra adapters
│   │   ├── composition/      # the only place adapters are wired to ports
│   │   ├── config/  app.ts  server.ts
│   └── worker/src/           # background consumers (notifications, AI, maintenance)
├── client/src/               # React 19 + TypeScript UI
├── packages/contracts/       # shared API/event contracts
├── docs/                     # architecture, API spec, event catalog
├── tests/                    # unit · integration · e2e
└── scripts/                  # dev/build/start orchestrators, seed, bootstrap
```

## The reliability guarantees (and how they're tested)

1. **Persist before ack.** `MessageService.send` writes the message *and* its outbox event in one
   transaction; the socket ack carries the persisted row. → `tests/unit/domain.test.ts`
2. **Retries never duplicate.** `UNIQUE(conversation_id, sender_id, client_id)`; a repeated
   `clientId` returns the original message with `duplicate: true`. → unit + HTTP tests
3. **Reconnects recover gaps.** Per-conversation `seq` + `GET …/messages/since?after=` →
   E2E: a second browser receives messages sent while the first was disconnected.
4. **At-least-once, idempotent consumers.** Outbox rows are relayed to queues; consumers check
   before creating notifications. → unit test replays the same event twice.
5. **Authorization on every path.** Every message/history/AI/search call re-checks conversation
   membership server-side; non-members get 403 (or zero search hits). → unit + HTTP tests
6. **Graceful AI degradation.** A provider adapter that always throws is injected in tests; the
   assistant returns a friendly degraded reply and messaging keeps working.

## Documentation

- [docs/architecture.md](docs/architecture.md) — layers, dependency rule, data model, realtime
  flows, scaling path
- [docs/api-specification.md](docs/api-specification.md) — every REST endpoint + socket events
- [docs/event-catalog.md](docs/event-catalog.md) — domain events, queues, consumers
