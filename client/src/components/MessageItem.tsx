import { memo, useState } from 'react';
import type { Message } from '../lib/types';
import { Avatar } from './Avatar';
import { Icon } from './Icons';
import { api } from '../lib/api';
import { bytes, dayLabel, fileGlyph, isAudio, isImage, isVideo, mentionParts, timeOf, linkify } from '../lib/format';

const QUICK_EMOJI = ['👍', '❤️', '😂', '🎉', '👀', '🙏'];

/** Render plain text safely: links become anchors, @mentions become chips. */
function RichText({ text }: { text: string }) {
  const lines = text.split('\n');
  return (
    <>
      {lines.map((line, li) => (
        <span key={li}>
          {li > 0 && '\n'}
          {mentionParts(line).map((part, i) =>
            typeof part === 'string' ? (
              <span key={i}>
                {linkify(part).map((seg, j) =>
                  typeof seg === 'string' ? (
                    <span key={j}>{seg}</span>
                  ) : (
                    <a key={j} href={seg.href} target="_blank" rel="noopener noreferrer nofollow">
                      {seg.label}
                    </a>
                  ),
                )}
              </span>
            ) : (
              <span key={i} className="mention-chip">{part.mention}</span>
            ),
          )}
        </span>
      ))}
    </>
  );
}

export interface MessageItemProps {
  message: Message;
  isOwn: boolean;
  isFirstInGroup: boolean;
  showAvatar: boolean;
  isRead: boolean;
  onReply: (m: Message) => void;
  onReact: (m: Message, emoji: string) => void;
  onEdit: (m: Message) => void;
  onDelete: (m: Message) => void;
  onShowInfo: (m: Message) => void;
  onJumpTo: (messageId: string) => void;
  onImageClick: (url: string, name: string) => void;
  onRetry?: (m: Message) => void;
  highlighted?: boolean;
}

