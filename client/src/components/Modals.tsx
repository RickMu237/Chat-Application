import { useEffect, useMemo, useRef, useState } from 'react';
import type { Conversation, Message, SearchHit, User } from '../lib/types';
import { api } from '../lib/api';
import { Avatar } from './Avatar';
import { Icon } from './Icons';
import { relativeTime, timeOf } from '../lib/format';

export function Modal({
  title,
  subtitle,
  onClose,
  children,
  footer,
  wide,
  icon,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  wide?: boolean;
  icon?: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && onClose()} role="dialog" aria-modal="true" aria-label={title}>
      <div className={`modal ${wide ? 'wide' : ''}`}>
        <div className="modal-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {icon}
            <div>
              <div className="modal-title">{title}</div>
              {subtitle && <div className="modal-sub">{subtitle}</div>}
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close dialog">
            <Icon name="x" size={17} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

/** Directory + multi-select used for DMs and group creation. */
export function PeoplePicker({
  mode,
  me,
  conversations,
  onClose,
  onCreated,
  onError,
}: {
  mode: 'dm' | 'group';
  me: User;
  conversations: Conversation[];
  onClose: () => void;
  onCreated: (c: Conversation) => void;
  onError: (msg: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [people, setPeople] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<User[]>([]);
  const [groupName, setGroupName] = useState('');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    api
      .suggestions()
      .then(setPeople)
      .catch(() => setPeople([]))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (query.trim().length < 1) return;
    const t = setTimeout(() => {
      api.searchUsers(query).then(setPeople).catch(() => undefined);
    }, 180);
    return () => clearTimeout(t);
  }, [query]);

  const dmNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of conversations) {
      if (c.type !== 'direct') continue;
      const other = c.members.find((m) => m.id !== me.id);
      if (other) map.set(other.id, c.id);
    }
    return map;
  }, [conversations, me.id]);

  async function select(person: User) {
    if (mode === 'dm') {
      setBusy(true);
      try {
        onCreated(await api.createDirect(person.id));
      } catch (err) {
        onError(err instanceof Error ? err.message : 'Could not start conversation');
      } finally {
        setBusy(false);
      }
      return;
    }
    setSelected((prev) => (prev.some((p) => p.id === person.id) ? prev.filter((p) => p.id !== person.id) : [...prev, person]));
  }

  async function createGroup() {
    if (!groupName.trim() || selected.length === 0) return;
    setBusy(true);
    try {
      onCreated(await api.createGroup({ name: groupName.trim(), memberIds: selected.map((s) => s.id) }));
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not create group');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={mode === 'dm' ? 'New direct message' : 'New group'}
      subtitle={mode === 'dm' ? 'Pick a teammate — or Aria, the AI assistant' : 'Name it and choose members'}
      onClose={onClose}
      wide
      footer={
        mode === 'group' ? (
          <>
            <button className="btn ghost" onClick={onClose}>Cancel</button>
            <button className="btn primary" disabled={!groupName.trim() || selected.length === 0 || busy} onClick={() => void createGroup()}>
              {busy ? <span className="spinner" /> : <Icon name="users" size={15} />}
              Create group {selected.length > 0 ? `(${selected.length + 1})` : ''}
            </button>
          </>
        ) : undefined
      }
    >
      {mode === 'group' && (
        <div className="field">
          <label className="label" htmlFor="group-name">Group name</label>
          <input id="group-name" className="input" value={groupName} maxLength={80} placeholder="e.g. Release Crew"
            onChange={(e) => setGroupName(e.target.value)} />
        </div>
      )}
      {mode === 'group' && selected.length > 0 && (
        <div className="selected-chips" style={{ marginBottom: 12 }}>
          {selected.map((p) => (
            <span className="chip accent" key={p.id}>
              {p.displayName}
              <button onClick={() => select(p)} aria-label={`Remove ${p.displayName}`}><Icon name="x" size={11} /></button>
            </span>
          ))}
        </div>
      )}
      <div className="search-box" style={{ marginBottom: 8 }}>
        <Icon name="search" size={15} />
        <input ref={inputRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name, email or @handle…" />
      </div>
      <div className="picker-list">
        {loading && <div className="palette-empty"><span className="spinner" style={{ margin: '0 auto' }} /></div>}
        {!loading && people.length === 0 && <div className="palette-empty">No people found.</div>}
        {people.map((p) => {
          const existingConv = dmNames.get(p.id);
          const isBot = p.id === '00000000-0000-7000-8000-000000000001';
          const isSelected = selected.some((s) => s.id === p.id);
          return (
            <button key={p.id} className="picker-row" onClick={() => void select(p)} disabled={busy}>
              <Avatar name={p.displayName} color={p.avatarColor} online={p.online} />
              <span className="p-meta">
                <span className="p-name" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {p.displayName}
                  {isBot && <span className="ai-tag"><Icon name="sparkles" size={9} /> AI</span>}
                </span>
                <span className="p-handle">@{p.handle}{p.online ? ' · online' : p.lastSeenAt ? ` · ${relativeTime(p.lastSeenAt)}` : ''}</span>
              </span>
              {mode === 'dm' ? (
                existingConv ? <span className="chip">Open chat</span> : <Icon name="chevronRight" size={16} />
              ) : (
                <span className={`checkbox ${isSelected ? 'checked' : ''}`}>{isSelected && <Icon name="check" size={12} />}</span>
              )}
            </button>
          );
        })}
      </div>
    </Modal>
  );
}

/** ⌘K palette: conversations, people, messages. */
export function CommandPalette({
  me,
  conversations,
  onClose,
  onOpenConversation,
  onOpenMessage,
  onStartDM,
}: {
  me: User;
  conversations: Conversation[];
  onClose: () => void;
  onOpenConversation: (id: string) => void;
  onOpenMessage: (conversationId: string, messageId: string) => void;
  onStartDM: (userId: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [people, setPeople] = useState<User[]>([]);
  const [searching, setSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setHits([]);
      setPeople([]);
      return;
    }
    setSearching(true);
    const t = setTimeout(() => {
      Promise.all([api.search(q).catch(() => []), api.searchUsers(q).catch(() => [])])
        .then(([messages, users]) => {
          setHits(messages);
          setPeople(users.slice(0, 5));
        })
        .finally(() => setSearching(false));
    }, 200);
    return () => clearTimeout(t);
  }, [query]);

  const convMatches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return conversations
      .filter((c) => !q || c.name.toLowerCase().includes(q) || c.members.some((m) => m.displayName.toLowerCase().includes(q)))
      .slice(0, q ? 6 : 8);
  }, [conversations, query]);

  const showMessageResults = query.trim().length >= 2;

  return (
    <div className="overlay palette-shell" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search">
        <div className="palette-input-row">
          <Icon name="search" size={18} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search messages, people and conversations…"
            onKeyDown={(e) => e.key === 'Escape' && onClose()}
          />
          {searching && <span className="spinner" />}
          <kbd>esc</kbd>
        </div>
        <div className="palette-results">
          {!showMessageResults && (
            <>
              <div className="palette-section">Conversations</div>
              {convMatches.length === 0 && <div className="palette-empty">No conversations yet.</div>}
              {convMatches.map((c) => {
                const other = c.members.find((m) => m.id !== me.id);
                return (
                  <button key={c.id} className="palette-item" onClick={() => { onOpenConversation(c.id); onClose(); }}>
                    <Avatar name={c.name} color={c.avatarColor} size="sm" />
                    <span className="p-main">
                      <span className="p-title" style={{ display: 'block' }}>{c.name}</span>
                      <span className="p-sub" style={{ display: 'block' }}>
                        {c.type === 'group' ? `${c.members.length} members` : `@${other?.handle ?? 'direct'}`} · {c.lastMessage?.body ?? 'No messages'}
                      </span>
                    </span>
                    <span className="p-arrow">↵</span>
                  </button>
                );
              })}
            </>
          )}

          {showMessageResults && (
            <>
              <div className="palette-section">Messages{searching ? ' · searching…' : hits.length ? '' : ' · no matches'}</div>
              {hits.map((h) => (
                <button key={h.messageId} className="palette-item" onClick={() => { onOpenMessage(h.conversationId, h.messageId); onClose(); }}>
                  <Avatar name={h.senderName} color="var(--accent-strong)" size="sm" />
                  <span className="p-main">
                    <span className="p-title" style={{ display: 'block' }}>
                      <HighlightedSnippet text={h.snippet} />
                    </span>
                    <span className="p-sub" style={{ display: 'block' }}>
                      {h.conversationName} · {h.senderName}
                    </span>
                  </span>
                  <span className="p-arrow">{timeOf(h.createdAt)}</span>
                </button>
              ))}
              {people.length > 0 && <div className="palette-section">People</div>}
              {people.map((p) => (
                <button key={p.id} className="palette-item" onClick={() => { onStartDM(p.id); onClose(); }}>
                  <Avatar name={p.displayName} color={p.avatarColor} size="sm" online={p.online} />
                  <span className="p-main">
                    <span className="p-title" style={{ display: 'block' }}>{p.displayName}</span>
                    <span className="p-sub" style={{ display: 'block' }}>@{p.handle} · start a direct message</span>
                  </span>
                  <span className="p-arrow">↵</span>
                </button>
              ))}
            </>
          )}
        </div>
        <div className="palette-foot">
          <span><kbd>↵</kbd> open</span>
          <span><kbd>esc</kbd> close</span>
          <span style={{ marginLeft: 'auto' }}>Permission-aware full-text search</span>
        </div>
      </div>
    </div>
  );
}

