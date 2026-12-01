import { useMemo, useState } from 'react';
import type { Conversation, Presence, User } from '../lib/types';
import { Avatar, BotAvatar, GroupAvatar } from './Avatar';
import { Icon, LogoMark } from './Icons';
import { listTime } from '../lib/format';

export type FilterKind = 'all' | 'unread' | 'groups' | 'direct';

export function Sidebar({
  me,
  conversations,
  activeId,
  presence,
  typingByConv,
  filter,
  onFilter,
  onSelect,
  onCompose,
  onNewGroup,
  onOpenPalette,
  onOpenSettings,
  onOpenNotifications,
  unreadNotifications,
  connected,
  mobileOpen,
}: {
  me: User;
  conversations: Conversation[];
  activeId: string | null;
  presence: Record<string, Presence>;
  typingByConv: Record<string, string[]>;
  filter: FilterKind;
  onFilter: (f: FilterKind) => void;
  onSelect: (id: string) => void;
  onCompose: () => void;
  onNewGroup: () => void;
  onOpenPalette: () => void;
  onOpenSettings: () => void;
  onOpenNotifications: () => void;
  unreadNotifications: number;
  connected: boolean;
  mobileOpen: boolean;
}) {
  const [localQuery, setLocalQuery] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);

  const filtered = useMemo(() => {
    const q = localQuery.trim().toLowerCase();
    return conversations
      .filter((c) => {
        if (filter === 'unread' && c.unreadCount === 0) return false;
        if (filter === 'groups' && c.type !== 'group') return false;
        if (filter === 'direct' && c.type !== 'direct') return false;
        if (!q) return true;
        return (
          c.name.toLowerCase().includes(q) ||
          c.members.some((m) => m.displayName.toLowerCase().includes(q)) ||
          (c.lastMessage?.body ?? '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const at = a.lastMessageAt ?? a.createdAt;
        const bt = b.lastMessageAt ?? b.createdAt;
        return bt.localeCompare(at);
      });
  }, [conversations, filter, localQuery]);

  const totalUnread = conversations.reduce((n, c) => n + (c.muted ? 0 : c.unreadCount), 0);

  const otherOf = (c: Conversation) => c.members.find((m) => m.id !== me.id) ?? me;
  const isBotConv = (c: Conversation) => c.type === 'direct' && otherOf(c).id === '00000000-0000-7000-8000-000000000001';

  return (
    <aside className={`sidebar ${mobileOpen ? '' : 'hidden-mobile'}`}>
      <div className="sidebar-head">
        <div className="brand-row">
          <div className="brand">
            <LogoMark />
            <span>
              Chat Platform
              <small>{totalUnread > 0 ? `${totalUnread} unread message${totalUnread === 1 ? '' : 's'}` : 'All caught up'}</small>
            </span>
          </div>
          <div style={{ display: 'flex', gap: 2 }}>
            <button className="icon-btn" onClick={onOpenNotifications} aria-label="Notifications" style={{ position: 'relative' }}>
              <Icon name="bell" size={18} />
              {unreadNotifications > 0 && (
                <span style={{
                  position: 'absolute', top: 4, right: 4, minWidth: 15, height: 15, borderRadius: 999,
                  background: 'var(--rose)', color: 'white', fontSize: 9.5, fontWeight: 700,
                  display: 'grid', placeItems: 'center', padding: '0 4px', border: '2px solid var(--bg-1)',
                }}>
                  {unreadNotifications > 9 ? '9+' : unreadNotifications}
                </span>
              )}
            </button>
            <div style={{ position: 'relative' }}>
              <button className="icon-btn" onClick={() => setMenuOpen((v) => !v)} aria-label="New conversation" aria-expanded={menuOpen}>
                <Icon name="plus" size={18} />
              </button>
              {menuOpen && (
                <>
                  <div style={{ position: 'fixed', inset: 0, zIndex: 40 }} onClick={() => setMenuOpen(false)} />
                  <div style={{
                    position: 'absolute', right: 0, top: 40, zIndex: 41, width: 220,
                    background: 'var(--bg-3)', border: '1px solid var(--line-strong)', borderRadius: 12,
                    boxShadow: 'var(--shadow-pop)', padding: 6, animation: 'modal-in 0.12s ease-out',
                  }}>
                    <MenuItem icon="message" label="New direct message" onClick={() => { setMenuOpen(false); onCompose(); }} />
                    <MenuItem icon="users" label="New group" onClick={() => { setMenuOpen(false); onNewGroup(); }} />
                    <div style={{ height: 1, background: 'var(--line)', margin: '5px 6px' }} />
                    <MenuItem icon="search" label="Search everything" kbd="⌘K" onClick={() => { setMenuOpen(false); onOpenPalette(); }} />
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {!connected && (
          <div className="conn-banner offline" style={{ margin: '0 0 10px' }}>
            <span className="pulse" /> Reconnecting — messages will sync automatically
          </div>
        )}

        <div className="search-box">
          <Icon name="search" size={15} />
          <input
            value={localQuery}
            onChange={(e) => setLocalQuery(e.target.value)}
            placeholder="Filter conversations…"
            aria-label="Filter conversations"
          />
          {!localQuery && <span className="kbd-hint"><kbd>⌘K</kbd></span>}
        </div>
      </div>

      <div className="filters">
        {(['all', 'unread', 'direct', 'groups'] as FilterKind[]).map((f) => (
          <button key={f} className={`filter-pill ${filter === f ? 'active' : ''}`} onClick={() => onFilter(f)}>
            {f === 'all' ? 'All' : f === 'unread' ? 'Unread' : f === 'direct' ? 'Direct' : 'Groups'}
          </button>
        ))}
      </div>

      <div className="conv-list">
        {filtered.length === 0 && (
          <div style={{ padding: '40px 20px', textAlign: 'center', color: 'var(--text-3)', fontSize: 13, lineHeight: 1.6 }}>
            {localQuery ? 'No conversations match that filter.' : 'No conversations yet — start one with the + button.'}
          </div>
        )}
        {filtered.map((c) => {
          const other = otherOf(c);
          const isBot = isBotConv(c);
          const typingNames = (typingByConv[c.id] ?? [])
            .map((id) => c.members.find((m) => m.id === id)?.displayName ?? 'Someone');
          const preview = typingNames.length > 0
            ? `${typingNames[0]} is typing…`
            : c.lastMessage
              ? `${c.lastMessage.senderId === me.id ? 'You: ' : c.type === 'group' ? `${c.lastMessage.senderName.split(' ')[0]}: ` : ''}${c.lastMessage.body}`
              : 'No messages yet';
          const online = c.type === 'direct' ? presence[other.id]?.online ?? false : undefined;

          return (
            <button
              key={c.id}
              className={`conv-item ${activeId === c.id ? 'active' : ''}`}
              onClick={() => onSelect(c.id)}
              aria-current={activeId === c.id}
            >
              {isBot ? (
                <BotAvatar />
              ) : c.type === 'group' ? (
                <GroupAvatar name={c.name} color={c.avatarColor} />
              ) : (
                <Avatar name={other.displayName} color={other.avatarColor} online={online} />
              )}
              <div className="conv-main">
                <div className="conv-top">
                  <span className="conv-name">
                    {c.type === 'group' && <Icon name="hash" size={13} style={{ opacity: 0.5 }} />}
                    {c.name}
                    {isBot && <span className="bot-badge" title="AI assistant"><Icon name="sparkles" size={12} /></span>}
                  </span>
                  <span className="conv-time">{listTime(c.lastMessageAt)}</span>
                </div>
                <div className="conv-preview">
                  <span className={`conv-preview-text ${typingNames.length ? 'typing' : ''}`}>{preview}</span>
                  {c.muted && <Icon name="volumeX" size={13} className="muted-glyph" />}
                  {c.unreadCount > 0 && (
                    <span className="unread-badge">{c.unreadCount > 99 ? '99+' : c.unreadCount}</span>
                  )}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      <div className="sidebar-foot">
        <div className="me-row">
          <button className="me-row" style={{ padding: 0, flex: 1 }} onClick={onOpenSettings} aria-label="Open your profile">
            <Avatar name={me.displayName} color={me.avatarColor} />
            <span className="me-meta">
              <span className="me-name" style={{ display: 'block' }}>{me.displayName}</span>
              <span className="me-status">
                <span className="dot" /> {connected ? 'Online' : 'Offline'} · {me.handle ? `@${me.handle}` : 'you'}
              </span>
            </span>
          </button>
          <button className="icon-btn" onClick={onOpenSettings} aria-label="Settings" title="Profile & settings">
            <Icon name="sliders" size={17} />
          </button>
        </div>
      </div>
    </aside>
  );
}

function MenuItem({ icon, label, kbd, onClick }: { icon: 'message' | 'users' | 'search'; label: string; kbd?: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      style={{ display: 'flex', alignItems: 'center', gap: 9, width: '100%', padding: '8px 10px', borderRadius: 8, fontSize: 13, textAlign: 'left' }}
      onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--bg-4)')}
      onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
    >
      <Icon name={icon} size={15} style={{ color: 'var(--text-2)' }} />
      <span style={{ flex: 1 }}>{label}</span>
      {kbd && <kbd>{kbd}</kbd>}
    </button>
  );
}
