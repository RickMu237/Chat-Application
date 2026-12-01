# API specification

Base URL `/api`. JSON in, JSON out. Authentication is `Authorization: Bearer <accessToken>`.
Errors always use the shape:

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Human readable", "details": {…} } }
```

| Code | HTTP | Meaning |
|---|---|---|
| `VALIDATION_ERROR` | 422 | Zod schema failed; `details` holds field errors |
| `BAD_REQUEST` | 400 | Well-formed but not allowed (empty body, self-DM, …) |
| `UNAUTHORIZED` | 401 | Missing/expired access token |
| `FORBIDDEN` | 403 | Authenticated but not a member / not an admin |
| `NOT_FOUND` | 404 | Resource missing **or** hidden from you |
| `CONFLICT` | 409 | Duplicate email |
| `RATE_LIMITED` | 429 | Back off and retry |
| `AI_UNAVAILABLE` | 503 | Provider unreachable (core chat unaffected) |

---

## Auth

### `POST /api/auth/register`
```json
{ "email": "ada@company.com", "displayName": "Ada Lovelace", "password": "at-least-8-chars" }
```
`201` →
```json
{
  "accessToken": "eyJ…",
  "expiresIn": 900,
  "user": { "id": "…", "email": "…", "handle": "ada", "displayName": "Ada Lovelace",
            "avatarColor": "#6366f1", "bio": "", "createdAt": "…" }
}
```
Sets `chat_rt` refresh cookie (`httpOnly`, path `/api/auth`, 30 days).

### `POST /api/auth/login`
`{ "email", "password" }` → same shape as register. Wrong credentials → `401 UNAUTHORIZED`.

### `POST /api/auth/refresh`
No body; uses the refresh cookie. Rotates: the presented token is revoked and a new cookie + access
token are issued. Missing/invalid/expired → `401` and the cookie is cleared.

### `POST /api/auth/logout` → `204` (revokes the presented refresh session)
### `POST /api/auth/logout-all` → `204` (revokes every refresh session for the user)
### `GET /api/auth/me` → `{ user }`

---

## Users

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/users/me` | Current user with `online` / `lastSeenAt` |
| `PATCH` | `/api/users/me` | `{ displayName?, bio?, avatarColor? }` |
| `GET` | `/api/users/search?q=` | Directory search (name/email/handle), excludes you |
| `GET` | `/api/users/suggestions` | People ranked by shared conversations |
| `GET` | `/api/users/:id` | One user |
| `POST` | `/api/users/presence` | `{ userIds: string[] }` → `{ presence: { [id]: { online, lastSeenAt } } }` |

---

## Conversations

### `GET /api/conversations`
Returns summaries sorted by last activity:

```json
{ "conversations": [{
  "id": "…", "type": "group", "name": "🚀 Launch War Room", "description": "…",
  "avatarColor": "#f97316", "createdBy": "…", "lastMessageAt": "…", "createdAt": "…",
  "role": "owner", "muted": false, "unreadCount": 2, "lastReadSeq": 10,
  "members": [{ "id": "…", "displayName": "Maya Chen", "handle": "maya", "avatarColor": "#ec4899", "role": "owner" }],
  "lastMessage": { "id": "…", "senderId": "…", "senderName": "Sam Okafor",
                   "body": "QA sign-off: conditional pass ✅", "type": "text",
                   "createdAt": "…", "deletedAt": null }
}]}
```

### `POST /api/conversations/direct`
`{ "userId": "…" }` → `201 { conversation }`. Idempotent per pair (returns the existing DM).

### `POST /api/conversations/group`
`{ "name", "description"?, "memberIds": ["…"] }` → `201 { conversation }`. Creator becomes `owner`;
others `member`.

### `GET /api/conversations/:id` → `{ conversation }`

### `PATCH /api/conversations/:id`
Admin/owner only. `{ name?, description? }`.

### `GET /api/conversations/:id/messages?before=<seq>&limit=40`
Keyset pagination, newest page first, returned oldest→newest:
```json
{ "messages": [MessageDTO], "hasMore": true, "nextCursor": 41 }
```
Pass `nextCursor` as `before` to page backwards.

### `GET /api/conversations/:id/messages/since?after=<seq>`
Everything after a sequence — used on reconnect, capped at 500.

### `POST /api/conversations/:id/messages`
The reliability-critical endpoint.
```json
{ "clientId": "uuid-or-random", "body": "hello", "type": "text|attachment",
  "replyToId": "…", "attachmentId": "…" }
```
- `201 { message, duplicate: false }` — newly persisted.
- `200 { message, duplicate: true }` — a retry with the same `clientId`; returns the original.
- Persisted (and its outbox event committed) **before** the response is sent.

`MessageDTO`:
```json
{
  "id": "…", "conversationId": "…", "seq": 13,
  "sender": { "id": "…", "displayName": "Maya Chen", "avatarColor": "#ec4899" },
  "type": "text", "body": "…", "clientId": "…", "createdAt": "…",
  "editedAt": null, "deletedAt": null,
  "replyTo": { "id": "…", "body": "…", "senderName": "…" },
  "attachment": { "id": "…", "name": "plan.pdf", "mime": "application/pdf", "size": 12044, "url": "/api/attachments/…/content" },
  "reactions": [{ "emoji": "🎉", "count": 2, "mine": true }],
  "deliveredToAll": true, "readByAll": false
}
```

### `POST /api/conversations/:id/read`
`{ "upToSeq"?: number }` → `{ lastReadSeq, messageId }`. Defaults to the latest message. Emits
`message:read` to the conversation room.

