# Event catalog

Events are the contract between the synchronous API and asynchronous workers. They are written to
`event_outbox` **in the same transaction as the state change**, then relayed to job queues.

Envelope (as stored in `event_outbox.payload`):

```json
{
  "__event": "message.created",
  "__correlationId": "a1b2c3d4",
  "messageId": "…",
  "conversationId": "…",
  "senderId": "…",
  "senderName": "Leo Alvarez",
  "preview": "staging is green after last night's deploy",
  "memberIds": ["…", "…"],
  "createdAt": "2026-11-23T07:41:00.000Z"
}
```

Types live in `apps/api/src/shared/domain/events.ts` (`DomainEventMap`), so a producer cannot emit a
shape a consumer does not know about.

---

## Events

### `user.registered`
| | |
|---|---|
| Producer | `AuthService.register` |
| Queues | `notifications` |
| Consumer behavior | Creates a welcome notification; sends a welcome email when SMTP is configured |
| Idempotency | One welcome per user (`existsFor(userId, 'welcome')`) |

### `conversation.created`
| | |
|---|---|
| Producer | `ConversationService.createDirect` / `createGroup` |
| Queues | *(none by default — realtime upsert is emitted directly)* |
| Payload | `{ conversationId, type, actorId, memberIds, name }` |
| Notes | Kept in the outbox so future consumers (analytics, onboarding nudges) can subscribe without touching the write path |

### `conversation.member_added`
| | |
|---|---|
| Producer | `ConversationService.addMembers` |
| Queues | `notifications` |
| Consumer behavior | For each new member: dedup check → in-app notification + `conversation:upsert` push |
| Idempotency | `existsFor(memberId, 'member_added', conversationId)` within a 5-minute window |

### `conversation.member_removed`
| | |
|---|---|
| Producer | `ConversationService.removeMember` / `leave` |
| Queues | *(none yet — realtime `conversation:removed` emitted directly)* |
| Payload | `{ conversationId, actorId, memberId, reason: 'left' \| 'removed' }` |
| Future consumers | Audit log, retention workflows |

### `message.created`
| | |
|---|---|
| Producer | `MessageService.send` (inside the message transaction) |
| Queues | `notifications`, `ai.index`, `ai.autotitle` |
| Payload | `{ messageId, conversationId, senderId, senderName, preview, memberIds, createdAt }` |

**Consumers**

1. **`notifications`** — for every member except the sender:
   skips muted conversations; skips if a notification for this `messageId` already exists; creates
   the in-app row; pushes `notification:new`; if the member is **offline**, also sends email via
   `MailerPort` (logged when SMTP is unset).
2. **`ai.index`** — stores an embedding-ready document in `ai_cache` (the seam for a vector store).
3. **`ai.autotitle`** — when a direct thread reaches its 6th message, generates a cached suggested
   title per participant pair.

### `message.read`
| | |
|---|---|
| Producer | `MessageService.markRead` |
| Queues | *(none by default)* |
| Payload | `{ conversationId, userId, upToMessageId }` |
| Notes | Available for read-receipt analytics / digest emails |

### `notification.dispatch`
| | |
|---|---|
| Producer | Reserved for fan-out to external channels |
| Queues | `notifications` |
| Payload | `{ notificationId, userId, channel: 'push' \| 'email' \| 'in-app' }` |
| Notes | The place to add Web Push / FCM without touching any use case |

---

## Queues

| Queue | Registered handler | Retry policy | Notes |
|---|---|---|---|
| `notifications` | `apps/worker/src/jobs/notifications.ts` | 5 attempts, exponential backoff (2s→5m) | Idempotent by design |
| `ai.index` | `apps/worker/src/jobs/ai-index.ts` | same | Never blocks messaging |
| `ai.autotitle` | `apps/worker/src/jobs/ai-index.ts` | same | Fails softly |
| `media.cleanup` | `apps/worker/src/jobs/maintenance.ts` | same | Self-reschedules hourly; deletes orphaned uploads, expired AI cache, old jobs |

### Delivery semantics

- **At-least-once.** The relay marks an outbox row published inside the same transaction that
  enqueues its jobs; a crash between commit and mark is replayed on restart.
- **Lease-based claims.** A worker claims by setting `locked_by`/`locked_until`; dead workers'
  leases expire and the job is retried.
- **Dead letters.** After `max_attempts`, `completed_at` is set with `last_error = 'dead: …'` and the
  count surfaces in `GET /api/health` as `checks.queueDeadLetters`.

### Adding a consumer (checklist)

1. Add the event to `DomainEventMap` (compile-time shape safety).
2. Route it in `OutboxRelay.routes` (event → queue names).
3. Register a queue handler in the worker with an idempotency guard.
4. Write a test that delivers the same event twice and asserts one effect.
