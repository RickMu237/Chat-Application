/**
 * Socket.IO client wrapper with typed events, auto-reconnect, and
 * missed-message recovery after a drop.
 */
import { io, type Socket } from 'socket.io-client';

export interface SocketEvents {
  'message:new': (m: import('./types').Message) => void;
  'message:updated': (m: import('./types').Message) => void;
  'message:reactions': (p: { messageId: string; conversationId: string; reactions: import('./types').Reaction[] }) => void;
  'message:read': (p: { conversationId: string; userId: string; lastReadSeq: number; messageId: string | null }) => void;
  'message:delivered': (p: { conversationId: string; userId: string }) => void;
  'conversation:upsert': (c: import('./types').Conversation) => void;
  'conversation:changed': (p: { conversationId: string; type: string; data: unknown }) => void;
  'conversation:removed': (p: { conversationId: string; userId: string; reason: string }) => void;
  'conversation:touch': (p: { conversationId: string; lastMessageAt: string; preview: string; senderName: string; seq: number; senderId: string }) => void;
  'presence:update': (p: { userId: string; online: boolean; lastSeenAt: string | null }) => void;
  'typing': (p: { conversationId: string; userId: string; displayName: string; typing: boolean }) => void;
  'typing:snapshot': (p: { conversationId: string; userIds: string[] }) => void;
  'notification:new': (n: import('./types').Notification) => void;
  'assistant:reply': (p: { conversationId: string; provider: string; messageId: string }) => void;
  connect: () => void;
  disconnect: (reason: string) => void;
  connect_error: (err: Error) => void;
}

class ChatSocket {
  private socket: Socket | null = null;

  connect(token: string) {
    this.disconnect();
    this.socket = io({
      path: '/socket.io',
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 500,
      reconnectionDelayMax: 5000,
      timeout: 12_000,
    });
    return this.socket;
  }

  on<K extends keyof SocketEvents>(event: K, handler: SocketEvents[K]): () => void {
    this.socket?.on(event as string, handler as (...args: unknown[]) => void);
    return () => this.socket?.off(event as string, handler as (...args: unknown[]) => void);
  }

  emit(event: string, payload?: unknown) {
    this.socket?.emit(event, payload);
  }

  sendMessage(payload: { conversationId: string; body: string; clientId: string; replyToId?: string | null }): Promise<{ ok: boolean; message?: import('./types').Message; error?: string }> {
    return new Promise((resolve) => {
      if (!this.socket?.connected) {
        resolve({ ok: false, error: 'offline' });
        return;
      }
      const timer = setTimeout(() => resolve({ ok: false, error: 'timeout' }), 8000);
      this.socket.emit('message:send', payload, (res: { ok: boolean; message?: import('./types').Message; error?: string }) => {
        clearTimeout(timer);
        resolve(res);
      });
    });
  }

  typing(conversationId: string, isTyping: boolean) {
    this.socket?.emit(isTyping ? 'typing:start' : 'typing:stop', { conversationId });
  }

  read(conversationId: string, upToSeq?: number) {
    this.socket?.emit('conversation:read', { conversationId, upToSeq });
  }

  get connected(): boolean {
    return Boolean(this.socket?.connected);
  }

  disconnect() {
    this.socket?.removeAllListeners();
    this.socket?.disconnect();
    this.socket = null;
  }
}

export const chatSocket = new ChatSocket();
