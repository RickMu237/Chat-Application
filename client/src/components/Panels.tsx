import { useEffect, useState } from 'react';
import type { Conversation, Message, Notification, Presence, User, AIStatus } from '../lib/types';
import { api } from '../lib/api';
import { Avatar, BotAvatar, GroupAvatar } from './Avatar';
import { Icon } from './Icons';
import { relativeTime, timeOf } from '../lib/format';

// ── Conversation details drawer ────────────────────────────────────
export function DetailsDrawer({
  conversation,
  me,
  presence,
  onClose,
  onChanged,
  onRemoved,
  onOpenMembers,
  onError,
}: {
  conversation: Conversation;
  me: User;
  presence: Record<string, Presence>;
  onClose: () => void;
  onChanged: (c: Conversation) => void;
  onRemoved: (conversationId: string) => void;
  onOpenMembers: () => void;
  onError: (message: string) => void;
}) {
  const other = conversation.members.find((m) => m.id !== me.id) ?? me;
  const isBot = conversation.type === 'direct' && other.id === '00000000-0000-7000-8000-000000000001';
  const isAdmin = conversation.role === 'owner' || conversation.role === 'admin';

  async function toggleMute() {
    try {
      const { muted } = await api.mute(conversation.id);
      onChanged({ ...conversation, muted });
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not update');
    }
  }

  async function leave() {
    if (conversation.type === 'direct') {
      onError('Direct conversations can’t be left — but you can mute them.');
      return;
    }
    if (!window.confirm(`Leave “${conversation.name}”? You’ll stop receiving messages from this group.`)) return;
    try {
      await api.leave(conversation.id);
      onRemoved(conversation.id);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not leave group');
    }
  }

  return (
    <aside className="drawer" aria-label="Conversation details">
      <div className="drawer-head">
        <div className="drawer-title"><Icon name="info" size={15} /> Details</div>
        <button className="icon-btn" onClick={onClose} aria-label="Close details"><Icon name="x" size={16} /></button>
      </div>
      <div className="drawer-body">
        <div className="detail-hero">
          {isBot ? <BotAvatar size="lg" /> : conversation.type === 'group'
            ? <GroupAvatar name={conversation.name} color={conversation.avatarColor} size="xl" />
            : <Avatar name={other.displayName} color={other.avatarColor} size="xl" online={presence[other.id]?.online} />}
          <div className="name">{conversation.name}</div>
          <div className="sub">
            {conversation.type === 'group'
              ? `${conversation.members.length} members · created ${relativeTime(conversation.createdAt)}`
              : isBot
                ? 'AI assistant · provider-independent'
                : `@${other.handle} · ${presence[other.id]?.online ? 'online now' : presence[other.id]?.lastSeenAt ? `last seen ${relativeTime(presence[other.id].lastSeenAt)}` : 'offline'}`}
          </div>
          {conversation.type === 'group' && <div style={{ marginTop: 8 }}><RoleBadge role={conversation.role} /></div>}
        </div>

        {conversation.description && conversation.type === 'group' && (
          <div className="drawer-section">
            <h4>About</h4>
            <div style={{ fontSize: 13, color: 'var(--text-1)', lineHeight: 1.6 }}>{conversation.description}</div>
          </div>
        )}

        <div className="drawer-section">
          <h4>Members · {conversation.members.length}</h4>
          {conversation.members.map((m) => {
            const memberPresence = presence[m.id];
            return (
              <div className="member-row" key={m.id}>
                <Avatar name={m.displayName} color={m.avatarColor} size="sm" online={memberPresence?.online} />
                <span className="m-name">{m.displayName}{m.id === me.id ? ' (you)' : ''}</span>
                <MemberRoleTag role={m.role} />
              </div>
            );
          })}
          {conversation.type === 'group' && isAdmin && (
            <button className="btn sm block" style={{ marginTop: 8 }} onClick={onOpenMembers}>
              <Icon name="plus" size={13} /> Add people
            </button>
          )}
        </div>

        <div className="drawer-section">
          <h4>Actions</h4>
          <div className="detail-actions">
            <button className="btn" onClick={() => void toggleMute()}>
              <Icon name={conversation.muted ? 'volume' : 'volumeX'} size={15} />
              {conversation.muted ? 'Unmute notifications' : 'Mute notifications'}
            </button>
            <button className="btn" onClick={() => {
              const lines = conversation.members.map((m) => `${m.displayName} (@${m.handle})`).join('\n');
              void navigator.clipboard?.writeText(lines);
              onError('Member list copied to clipboard');
            }}>
              <Icon name="copy" size={15} /> Copy member list
            </button>
            <button className="btn danger" onClick={() => void leave()}>
              <Icon name="logout" size={15} /> Leave conversation
            </button>
          </div>
        </div>

        <div style={{ fontSize: 11, color: 'var(--text-3)', lineHeight: 1.6, borderTop: '1px solid var(--line)', paddingTop: 12 }}>
          Conversation ID <span style={{ fontFamily: 'var(--mono)' }}>{conversation.id.slice(0, 8)}…</span>
          {conversation.type === 'group' && isAdmin && <div style={{ marginTop: 4 }}>As an admin you can rename the group, manage roles and add members.</div>}
        </div>
      </div>
    </aside>
  );
}

