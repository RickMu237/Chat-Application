/**
 * Redis-style presence store, implemented in-process for the single-node
 * deployment. The interface mirrors the Redis commands the production adapter
 * would use (SADD/SCARD/EXPIRE), so swapping in a Redis adapter is a
 * composition-root change only (blueprint §6, §9).
 */
import type { PresencePort } from '../application/ports.ts';

interface ConnectionEntry {
  userId: string;
  expiresAt: number;
}

export class InMemoryPresenceStore implements PresencePort {
  /** socketId → user */
  private sockets = new Map<string, ConnectionEntry>();
  /** userId → set of socketIds */
  private byUser = new Map<string, Set<string>>();
  /** userId → last time a connection dropped */
  private lastSeen = new Map<string, string>();
  /** conversationId|userId → expiresAt (typing indicators) */
  private typing = new Map<string, number>();

  connect(userId: string, socketId: string, ttlMs = 120_000): void {
    this.sockets.set(socketId, { userId, expiresAt: Date.now() + ttlMs });
    let set = this.byUser.get(userId);
    if (!set) this.byUser.set(userId, (set = new Set()));
    set.add(socketId);
  }

  /** Extend the lease for a live socket (called on heartbeat). */
  heartbeat(socketId: string, ttlMs = 120_000): void {
    const entry = this.sockets.get(socketId);
    if (entry) entry.expiresAt = Date.now() + ttlMs;
  }

  disconnect(socketId: string): { userId: string; online: boolean } | null {
    const entry = this.sockets.get(socketId);
    if (!entry) return null;
    this.sockets.delete(socketId);
    const set = this.byUser.get(entry.userId);
    set?.delete(socketId);
    const online = (set?.size ?? 0) > 0;
    if (!online) {
      this.byUser.delete(entry.userId);
      this.lastSeen.set(entry.userId, new Date().toISOString());
    }
    return { userId: entry.userId, online };
  }

  isOnline(userId: string): boolean {
    const set = this.byUser.get(userId);
    if (!set || set.size === 0) return false;
    for (const socketId of set) {
      const entry = this.sockets.get(socketId);
      if (entry && entry.expiresAt < Date.now()) this.disconnect(socketId);
    }
    return (this.byUser.get(userId)?.size ?? 0) > 0;
  }

  lastSeenAt(userId: string): string | null {
    return this.isOnline(userId) ? null : this.lastSeen.get(userId) ?? null;
  }

  onlineUserIds(): string[] {
    return [...this.byUser.keys()].filter((id) => this.isOnline(id));
  }

  setTyping(conversationId: string, userId: string, ttlMs = 5000): void {
    this.typing.set(`${conversationId}|${userId}`, Date.now() + ttlMs);
  }

  clearTyping(conversationId: string, userId: string): void {
    this.typing.delete(`${conversationId}|${userId}`);
  }

  typingIn(conversationId: string): string[] {
    const now = Date.now();
    const out: string[] = [];
    for (const [key, expiresAt] of this.typing) {
      const [conv, user] = key.split('|');
      if (expiresAt < now) this.typing.delete(key);
      else if (conv === conversationId) out.push(user);
    }
    return out;
  }

  /** Drop every typing flag for a user (used when they go fully offline). */
  clearTypingEverywhere(userId: string): void {
    for (const key of [...this.typing.keys()]) {
      if (key.endsWith(`|${userId}`)) this.typing.delete(key);
    }
  }

  /** Periodic sweep so dead leases cannot linger (mirrors Redis TTL expiry). */
  sweep(): void {
    const now = Date.now();
    for (const [socketId, entry] of this.sockets) {
      if (entry.expiresAt < now) this.disconnect(socketId);
    }
  }
}
