import { useEffect, useState } from 'react';
import type { Conversation, User } from '../lib/types';
import { api } from '../lib/api';
import { Avatar } from './Avatar';
import { Icon } from './Icons';
import { Modal } from './Modals';

/** Group admin: add people, promote/demote, remove. */
export function AddMembersModal({
  conversation,
  me,
  onClose,
  onChanged,
  onError,
}: {
  conversation: Conversation;
  me: User;
  onClose: () => void;
  onChanged: (c: Conversation) => void;
  onError: (msg: string) => void;
}) {
  const [people, setPeople] = useState<User[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.suggestions().then((users) => {
      const existing = new Set(conversation.members.map((m) => m.id));
      setPeople(users.filter((u) => !existing.has(u.id)));
    }).catch(() => setPeople([]));
  }, [conversation.members]);

  async function add() {
    if (selected.length === 0) return;
    setBusy(true);
    try {
      const { conversation: updated } = await api.addMembers(conversation.id, selected);
      onChanged(updated);
      setSelected([]);
      onClose();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not add members');
    } finally {
      setBusy(false);
    }
  }

  async function setRole(userId: string, role: 'admin' | 'member') {
    try {
      await api.setRole(conversation.id, userId, role);
      const fresh = await api.conversation(conversation.id);
      onChanged(fresh);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not change role');
    }
  }

  async function remove(userId: string) {
    try {
      await api.removeMember(conversation.id, userId);
      const fresh = await api.conversation(conversation.id);
      onChanged(fresh);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not remove member');
    }
  }

  return (
    <Modal
      title="Manage members"
      subtitle={conversation.name}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>Done</button>
          <button className="btn primary" disabled={selected.length === 0 || busy} onClick={() => void add()}>
            {busy ? <span className="spinner" /> : <Icon name="plus" size={14} />} Add {selected.length || ''}
          </button>
        </>
      }
    >
      <div className="drawer-section">
        <h4>In this group ({conversation.members.length})</h4>
        {conversation.members.map((m) => {
          const isMe = m.id === me.id;
          return (
            <div className="member-row" key={m.id}>
              <Avatar name={m.displayName} color={m.avatarColor} size="sm" />
              <span className="m-name">{m.displayName}{isMe ? ' (you)' : ''}</span>
              {!isMe && conversation.role === 'owner' && (
                <div style={{ display: 'flex', gap: 4 }}>
                  <button className="btn sm ghost" title="Toggle admin" onClick={() => void setRole(m.id, 'admin')}>Make admin</button>
                  <button className="btn sm ghost" title="Demote" onClick={() => void setRole(m.id, 'member')}>Member</button>
                  <button className="btn sm danger" onClick={() => void remove(m.id)} aria-label={`Remove ${m.displayName}`}>
                    <Icon name="x" size={12} />
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="drawer-section">
        <h4>Add people</h4>
        {people.length === 0 && <div style={{ fontSize: 12.5, color: 'var(--text-3)' }}>Everyone in the workspace is already here.</div>}
        {people.map((p) => {
          const checked = selected.includes(p.id);
          return (
            <button
              key={p.id}
              className="picker-row"
              onClick={() => setSelected((prev) => (checked ? prev.filter((id) => id !== p.id) : [...prev, p.id]))}
            >
              <Avatar name={p.displayName} color={p.avatarColor} size="sm" online={p.online} />
              <span className="p-meta">
                <span className="p-name" style={{ display: 'block' }}>{p.displayName}</span>
                <span className="p-handle" style={{ display: 'block' }}>@{p.handle}</span>
              </span>
              <span className={`checkbox ${checked ? 'checked' : ''}`}>{checked && <Icon name="check" size={12} />}</span>
            </button>
          );
        })}
      </div>
    </Modal>
  );
}