function RoleBadge({ role }: { role: 'owner' | 'admin' | 'member' }) {
  if (role === 'member') return null;
  return <span className={`chip ${role === 'owner' ? 'amber' : 'accent'}`}>{role === 'owner' ? '👑 Owner' : '🛡 Admin'}</span>;
}

function MemberRoleTag({ role }: { role?: 'owner' | 'admin' | 'member' }) {
  if (!role || role === 'member') return null;
  return <span className={`role-tag ${role}`}>{role}</span>;
}

// ── Notifications popover ──────────────────────────────────────────
export function NotificationsPanel({
  onClose,
  onOpenConversation,
}: {
  onClose: () => void;
  onOpenConversation: (conversationId: string) => void;
}) {
  const [items, setItems] = useState<Notification[]>([]);
  const [loading, setLoading] = useState(true);

  async function load() {
    try {
      const res = await api.notifications();
      setItems(res.items);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="drawer" style={{ position: 'fixed', right: 0, top: 0, bottom: 0, zIndex: 70, width: 'min(380px, 92vw)', boxShadow: 'var(--shadow-pop)' }} aria-label="Notifications">
      <div className="drawer-head">
        <div className="drawer-title"><Icon name="bell" size={15} /> Notifications</div>
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            className="btn sm ghost"
            onClick={() => { void api.markNotificationsRead().then(() => setItems((prev) => prev.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })))); }}
          >
            Mark all read
          </button>
          <button className="icon-btn" onClick={onClose} aria-label="Close notifications"><Icon name="x" size={16} /></button>
        </div>
      </div>
      <div className="drawer-body">
        {loading && <div className="palette-empty"><span className="spinner" style={{ margin: '0 auto' }} /></div>}
        {!loading && items.length === 0 && (
          <div className="palette-empty">You’re all caught up. New activity will appear here.</div>
        )}
        {items.map((n) => (
          <button
            key={n.id}
            className="member-row"
            style={{ width: '100%', textAlign: 'left', opacity: n.readAt ? 0.62 : 1 }}
            onClick={() => {
              void api.markNotificationsRead(n.id);
              setItems((prev) => prev.map((x) => (x.id === n.id ? { ...x, readAt: new Date().toISOString() } : x)));
              if (n.conversationId) {
                onOpenConversation(n.conversationId);
                onClose();
              }
            }}
          >
            <span style={{ fontSize: 16 }}>{n.type === 'member_added' ? '👥' : n.type === 'welcome' ? '👋' : '💬'}</span>
            <span className="m-meta" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 1 }}>
              <span className="m-name" style={{ width: '100%' }}>{n.title}</span>
              <span style={{ fontSize: 12, color: 'var(--text-2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }}>{n.body}</span>
            </span>
            <span style={{ fontSize: 10.5, color: 'var(--text-3)', flexShrink: 0 }}>{relativeTime(n.createdAt)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// ── AI assistant panel ─────────────────────────────────────────────
export function AIPanel({
  conversation,
  aiStatus,
  onClose,
  onInsertReply,
  onError,
}: {
  conversation: Conversation;
  aiStatus: AIStatus | null;
  onClose: () => void;
  onInsertReply: (text: string) => void;
  onError: (message: string) => void;
}) {
  const [summary, setSummary] = useState<{ summary: string; provider: string; cached: boolean } | null>(null);
  const [actions, setActions] = useState<{ items: { text: string; owner: string | null }[]; provider: string } | null>(null);
  const [replies, setReplies] = useState<{ suggestions: string[]; provider: string } | null>(null);
  const [translation, setTranslation] = useState<{ translation: string; provider: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [language, setLanguage] = useState('Spanish');

  useEffect(() => {
    setSummary(null); setActions(null); setReplies(null); setTranslation(null);
  }, [conversation.id]);

  async function run(kind: 'summarize' | 'actions' | 'replies' | 'translate') {
    setBusy(kind);
    try {
      if (kind === 'summarize') setSummary(await api.aiSummarize(conversation.id));
      if (kind === 'actions') setActions(await api.aiActionItems(conversation.id));
      if (kind === 'replies') setReplies(await api.aiSuggestReplies(conversation.id));
      if (kind === 'translate') setTranslation(await api.aiTranslate(conversation.id, language));
    } catch (err) {
      onError(err instanceof Error ? err.message : 'The assistant is unavailable right now');
    } finally {
      setBusy(null);
    }
  }

  return (
    <aside className="drawer" aria-label="AI assistant">
      <div className="drawer-head">
        <div className="drawer-title"><Icon name="sparkles" size={15} style={{ color: 'var(--accent)' }} /> Aria · AI Assistant</div>
        <button className="icon-btn" onClick={onClose} aria-label="Close AI panel"><Icon name="x" size={16} /></button>
      </div>
      <div className="drawer-body">
        <div style={{ fontSize: 12, color: 'var(--text-2)', lineHeight: 1.6, marginBottom: 14 }}>
          Reads only this conversation, only as you. Nothing leaves the server except the transcript of this thread, sent
          to the configured provider.
        </div>

        {/* summary */}
        <div className="ai-card">
          <div className="ai-card-head">
            <span className="ai-card-title"><Icon name="list" size={13} /> Summary</span>
            <button className="btn sm" onClick={() => void run('summarize')} disabled={busy !== null}>
              {busy === 'summarize' ? <span className="spinner" /> : summary ? <Icon name="refresh" size={12} /> : <Icon name="sparkles" size={12} />}
              {summary ? 'Refresh' : 'Summarize'}
            </button>
          </div>
          {summary ? (
            <>
              <div className="ai-body">{summary.summary}</div>
              <div className="ai-provider-note">
                <Icon name={summary.cached ? 'database' : 'zap'} size={11} />
                {summary.cached ? 'served from cache' : summary.provider}
              </div>
            </>
          ) : (
            <div className="ai-empty">Summarize what was said, decided and left open.</div>
          )}
        </div>

        {/* actions */}
        <div className="ai-card">
          <div className="ai-card-head">
            <span className="ai-card-title"><Icon name="checkCheck" size={13} /> Action items</span>
            <button className="btn sm" onClick={() => void run('actions')} disabled={busy !== null}>
              {busy === 'actions' ? <span className="spinner" /> : <Icon name="zap" size={12} />} Extract
            </button>
          </div>
          {actions ? (
            actions.items.length === 0 ? (
              <div className="ai-empty">No clear commitments found in this thread.</div>
            ) : (
              <div className="ai-body">
                {actions.items.map((item, i) => (
                  <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginBottom: 6 }}>
                    <span className="checkbox" style={{ marginTop: 2, width: 15, height: 15, borderRadius: 5 }} />
                    <span>{item.text}{item.owner ? <span style={{ color: 'var(--accent)' }}> — {item.owner}</span> : null}</span>
                  </div>
                ))}
              </div>
            )
          ) : (
            <div className="ai-empty">Pull out commitments, owners and deadlines.</div>
          )}
        </div>

        {/* suggestions */}
        <div className="ai-card">
          <div className="ai-card-head">
            <span className="ai-card-title"><Icon name="message" size={13} /> Suggested replies</span>
            <button className="btn sm" onClick={() => void run('replies')} disabled={busy !== null}>
              {busy === 'replies' ? <span className="spinner" /> : <Icon name="sparkles" size={12} />} Suggest
            </button>
          </div>
          {replies ? (
            replies.suggestions.length === 0 ? (
              <div className="ai-empty">Not enough context to suggest a reply.</div>
            ) : (
              replies.suggestions.map((s, i) => (
                <button key={i} className="ai-suggestion" onClick={() => onInsertReply(s)}>
                  <span>{s}</span>
                  <span className="use">use →</span>
                </button>
              ))
            )
          ) : (
            <div className="ai-empty">Draft a reply based on the recent messages.</div>
          )}
        </div>

        {/* translation */}
        <div className="ai-card">
          <div className="ai-card-head">
            <span className="ai-card-title"><Icon name="languages" size={13} /> Translate</span>
            <div style={{ display: 'flex', gap: 4 }}>
              <select className="select" style={{ padding: '4px 8px', fontSize: 12, width: 'auto' }} value={language} onChange={(e) => setLanguage(e.target.value)}>
                {['Spanish', 'French', 'German', 'Hindi', 'Bengali', 'Japanese', 'Mandarin', 'Arabic', 'Portuguese'].map((l) => (
                  <option key={l} value={l}>{l}</option>
                ))}
              </select>
              <button className="btn sm" onClick={() => void run('translate')} disabled={busy !== null}>
                {busy === 'translate' ? <span className="spinner" /> : <Icon name="globe" size={12} />} Go
              </button>
            </div>
          </div>
          {translation ? (
            <div className="ai-body" style={{ maxHeight: 220, overflowY: 'auto' }}>{translation.translation}</div>
          ) : (
            <div className="ai-empty">Translate the recent messages into another language.</div>
          )}
        </div>

        <div className="ai-provider-note" style={{ marginTop: 8 }}>
          <Icon name="shield" size={11} />
          {aiStatus
            ? aiStatus.provider === 'heuristic-local'
              ? 'Local heuristic provider (no API key configured) — AI never blocks chat'
              : `Provider: ${aiStatus.provider} · ${aiStatus.model}`
            : 'Checking provider…'}
        </div>
      </div>
    </aside>
  );
}

// ── search-in-conversation overlay ─────────────────────────────────
export function InChatSearch({
  conversation,
  onClose,
  onJump,
}: {
  conversation: Conversation;
  onClose: () => void;
  onJump: (messageId: string) => void;
}) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<import('../lib/types').SearchHit[]>([]);

  useEffect(() => {
    if (q.trim().length < 2) { setResults([]); return; }
    const t = setTimeout(() => {
      api.search(q, conversation.id).then(setResults).catch(() => setResults([]));
    }, 200);
    return () => clearTimeout(t);
  }, [q, conversation.id]);

  return (
    <div style={{ position: 'absolute', top: 'calc(var(--header-h) + 8px)', right: 16, zIndex: 40, width: 'min(430px, calc(100vw - 32px))' }}>
      <div style={{ background: 'var(--bg-2)', border: '1px solid var(--line-strong)', borderRadius: 14, boxShadow: 'var(--shadow-pop)', overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', borderBottom: '1px solid var(--line)' }}>
          <Icon name="search" size={15} style={{ color: 'var(--text-3)' }} />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search in ${conversation.name}…`}
            style={{ flex: 1, background: 'none', border: 'none', outline: 'none', fontSize: 13.5 }}
            onKeyDown={(e) => e.key === 'Escape' && onClose()} />
          <button className="icon-btn" onClick={onClose} aria-label="Close search"><Icon name="x" size={14} /></button>
        </div>
        <div style={{ maxHeight: 320, overflowY: 'auto', padding: 6 }}>
          {q.trim().length >= 2 && results.length === 0 && <div className="palette-empty">No matches.</div>}
          {results.map((r) => (
            <button key={r.messageId} className="palette-item" onClick={() => onJump(r.messageId)}>
              <Avatar name={r.senderName} color="var(--accent-strong)" size="xs" />
              <span className="p-main">
                <span className="p-title" style={{ display: 'block', fontWeight: 500, fontSize: 12.5 }}>{r.snippet.replace(/[⟪⟫]/g, '')}</span>
                <span className="p-sub" style={{ display: 'block' }}>{r.senderName} · {timeOf(r.createdAt)}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