export const MessageItem = memo(function MessageItem(props: MessageItemProps) {
  const { message: m, isOwn, isFirstInGroup, isRead, highlighted } = props;
  const [emojiOpen, setEmojiOpen] = useState(false);

  if (m.type === 'system') {
    return (
      <div className="system-msg">
        <span>{m.body}</span>
      </div>
    );
  }

  const canEdit = isOwn && m.type === 'text' && !m.deletedAt;

  return (
    <div className={`msg-group ${isFirstInGroup ? 'first' : ''} ${isOwn ? 'own' : ''}`} data-message-id={m.id}>
      <div className="msg-row" style={highlighted ? { background: 'rgba(124,140,255,0.12)', transition: 'background 1.2s' } : undefined}>
        <div className="msg-gutter">
          {isFirstInGroup ? (
            <Avatar name={m.sender.displayName} color={m.sender.avatarColor} />
          ) : (
            <span className="msg-timestamp-hover">{timeOf(m.createdAt)}</span>
          )}
        </div>
        <div className={`msg-body-col ${isOwn ? 'own' : ''}`}>
          {isFirstInGroup && !isOwn && (
            <div className="msg-author">
              <span className="name" style={{ color: m.sender.avatarColor }}>{m.sender.displayName}</span>
              <span className="time">{timeOf(m.createdAt)}</span>
            </div>
          )}
          {isFirstInGroup && isOwn && (
            <div className="msg-author">
              <span className="time">{timeOf(m.createdAt)}</span>
            </div>
          )}

          {m.replyTo && (
            <div className="reply-quote" onClick={() => props.onJumpTo(m.replyTo!.id)} role="button" tabIndex={0}
              onKeyDown={(e) => e.key === 'Enter' && props.onJumpTo(m.replyTo!.id)}>
              <div style={{ minWidth: 0 }}>
                <div className="rq-name">{m.replyTo.senderName}</div>
                <div className="rq-body">{m.replyTo.body}</div>
              </div>
            </div>
          )}

          {m.deletedAt ? (
            <div className="msg-deleted">
              <Icon name="trash" size={13} /> This message was deleted
            </div>
          ) : (
            <>
              {m.attachment && <AttachmentView attachment={m.attachment} onImageClick={props.onImageClick} />}
              {m.body && (
                <div className="msg-text">
                  <RichText text={m.body} />
                  {m.editedAt && <span className="msg-edited">(edited)</span>}
                </div>
              )}
            </>
          )}

          {m.reactions.length > 0 && (
            <div className="reactions-row">
              {m.reactions.map((r) => (
                <button
                  key={r.emoji}
                  className={`reaction-chip ${r.mine ? 'mine' : ''}`}
                  onClick={() => props.onReact(m, r.emoji)}
                  title={`${r.emoji} · ${r.count}`}
                >
                  <span>{r.emoji}</span>
                  <span className="count">{r.count}</span>
                </button>
              ))}
            </div>
          )}

          {isOwn && m.type === 'text' && !m.deletedAt && (
            <div className={`msg-status ${m.failed ? 'error' : isRead ? 'read' : ''}`}>
              {m.pending ? (
                <>Sending…</>
              ) : m.failed ? (
                <>
                  <Icon name="refresh" size={11} /> Failed —{' '}
                  <button style={{ color: 'var(--rose)', textDecoration: 'underline' }} onClick={() => props.onRetry?.(m)}>
                    retry
                  </button>
                </>
              ) : isRead ? (
                <>
                  <Icon name="checkCheck" size={12} /> Read
                </>
              ) : m.deliveredToAll ? (
                <>
                  <Icon name="checkCheck" size={12} /> Delivered
                </>
              ) : (
                <>
                  <Icon name="check" size={12} /> Sent
                </>
              )}
            </div>
          )}

          {emojiOpen && (
            <div className="emoji-pop" onMouseLeave={() => setEmojiOpen(false)}>
              {QUICK_EMOJI.map((e) => (
                <button key={e} onClick={() => { props.onReact(m, e); setEmojiOpen(false); }} aria-label={`React ${e}`}>
                  {e}
                </button>
              ))}
            </div>
          )}
        </div>

        {!m.pending && !m.failed && !m.deletedAt && (
          <div className="msg-actions">
            <button title="React" onClick={() => setEmojiOpen((v) => !v)} aria-label="Add reaction">
              <Icon name="smile" size={15} />
            </button>
            <button title="Reply" onClick={() => props.onReply(m)} aria-label="Reply">
              <Icon name="reply" size={15} />
            </button>
            {canEdit && (
              <button title="Edit" onClick={() => props.onEdit(m)} aria-label="Edit message">
                <Icon name="edit" size={15} />
              </button>
            )}
            <button title="Copy text" onClick={() => void navigator.clipboard?.writeText(m.body)} aria-label="Copy message">
              <Icon name="copy" size={15} />
            </button>
            <button title="Message info" onClick={() => props.onShowInfo(m)} aria-label="Message info">
              <Icon name="info" size={15} />
            </button>
            <button title="Delete" onClick={() => props.onDelete(m)} aria-label="Delete message">
              <Icon name="trash" size={15} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
});

function AttachmentView({
  attachment,
  onImageClick,
}: {
  attachment: NonNullable<Message['attachment']>;
  onImageClick: (url: string, name: string) => void;
}) {
  const url = api.authUrl(attachment.url);
  if (isImage(attachment.mime)) {
    return (
      <img
        className="attachment-img"
        src={url}
        alt={attachment.name}
        loading="lazy"
        onClick={() => onImageClick(url, attachment.name)}
      />
    );
  }
  if (isVideo(attachment.mime)) {
    return <video className="attachment-video" src={url} controls preload="metadata" />;
  }
  if (isAudio(attachment.mime)) {
    return <audio className="attachment-audio" src={url} controls preload="metadata" />;
  }
  return (
    <a className="attachment-file" href={url} target="_blank" rel="noreferrer" download={attachment.name}>
      <span className="glyph">{fileGlyph(attachment.mime, attachment.name)}</span>
      <span className="meta">
        <span className="fname">{attachment.name}</span>
        <span className="fsize">{bytes(attachment.size)}</span>
      </span>
      <Icon name="download" size={16} />
    </a>
  );
}

export function DayDivider({ iso }: { iso: string }) {
  return <div className="day-divider">{dayLabel(iso)}</div>;
}
