/**
 * API client: keeps the access token in memory, refreshes transparently on
 * 401 via the rotating httpOnly refresh cookie, and exposes typed helpers.
 */
import type { Conversation, Message, SearchHit, User, Notification, AIStatus, Presence } from './types';

interface SessionResponse {
  accessToken: string;
  expiresIn: number;
  user: User;
}

type Listener = (authed: boolean) => void;

class ApiClient {
  private token: string | null = null;
  private listeners = new Set<Listener>();
  private refreshing: Promise<boolean> | null = null;

  getToken(): string | null {
    return this.token;
  }

  onChange(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private setToken(token: string | null) {
    this.token = token;
    for (const fn of this.listeners) fn(Boolean(token));
  }

  /** Append the access token for URLs consumed by <img>/<video>/<a> tags. */
  authUrl(path: string): string {
    if (!this.token) return path;
    const sep = path.includes('?') ? '&' : '?';
    return `${path}${sep}token=${encodeURIComponent(this.token)}`;
  }

  private async request<T>(method: string, path: string, body?: unknown, opts: { retry?: boolean } = {}): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined && !(body instanceof FormData)) headers['content-type'] = 'application/json';
    if (this.token) headers.authorization = `Bearer ${this.token}`;

    const res = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    });

    if (res.status === 401 && opts.retry !== false && !path.startsWith('/api/auth/')) {
      const ok = await this.refresh();
      if (ok) return this.request<T>(method, path, body, { retry: false });
    }

    if (res.status === 204) return undefined as T;

    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = (json as { error?: { message?: string } })?.error?.message ?? `Request failed (${res.status})`;
      const err = new Error(message) as Error & { code?: string; status?: number };
      err.code = (json as { error?: { code?: string } })?.error?.code;
      err.status = res.status;
      throw err;
    }
    return json as T;
  }

  // ── auth ──────────────────────────────────────────────────────────
  async register(input: { email: string; displayName: string; password: string }): Promise<User> {
    const res = await this.request<SessionResponse>('POST', '/api/auth/register', input);
    this.setToken(res.accessToken);
    this.refreshCookieLikely = true;
    ApiClient.setSessionHint(true);
    return res.user;
  }

  async login(input: { email: string; password: string }): Promise<User> {
    const res = await this.request<SessionResponse>('POST', '/api/auth/login', input);
    this.setToken(res.accessToken);
    this.refreshCookieLikely = true;
    ApiClient.setSessionHint(true);
    return res.user;
  }

  /**
   * Boot-time probe guard. A stateless app can't read its own httpOnly cookie
   * over the network, so instead of always firing POST /auth/refresh (which
   * 401s for brand-new visitors and litters the console), we remember whether
   * this browser has ever completed a sign-in on this origin. Returning users
   * get a silent refresh; first-time visitors skip straight to the auth screen.
   */
  private static readonly SESSION_HINT = 'chat.session.v1';
  private refreshCookieLikely = true;

  private static hasSessionHint(): boolean {
    try {
      return localStorage.getItem(ApiClient.SESSION_HINT) === '1';
    } catch {
      return false;
    }
  }

  private static setSessionHint(on: boolean): void {
    try {
      if (on) localStorage.setItem(ApiClient.SESSION_HINT, '1');
      else localStorage.removeItem(ApiClient.SESSION_HINT);
    } catch {
      /* private mode */
    }
  }

  async refresh(): Promise<boolean> {
    if (this.refreshing) return this.refreshing;
    if (!this.refreshCookieLikely) return false;
    this.refreshing = (async () => {
      try {
        const res = await this.request<SessionResponse>('POST', '/api/auth/refresh', undefined, { retry: false });
        this.setToken(res.accessToken);
        return true;
      } catch (err) {
        // 401 = no valid session yet; anything else may be transient (network).
        if ((err as { status?: number }).status === 401) {
          this.refreshCookieLikely = false;
          ApiClient.setSessionHint(false);
        }
        this.setToken(null);
        return false;
      } finally {
        this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  async logout(): Promise<void> {
    try {
      await this.request('POST', '/api/auth/logout', undefined, { retry: false });
    } finally {
      this.setToken(null);
      this.refreshCookieLikely = false;
      ApiClient.setSessionHint(false);
    }
  }

  /** Boot-time silent sign-in; skips the request for first-time visitors. */
  async tryRestoreSession(): Promise<User | null> {
    if (!ApiClient.hasSessionHint()) return null;
    const ok = await this.refresh();
    if (!ok) return null;
    try {
      return await this.me();
    } catch {
      return null;
    }
  }

  async me(): Promise<User> {
    const res = await this.request<{ user: User }>('GET', '/api/users/me');
    return res.user;
  }

  async updateProfile(input: { displayName?: string; bio?: string; avatarColor?: string }): Promise<User> {
    const res = await this.request<{ user: User }>('PATCH', '/api/users/me', input);
    return res.user;
  }

  async searchUsers(q: string): Promise<User[]> {
    const res = await this.request<{ users: User[] }>('GET', `/api/users/search?q=${encodeURIComponent(q)}`);
    return res.users;
  }

  async suggestions(): Promise<User[]> {
    const res = await this.request<{ users: User[] }>('GET', '/api/users/suggestions');
    return res.users;
  }

  async presence(userIds: string[]): Promise<Record<string, Presence>> {
    const res = await this.request<{ presence: Record<string, Presence> }>('POST', '/api/users/presence', { userIds });
    return res.presence;
  }

  // ── conversations ─────────────────────────────────────────────────
  async conversations(): Promise<Conversation[]> {
    const res = await this.request<{ conversations: Conversation[] }>('GET', '/api/conversations');
    return res.conversations;
  }

  async conversation(id: string): Promise<Conversation> {
    const res = await this.request<{ conversation: Conversation }>('GET', `/api/conversations/${id}`);
    return res.conversation;
  }

  async createDirect(userId: string): Promise<Conversation> {
    const res = await this.request<{ conversation: Conversation }>('POST', '/api/conversations/direct', { userId });
    return res.conversation;
  }

  async createGroup(input: { name: string; description?: string; memberIds: string[] }): Promise<Conversation> {
    const res = await this.request<{ conversation: Conversation }>('POST', '/api/conversations/group', input);
    return res.conversation;
  }

  async updateGroup(id: string, input: { name?: string; description?: string }): Promise<Conversation> {
    const res = await this.request<{ conversation: Conversation }>('PATCH', `/api/conversations/${id}`, input);
    return res.conversation;
  }

  async history(conversationId: string, before?: number, limit = 40): Promise<{ messages: Message[]; hasMore: boolean; nextCursor: number | null }> {
    const q = new URLSearchParams({ limit: String(limit) });
    if (before) q.set('before', String(before));
    return this.request('GET', `/api/conversations/${conversationId}/messages?${q}`);
  }

  async sendMessage(conversationId: string, input: { clientId: string; body: string; type?: string; replyToId?: string | null; attachmentId?: string | null }): Promise<{ message: Message; duplicate: boolean }> {
    return this.request('POST', `/api/conversations/${conversationId}/messages`, input);
  }

  async markRead(conversationId: string, upToSeq?: number): Promise<{ lastReadSeq: number; messageId: string | null }> {
    return this.request('POST', `/api/conversations/${conversationId}/read`, { upToSeq });
  }

  async editMessage(id: string, body: string): Promise<Message> {
    const res = await this.request<{ message: Message }>('PATCH', `/api/messages/${id}`, { body });
    return res.message;
  }

  async deleteMessage(id: string): Promise<Message> {
    const res = await this.request<{ message: Message }>('DELETE', `/api/messages/${id}`);
    return res.message;
  }

  async react(id: string, emoji: string): Promise<void> {
    await this.request('POST', `/api/messages/${id}/reactions`, { emoji });
  }

  async receipts(id: string): Promise<{ delivered: { id: string; displayName: string }[]; read: { id: string; displayName: string }[] }> {
    return this.request('GET', `/api/messages/${id}/receipts`);
  }

  async addMembers(id: string, memberIds: string[]): Promise<{ added: number; conversation: Conversation }> {
    return this.request('POST', `/api/conversations/${id}/members`, { memberIds });
  }

  async removeMember(id: string, userId: string): Promise<void> {
    await this.request('DELETE', `/api/conversations/${id}/members/${userId}`);
  }

  async setRole(id: string, userId: string, role: 'admin' | 'member'): Promise<void> {
    await this.request('POST', `/api/conversations/${id}/members/${userId}/role`, { role });
  }

  async mute(id: string): Promise<{ muted: boolean }> {
    return this.request('POST', `/api/conversations/${id}/mute`);
  }

  async leave(id: string): Promise<void> {
    await this.request('POST', `/api/conversations/${id}/leave`);
  }

  async upload(file: File, onProgress?: (pct: number) => void): Promise<AttachmentResult> {
    // XHR for upload progress; fetch has no progress events.
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/attachments');
      if (this.token) xhr.setRequestHeader('authorization', `Bearer ${this.token}`);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100));
      };
      xhr.onload = () => {
        try {
          const json = JSON.parse(xhr.responseText || '{}');
          if (xhr.status >= 200 && xhr.status < 300) resolve(json.attachment);
          else reject(new Error(json?.error?.message ?? 'Upload failed'));
        } catch {
          reject(new Error('Upload failed'));
        }
      };
      xhr.onerror = () => reject(new Error('Upload failed — check your connection'));
      const form = new FormData();
      form.append('file', file);
      xhr.send(form);
    });
  }

  // ── search & notifications ────────────────────────────────────────
  async search(q: string, conversationId?: string): Promise<SearchHit[]> {
    const params = new URLSearchParams({ q });
    if (conversationId) params.set('conversationId', conversationId);
    const res = await this.request<{ results: SearchHit[] }>('GET', `/api/search?${params}`);
    return res.results;
  }

  async notifications(): Promise<{ items: Notification[]; unreadCount: number }> {
    return this.request('GET', '/api/notifications');
  }

  async markNotificationsRead(id?: string): Promise<void> {
    await this.request('POST', '/api/notifications/read', { id });
  }

  // ── AI ────────────────────────────────────────────────────────────
  async aiStatus(): Promise<AIStatus> {
    return this.request('GET', '/api/ai/status');
  }

  async aiThread(): Promise<string> {
    const res = await this.request<{ conversationId: string }>('GET', '/api/ai/thread');
    return res.conversationId;
  }

  async aiSummarize(conversationId: string): Promise<{ summary: string; provider: string; cached: boolean }> {
    return this.request('POST', '/api/ai/summarize', { conversationId });
  }

  async aiActionItems(conversationId: string): Promise<{ items: { text: string; owner: string | null }[]; provider: string }> {
    return this.request('POST', '/api/ai/action-items', { conversationId });
  }

  async aiSuggestReplies(conversationId: string): Promise<{ suggestions: string[]; provider: string }> {
    return this.request('POST', '/api/ai/suggest-replies', { conversationId });
  }

  async aiTranslate(conversationId: string, targetLanguage: string): Promise<{ translation: string; provider: string }> {
    return this.request('POST', '/api/ai/translate', { conversationId, targetLanguage });
  }

  async aiChat(conversationId: string, message: string, contextConversationId?: string): Promise<Message> {
    const res = await this.request<{ message: Message }>('POST', '/api/ai/chat', {
      conversationId,
      message,
      contextConversationId,
    });
    return res.message;
  }
}

export interface AttachmentResult {
  id: string;
  name: string;
  mime: string;
  size: number;
  url: string;
}

export const api = new ApiClient();
