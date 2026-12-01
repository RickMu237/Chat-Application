import { useEffect, useRef, useState } from 'react';
import type { Conversation, Presence, User } from '../lib/types';
import { Avatar, BotAvatar, GroupAvatar } from './Avatar';
import { Icon } from './Icons';
import { relativeTime } from '../lib/format';

export function ChatHeader({
  conversation,
  me,
  presence,
  typingNames,
  aiOpen,
  detailsOpen,
  onToggleAI,
  onToggleDetails,
  onBack,
  onSearchInChat,
  onExport,
}: {
  conversation: Conversation;
  me: User;
  presence: Record<string, Presence>;
  typingNames: string[];
  aiOpen: boolean;
  detailsOpen: boolean;
  onToggleAI: () => void;
  onToggleDetails: () => void;
  onBack: () => void;
  onSearchInChat: () => void;
  onExport: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [menuOpen]);

  const other = conversation.members.find((m) => m.id !== me.id) ?? me;
  const isBot = conversation.type === 'direct' && other.id === '00000000-0000-7000-8000-000000000001';
  const online = isBot ? true : conversation.type === 'direct' ? presence[other.id]?.online ?? false : undefined;
  const lastSeen = conversation.type === 'direct' ? presence[other.id]?.lastSeenAt ?? null : null;

  const subtitle = typingNames.length
    ? `${typingNames.slice(0, 2).join(', ')} ${typingNames.length === 1 ? 'is' : 'are'} typing…`
    : conversation.type === 'group'
      ? `${conversation.members.length} members${conversation.description ? ` · ${conversation.description}` : ''}`
      : isBot
        ? 'AI assistant · summaries, actions, replies'
        : online
          ? 'Online'
          : lastSeen
            ? `Last seen ${relativeTime(lastSeen)}`
            : `@${other.handle}`;

  return (
    <header className="chat-head">
      <button className="icon-btn mobile-only" onClick={onBack} aria-label="Back to conversations">
        <Icon name="arrowLeft" size={18} />
      </button>
      <button onClick={onToggleDetails} style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, textAlign: 'left' }} aria-label="Conversation details">
        {isBot ? (
          <BotAvatar />
        ) : conversation.type === 'group' ? (
          <GroupAvatar name={conversation.name} color={conversation.avatarColor} />
        ) : (
          <Avatar name={other.displayName} color={other.avatarColor} online={online} />
        )}
        <div className="head-meta">
          <div className="head-name">
            {conversation.type === 'group' && <Icon name="hash" size={15} style={{ opacity: 0.45 }} />}
            {conversation.name}
            {isBot && <span className="ai-tag"><Icon name="sparkles" size={10} /> AI</span>}
          </div>
          <div className="head-sub">
            {typingNames.length > 0 ? (
              <>
                <span className="typing-dots"><span /><span /><span /></span>
                <span style={{ color: 'var(--accent)' }}>{subtitle}</span>
              </>
            ) : (
              <>
                {online && <span className="online">●</span>}
                <span>{subtitle}</span>
              </>
            )}
          </div>
        </div>
      </button>
      <div className="actions">
        <button className="icon-btn" onClick={onSearchInChat} title="Search in conversation (⌘F)" aria-label="Search in conversation">
          <Icon name="search" size={17} />
        </button>
        <button className={`icon-btn ${aiOpen ? 'active' : ''}`} onClick={onToggleAI} title="AI assistant" aria-label="Toggle AI assistant">
          <Icon name="sparkles" size={17} />
        </button>
        <button className={`icon-btn desktop-only ${detailsOpen ? 'active' : ''}`} onClick={onToggleDetails} title="Conversation details" aria-label="Toggle details">
          <Icon name="info" size={17} />
        </button>
        <div ref={menuRef} style={{ position: 'relative' }}>
          <button className="icon-btn" onClick={() => setMenuOpen((v) => !v)} aria-label="More options">
            <Icon name="more" size={17} />
          </button>
          {menuOpen && (
            <div className="menu-pop" style={{
              position: 'absolute', right: 0, top: 40, zIndex: 30, width: 230,
              background: 'var(--bg-3)', border: '1px solid var(--line-strong)', borderRadius: 12,
              boxShadow: 'var(--shadow-pop)', padding: 6,
            }}>
              <MenuRow icon="info" label="Conversation details" onClick={() => { setMenuOpen(false); onToggleDetails(); }} />
              <MenuRow icon="search" label="Search in conversation" onClick={() => { setMenuOpen(false); onSearchInChat(); }} />
              <MenuRow icon="download" label="Export transcript (.md)" onClick={() => { setMenuOpen(false); onExport(); }} />
              <MenuRow icon="refresh" label="Reload messages" onClick={() => { setMenuOpen(false); window.dispatchEvent(new CustomEvent('chat:reload')); }} />
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

function MenuRow({ icon, label, onClick }: { icon: 'info' | 'search' | 'download' | 'refresh'; label: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      style={{ display: 'flex', alignItems: 'center', gap: 9, width: '100%', padding: '8px 10px', borderRadius: 8, fontSize: 13, textAlign: 'left' }}
      onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--bg-4)')}
      onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
    >
      <Icon name={icon} size={15} />
      {label}
    </button>
  );
}