### Membership
| Method | Path | Notes |
|---|---|---|
| `POST` | `/api/conversations/:id/members` | `{ memberIds }`, admin+. Emits a system message |
| `DELETE` | `/api/conversations/:id/members/:userId` | Admin+ removes, or you remove yourself |
| `POST` | `/api/conversations/:id/members/:userId/role` | `{ role: "admin" \| "member" }`, owner only |
| `POST` | `/api/conversations/:id/mute` | Toggles; returns `{ muted }` |
| `POST` | `/api/conversations/:id/leave` | Groups only; owner role transfers |

---

## Messages

| Method | Path | Body | Rules |
|---|---|---|---|
| `PATCH` | `/api/messages/:id` | `{ body }` | Sender only; text only; not deleted |
| `DELETE` | `/api/messages/:id` | — | Sender, or group admin/owner (moderation) |
| `POST` | `/api/messages/:id/reactions` | `{ emoji }` | Toggle; returns `{ reactions }` |
| `GET` | `/api/messages/:id/receipts` | — | `{ delivered: [{id,displayName}], read: [...] }` |
| `POST` | `/api/messages/in/:conversationId` | as send | Convenience alias |

---

## Attachments

### `POST /api/attachments` (multipart, field `file`)
Max 15 MB. MIME allow-list: images, PDF, text/CSV/Markdown, zip, Office documents, audio, video.
`201 { attachment: { id, name, mime, size, url, createdAt } }`.

### `GET /api/attachments/:id/content`
Authorized bytes (uploader or member of the conversation it was sent to). `?token=<accessToken>`
is accepted for `<img>`/`<video>`/`<a>` tags that cannot set headers. Non-members get `404`.

### `GET /api/attachments/:id` → metadata.

---

## Search

### `GET /api/search?q=deploy&conversationId=<optional>`
PostgreSQL `tsvector` full-text ranking (`ts_rank` + `ts_headline` for snippets), with `pg_trgm`
fuzzy matching and pgvector cosine similarity for semantic results. **Only conversations you
belong to are searched.**

```json
{ "results": [{
  "messageId": "…", "conversationId": "…", "conversationName": "🚀 Launch War Room",
  "conversationType": "group", "senderId": "…", "senderName": "Leo Alvarez",
  "snippet": "…staging is ⟪green⟫ after last night's deploy…", "createdAt": "…", "seq": 7
}]}
```

---

## Notifications

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/notifications?limit=30` | `{ items, unreadCount }` |
| `POST` | `/api/notifications/read` | `{ id? }` — one or all |

---

## AI assistant

All AI routes are rate-limited to 20 requests/minute/user and require membership of the referenced
conversation. Provider failures return a friendly `summary`/`message` (degraded), not a 5xx, except
for provider-specific hard failures.

| Method | Path | Body | Response |
|---|---|---|---|
| `GET` | `/api/ai/status` | — | `{ assistant, provider, available, model }` |
| `GET` | `/api/ai/thread` | — | `{ conversationId }` — your private 1:1 thread with Aria |
| `POST` | `/api/ai/chat` | `{ conversationId, message, contextConversationId? }` | `{ message: MessageDTO }` (persisted in the thread) |
| `POST` | `/api/ai/summarize` | `{ conversationId }` | `{ summary, provider, cached }` |
| `POST` | `/api/ai/action-items` | `{ conversationId }` | `{ items: [{ text, owner }], provider }` |
| `POST` | `/api/ai/suggest-replies` | `{ conversationId }` | `{ suggestions: string[], provider }` |
| `POST` | `/api/ai/translate` | `{ conversationId, targetLanguage }` | `{ translation, provider }` |

---

## Operations

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/health` | `200 ok` / `503 degraded` with outbox, queue and AI checks |
| `GET` | `/api/ready` | Readiness probe |

---

## Socket.IO

Connect: `io('/', { path: '/socket.io', auth: { token: accessToken } })`. Handshake failures emit
`connect_error` with message `unauthorized`.

### Client → server

| Event | Payload | Ack |
|---|---|---|
| `message:send` | `{ conversationId, body, clientId, replyToId? }` | `{ ok, message?, duplicate?, error? }` |
| `typing:start` / `typing:stop` | `{ conversationId }` | — |
| `conversation:read` | `{ conversationId, upToSeq? }` | — |
| `heartbeat` | — | — |

### Server → client

| Event | Payload |
|---|---|
| `message:new` | `MessageDTO` |
| `message:updated` | `MessageDTO` (edit/delete) |
| `message:reactions` | `{ messageId, conversationId, reactions }` |
| `message:read` | `{ conversationId, userId, lastReadSeq, messageId }` |
| `message:delivered` | `{ conversationId, userId }` |
| `conversation:upsert` | `ConversationSummary` |
| `conversation:changed` | `{ conversationId, type, data }` |
| `conversation:removed` | `{ conversationId, userId, reason }` |
| `conversation:touch` | `{ conversationId, lastMessageAt, preview, senderName, seq, senderId }` |
| `presence:update` | `{ userId, online, lastSeenAt }` |
| `typing` | `{ conversationId, userId, displayName, typing }` |
| `typing:snapshot` | `{ conversationId, userIds }` (sent on connect) |
| `notification:new` | `NotificationDTO` |
| `assistant:reply` | `{ conversationId, provider, messageId }` |

### Reconnect contract

1. Socket reconnects → client asks for messages after its highest known `seq` per conversation.
2. Client re-fetches `/api/conversations` and merges by id.
3. Pending optimistic messages (never acked) remain visible with a retry affordance.
