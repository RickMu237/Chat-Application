/**
 * Supabase Realtime bridge.
 *
 * Wraps the in-process Socket.IO fanout and additionally broadcasts every
 * realtime event through Supabase Realtime, so browser clients that use
 * `@supabase/supabase-js` (or any Postgres-changes subscriber) receive the
 * same events without holding a Socket.IO connection.
 *
 * Two channels are used:
 *   `chat:conversation:<id>` — messages, receipts, typing, reactions
 *   `chat:user:<id>`         — notifications and per-user signals
 *
 * Broadcasts go through the Realtime HTTP endpoint
 * (`POST /realtime/v1/api/broadcast`) using the service-role key, so the
 * server does not need to hold a websocket open per event. Delivery is
 * best-effort: a Realtime failure must never break message sending, so
 * errors are logged and swallowed.
 *
 * Activated by SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY when
 * SUPABASE_REALTIME is not "false". Composes over RealtimePort, so Socket.IO
 * keeps working exactly as before.
 */
import type { RealtimePort } from '../application/ports.ts';
import type { Logger } from './logger.ts';

export interface SupabaseRealtimeConfig {
  url: string;
  serviceRoleKey: string;
  /** When false, only the inner fanout is used. */
  enabled?: boolean;
}

/** Supabase caps a broadcast body; batch beyond this and stop trying. */
const MAX_PAYLOAD_BYTES = 256 * 1024;

export class SupabaseRealtimeBridge implements RealtimePort {
  private readonly base: string;
  private readonly key: string;
  private readonly enabled: boolean;
  private failed = false;

  constructor(
    private readonly inner: RealtimePort,
    cfg: SupabaseRealtimeConfig,
    private readonly log: Logger,
  ) {
    this.base = cfg.url.replace(/\/+$/, '');
    this.key = cfg.serviceRoleKey;
    this.enabled = cfg.enabled !== false && Boolean(this.base && this.key);
    if (this.enabled) {
      this.log.info('realtime.supabase_enabled', {
        note: 'mirroring realtime events to Supabase Realtime broadcast channels',
      });
    }
  }

  /** Send one broadcast. Fire-and-forget; never throws. */
  private broadcast(topic: string, event: string, payload: unknown): void {
    if (!this.enabled) return;

    let body: string;
    try {
      body = JSON.stringify({ messages: [{ topic, event, payload }] });
    } catch {
      this.log.warn('realtime.payload_unserializable', { topic, event });
      return;
    }
    if (body.length > MAX_PAYLOAD_BYTES) {
      this.log.warn('realtime.payload_too_large', { topic, event, bytes: body.length });
      return;
    }

    void fetch(`${this.base}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.key}`,
        apikey: this.key,
      },
      body,
    })
      .then(async (res) => {
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          // Log once per process; repeated failures are noise, not new signal.
          if (!this.failed) {
            this.failed = true;
            this.log.warn('realtime.broadcast_rejected', {
              status: res.status,
              detail: text.slice(0, 200),
            });
          }
        } else if (this.failed) {
          this.failed = false;
          this.log.info('realtime.broadcast_recovered');
        }
      })
      .catch((err: Error) => {
        if (!this.failed) {
          this.failed = true;
          this.log.warn('realtime.broadcast_failed', { error: err.message });
        }
      });
  }

  toUsers(userIds: string[], event: string, payload: unknown): void {
    this.inner.toUsers(userIds, event, payload);
    for (const id of userIds) this.broadcast(`chat:user:${id}`, event, payload);
  }

  toConversation(conversationId: string, event: string, payload: unknown): void {
    this.inner.toConversation(conversationId, event, payload);
    this.broadcast(`chat:conversation:${conversationId}`, event, payload);
  }

  isUserConnected(userId: string): boolean {
    // Presence is a Socket.IO concept; Supabase Realtime broadcast has no
    // cheap equivalent, so the inner transport stays authoritative.
    return this.inner.isUserConnected(userId);
  }

  /**
   * Room membership is a Socket.IO concept (Supabase clients subscribe to
   * broadcast topics themselves), so these delegate only to the inner
   * transport when it supports them.
   */
  joinConversation(userId: string, conversationId: string): void {
    const inner = this.inner as RealtimePort & {
      joinConversation?: (u: string, c: string) => void;
    };
    inner.joinConversation?.(userId, conversationId);
  }

  leaveConversation(userId: string, conversationId: string): void {
    const inner = this.inner as RealtimePort & {
      leaveConversation?: (u: string, c: string) => void;
    };
    inner.leaveConversation?.(userId, conversationId);
  }
}

/**
 * Builds the realtime port: Supabase bridge when configured, plain
 * Socket.IO fanout otherwise.
 */
export function createRealtime(
  inner: RealtimePort,
  cfg: SupabaseRealtimeConfig | null,
  log: Logger,
): RealtimePort {
  if (!cfg || !cfg.url || !cfg.serviceRoleKey) return inner;
  if (cfg.enabled === false) {
    log.info('realtime.supabase_disabled', { note: 'SUPABASE_REALTIME=false' });
    return inner;
  }
  return new SupabaseRealtimeBridge(inner, cfg, log);
}