function HighlightedSnippet({ text }: { text: string }) {
  const parts = text.split(/(⟪|⟫)/);
  let open = false;
  return (
    <>
      {parts.map((p, i) => {
        if (p === '⟪') { open = true; return null; }
        if (p === '⟫') { open = false; return null; }
        return open ? <mark key={i} style={{ background: 'var(--accent-soft)', color: '#c7cdff', borderRadius: 3, padding: '0 2px' }}>{p}</mark> : <span key={i}>{p}</span>;
      })}
    </>
  );
}

export function ProfileModal({ me, onClose, onSave, onLogout }: {
  me: User;
  onClose: () => void;
  onSave: (input: { displayName: string; bio: string; avatarColor: string }) => Promise<void>;
  onLogout: () => void;
}) {
  const [displayName, setDisplayName] = useState(me.displayName);
  const [bio, setBio] = useState(me.bio);
  const [color, setColor] = useState(me.avatarColor);
  const [busy, setBusy] = useState(false);
  const COLORS = ['#6366f1', '#8b5cf6', '#ec4899', '#f43f5e', '#f59e0b', '#10b981', '#06b6d4', '#3b82f6', '#a855f7', '#14b8a6'];

  return (
    <Modal
      title="Your profile"
      onClose={onClose}
      footer={
        <>
          <button className="btn danger left" onClick={onLogout}><Icon name="logout" size={14} /> Sign out</button>
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || displayName.trim().length < 2} onClick={async () => {
            setBusy(true);
            try { await onSave({ displayName: displayName.trim(), bio, avatarColor: color }); onClose(); } finally { setBusy(false); }
          }}>
            {busy ? <span className="spinner" /> : <Icon name="check" size={14} />} Save
          </button>
        </>
      }
    >
      <div className="profile-hero">
        <Avatar name={displayName || me.displayName} color={color} size="xl" />
        <div>
          <div style={{ fontWeight: 700, fontSize: 15 }}>{displayName || me.displayName}</div>
          <div style={{ color: 'var(--text-3)', fontSize: 12.5 }}>@{me.handle} · {me.email}</div>
        </div>
      </div>
      <div className="field">
        <label className="label" htmlFor="pn">Display name</label>
        <input id="pn" className="input" value={displayName} maxLength={60} onChange={(e) => setDisplayName(e.target.value)} />
      </div>
      <div className="field">
        <label className="label" htmlFor="pb">Bio</label>
        <textarea id="pb" className="textarea" rows={3} value={bio} maxLength={280} onChange={(e) => setBio(e.target.value)} placeholder="A line about you" />
        <div className="hint">{bio.length}/280</div>
      </div>
      <div className="field">
        <label className="label">Avatar color</label>
        <div className="color-swatches">
          {COLORS.map((c) => (
            <button key={c} className={`swatch ${color === c ? 'selected' : ''}`} style={{ background: c }} onClick={() => setColor(c)} aria-label={`Choose color ${c}`} />
          ))}
        </div>
      </div>
    </Modal>
  );
}

