import { useEffect, useRef, useState } from 'react';
import type { AttachmentResult } from '../lib/api';
import { api } from '../lib/api';
import { Icon } from './Icons';
import { bytes, fileGlyph, isImage } from '../lib/format';
import type { Message } from '../lib/types';

export interface ComposerProps {
  placeholder: string;
  replyTo: Message | null;
  onCancelReply: () => void;
  onSend: (input: { body: string; attachmentId?: string | null }) => Promise<void>;
  onTyping: (typing: boolean) => void;
  onError: (message: string) => void;
  focusSignal?: number;
  /** AI-suggested reply injected into the draft (seq guard avoids re-inserting). */
  insertDraft?: { text: string; seq: number } | null;
  /** When set, the composer edits this message instead of composing a new one. */
  editMessage?: { id: string; body: string } | null;
}

export function Composer({ placeholder, replyTo, onCancelReply, onSend, onTyping, onError, focusSignal, insertDraft, editMessage }: ComposerProps) {
  const [text, setText] = useState('');
  const [attachment, setAttachment] = useState<AttachmentResult | null>(null);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [dragging, setDragging] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const typingRef = useRef(false);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (replyTo) textareaRef.current?.focus();
  }, [replyTo]);

  useEffect(() => {
    if (focusSignal !== undefined) textareaRef.current?.focus();
  }, [focusSignal]);

  // AI suggestion → replace the current draft (explicit user action).
  useEffect(() => {
    if (!insertDraft) return;
    setText(insertDraft.text);
    textareaRef.current?.focus();
  }, [insertDraft?.seq]);

  // Enter/leave edit mode with the target message body preloaded.
  useEffect(() => {
    if (editMessage) {
      setText(editMessage.body);
      textareaRef.current?.focus();
    }
  }, [editMessage?.id]);

  // auto-grow
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [text]);

  useEffect(() => () => {
    if (typingTimer.current) clearTimeout(typingTimer.current);
    if (typingRef.current) onTyping(false);
  }, []);

  function handleChange(value: string) {
    setText(value);
    if (value.trim().length > 0 && !typingRef.current) {
      typingRef.current = true;
      onTyping(true);
    }
    if (typingTimer.current) clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => {
      if (typingRef.current) {
        typingRef.current = false;
        onTyping(false);
      }
    }, 2500);
  }

  async function uploadFile(file: File) {
    if (uploadPct !== null) return;
    if (file.size > 15 * 1024 * 1024) {
      onError('Files must be under 15 MB');
      return;
    }
    setUploadPct(0);
    try {
      const result = await api.upload(file, setUploadPct);
      setAttachment(result);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploadPct(null);
    }
  }

  async function submit() {
    const body = text.trim();
    if ((!body && !attachment) || sending) return;
    setSending(true);
    try {
      await onSend({ body, attachmentId: attachment?.id ?? null });
      setText('');
      setAttachment(null);
      if (typingRef.current) {
        typingRef.current = false;
        onTyping(false);
      }
      textareaRef.current?.focus();
    } catch {
      /* parent surfaces the error; keep the draft */
    } finally {
      setSending(false);
    }
  }

  const nearLimit = text.length > 3800;

  return (
    <div className="composer-wrap">
      <div
        className={`composer ${dragging ? 'drag-over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const file = e.dataTransfer.files?.[0];
          if (file) void uploadFile(file);
        }}
      >
        {replyTo && (
          <div className="composer-reply">
            <span className="rq-bar" />
            <div className="grow">
              <div className="rq-name">Replying to {replyTo.sender.displayName}</div>
              <div className="rq-body">{replyTo.deletedAt ? 'Deleted message' : replyTo.body || '📎 Attachment'}</div>
            </div>
            <button className="icon-btn" onClick={onCancelReply} aria-label="Cancel reply">
              <Icon name="x" size={15} />
            </button>
          </div>
        )}

        {attachment && (
          <div className="composer-attachment">
            <span className="thumb">
              {isImage(attachment.mime) ? <img src={api.authUrl(attachment.url)} alt="" /> : fileGlyph(attachment.mime, attachment.name)}
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 12.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {attachment.name}
              </div>
              <div style={{ color: 'var(--text-3)', fontSize: 11.5 }}>
                {bytes(attachment.size)} · ready to send
              </div>
            </div>
            <button className="icon-btn" onClick={() => setAttachment(null)} aria-label="Remove attachment">
              <Icon name="x" size={15} />
            </button>
          </div>
        )}

        {uploadPct !== null && (
          <div className="composer-attachment">
            <span className="thumb">⏫</span>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 6 }}>Uploading… {uploadPct}%</div>
              <div className="progress"><div style={{ width: `${uploadPct}%` }} /></div>
            </div>
          </div>
        )}

        <div className="composer-row">
          <div className="composer-tools">
            <button className="icon-btn" title="Attach a file" onClick={() => fileRef.current?.click()} aria-label="Attach a file">
              <Icon name="paperclip" size={18} />
            </button>
            <input
              ref={fileRef}
              type="file"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void uploadFile(file);
                e.target.value = '';
              }}
            />
          </div>
          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            placeholder={placeholder}
            maxLength={4000}
            onChange={(e) => handleChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void submit();
              }
              if (e.key === 'Escape' && replyTo) onCancelReply();
            }}
            aria-label="Message text"
          />
          <button className="send-btn" onClick={() => void submit()} disabled={(!text.trim() && !attachment) || sending} aria-label="Send message">
            {sending ? <span className="spinner" /> : <Icon name="send" size={17} />}
          </button>
        </div>
        <div className="composer-foot">
          <div className="hints">
            <span><kbd>Enter</kbd> to send</span>
            <span className="desktop-only"><kbd>Shift</kbd>+<kbd>Enter</kbd> new line</span>
          </div>
          {nearLimit && <span className={`count ${text.length > 3950 ? 'warn' : ''}`}>{text.length}/4000</span>}
        </div>
      </div>
    </div>
  );
}