export function MessageInfoModal({ message, onClose }: { message: Message; onClose: () => void }) {
  const [data, setData] = useState<{ delivered: { id: string; displayName: string }[]; read: { id: string; displayName: string }[] } | null>(null);
  useEffect(() => {
    api.receipts(message.id).then(setData).catch(() => setData({ delivered: [], read: [] }));
  }, [message.id]);

  return (
    <Modal title="Message info" subtitle={`Sent ${new Date(message.createdAt).toLocaleString()}`} onClose={onClose}>
      <div className="drawer-section">
        <h4>Read by ({data?.read.length ?? 0})</h4>
        {(data?.read ?? []).map((u) => (
          <div className="member-row" key={u.id}>
            <Avatar name={u.displayName} color="#6366f1" size="sm" />
            <span className="m-name">{u.displayName}</span>
          </div>
        ))}
        {data && data.read.length === 0 && <div style={{ fontSize: 12.5, color: 'var(--text-3)' }}>No one yet.</div>}
      </div>
      <div className="drawer-section">
        <h4>Delivered to ({data?.delivered.length ?? 0})</h4>
        {(data?.delivered ?? []).map((u) => (
          <div className="member-row" key={u.id}>
            <Avatar name={u.displayName} color="#8b5cf6" size="sm" />
            <span className="m-name">{u.displayName}</span>
          </div>
        ))}
        {data && data.delivered.length === 0 && <div style={{ fontSize: 12.5, color: 'var(--text-3)' }}>No one yet.</div>}
      </div>
      <div style={{ fontSize: 11.5, color: 'var(--text-3)', lineHeight: 1.6, borderTop: '1px solid var(--line)', paddingTop: 12 }}>
        Receipts are recorded per member on delivery and read events. Status updates arrive in real time.
      </div>
    </Modal>
  );
}

export function Lightbox({ url, name, onClose }: { url: string; name: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="lightbox" onClick={onClose}>
      <button className="close" aria-label="Close image"><Icon name="x" size={24} /></button>
      <img src={url} alt={name} onClick={(e) => e.stopPropagation()} />
    </div>
  );
}
