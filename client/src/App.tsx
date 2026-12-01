/**
 * App shell: session lifecycle, realtime wiring, conversation/message state.
 *
 * State model:
 *  • conversations — sidebar summaries (server is source of truth)
 *  • messagesByConv — per-conversation ordered message arrays with optimistic
 *    pending items keyed by clientId that reconcile on ack/echo.
 *  • presence, typingByConv — ephemeral, socket-driven.
 *
 * Reliability: every send carries a clientId; the socket ack (or REST
 * fallback) replaces the optimistic bubble with the persisted message.
 * On reconnect, a `since` fetch recovers anything missed while offline.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './lib/api';
import { chatSocket } from './lib/socket';
import type { AIStatus, Conversation, Message, Presence, Toast, User } from './lib/types';
import { AuthPage } from './pages/AuthPage';
import { Sidebar, type FilterKind } from './components/Sidebar';
import { ChatHeader } from './components/ChatHeader';
import { MessageItem, DayDivider } from './components/MessageItem';
import { Composer } from './components/Composer';
import { ToastStack } from './components/Toasts';
import { Icon } from './components/Icons';
import { dayLabel } from './lib/format';
import {
  AIPanel,
  DetailsDrawer,
  InChatSearch,
  NotificationsPanel,
} from './components/Panels';
import {
  CommandPalette,
  Lightbox,
  MessageInfoModal,
  PeoplePicker,
  ProfileModal,
} from './components/Modals';
import { AddMembersModal } from './components/AddMembers';

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;

export default function App() {
  // session
  const [me, setMe] = useState<User | null>(null);
  const [booting, setBooting] = useState(true);
  const [connected, setConnected] = useState(false);

  // data
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [messagesByConv, setMessagesByConv] = useState<Record<string, Message[]>>({});
  const [hasMoreByConv, setHasMoreByConv] = useState<Record<string, boolean>>({});
  const [cursorByConv, setCursorByConv] = useState<Record<string, number | null>>({});
  const [activeId, setActiveIdState] = useState<string | null>(null);
  const [presence, setPresence] = useState<Record<string, Presence>>({});
  const [typingByConv, setTypingByConv] = useState<Record<string, string[]>>({});
  const [aiStatus, setAiStatus] = useState<AIStatus | null>(null);

  // ui
  const [filter, setFilter] = useState<FilterKind>('all');
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [pickerMode, setPickerMode] = useState<'dm' | 'group' | null>(null);
  const [membersModal, setMembersModal] = useState<Conversation | null>(null);
  const [infoMessage, setInfoMessage] = useState<Message | null>(null);
  const [lightbox, setLightbox] = useState<{ url: string; name: string } | null>(null);
  const [inChatSearch, setInChatSearch] = useState(false);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [mobileListOpen, setMobileListOpen] = useState(true);
  const [composerFocus, setComposerFocus] = useState(0);
  const [draftForAI, setDraftForAI] = useState<{ text: string; seq: number } | null>(null);

  const activeIdRef = useRef<string | null>(null);
  const meRef = useRef<User | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesPaneRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const typingStopRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  activeIdRef.current = activeId;
  meRef.current = me;

  const activeConversation = useMemo(() => conversations.find((c) => c.id === activeId) ?? null, [conversations, activeId]);
  const activeMessages = activeId ? messagesByConv[activeId] ?? [] : [];

  // ── toasts ───────────────────────────────────────────────────────
  const toast = useCallback((kind: Toast['kind'], title: string, body?: string, onClick?: () => void) => {
    const t: Toast = { id: newId(), kind, title, body, onClick };
    setToasts((prev) => [...prev.slice(-3), t]);
    setTimeout(() => setToasts((prev) => prev.filter((x) => x.id !== t.id)), onClick ? 6500 : 4200);
  }, []);
  const showError = useCallback((msg: string) => toast('error', msg), [toast]);

  // ── boot: silent refresh, then load state ─────────────────────────
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const user = await api.tryRestoreSession();
      if (cancelled) return;
      if (user) {
        setMe(user);
        void api.aiStatus().then(setAiStatus).catch(() => undefined);
      }
      setBooting(false);
    })();
    const off = api.onChange((authed) => {
      if (!authed) setMe(null);
    });
    return () => {
      cancelled = true;
      off();
    };
  }, []);

  // proactive refresh before the 15-minute access token expires
  useEffect(() => {
    if (!me) return;
    const t = setInterval(() => void api.refresh(), 10 * 60_000);
    return () => clearInterval(t);
  }, [me]);

  // ── load conversations after login ───────────────────────────────
  useEffect(() => {
    if (!me) return;
    void api.conversations().then((list) => {
      setConversations(list);
      const partners = list.flatMap((c) => (c.type === 'direct' ? c.members.filter((m) => m.id !== me.id).map((m) => m.id) : []));
      if (partners.length) void api.presence([...new Set(partners)]).then((p) => setPresence((prev) => ({ ...prev, ...p }))).catch(() => undefined);
      const assistant = list.find((c) => c.type === 'direct' && c.members.some((m) => m.id === '00000000-0000-7000-8000-000000000001'));
      const initial = assistant?.id ?? list[0]?.id ?? null;
      // On phones the conversation list is the home screen — only deep-select
      // a conversation when there is room to show both panes.
      const desktop = window.matchMedia('(min-width: 861px)').matches;
      if (initial && !activeIdRef.current && desktop) {
        setActiveId(initial);
      }
    }).catch((err) => showError(err instanceof Error ? err.message : 'Failed to load conversations'));
  }, [me, showError]);

  useEffect(() => {
    if (!me) return;
    void api.notifications().then((r) => setUnreadNotifications(r.unreadCount)).catch(() => undefined);
  }, [me]);

  // ── socket wiring ────────────────────────────────────────────────
  useEffect(() => {
    if (!me) return;
    const token = api.getToken();
    if (!token) return;
    const socket = chatSocket.connect(token);

    const offConnect = chatSocket.on('connect', () => {
      setConnected(true);
      // Recover anything missed while disconnected.
      void recoverMissedMessages();
      // Refresh sidebar metadata in case conversations were created offline.
      void api.conversations().then((list) => {
        setConversations((prev) => mergeConversations(prev, list));
      }).catch(() => undefined);
    });
    const offDisconnect = chatSocket.on('disconnect', () => setConnected(false));

    const offNew = chatSocket.on('message:new', (msg) => {
      appendMessage(msg);
      const conv = conversationsRef.current.find((c) => c.id === msg.conversationId);
      const isActive = activeIdRef.current === msg.conversationId;
      if (isActive) {
        stickToBottomRef.current = true;
        if (msg.sender.id !== meRef.current?.id) {
          void api.markRead(msg.conversationId, msg.seq).catch(() => undefined);
          chatSocket.read(msg.conversationId, msg.seq);
        }
      } else if (msg.sender.id !== meRef.current?.id) {
        setConversations((prev) => prev.map((c) => (c.id === msg.conversationId ? { ...c, unreadCount: c.unreadCount + 1, lastMessageAt: msg.createdAt, lastMessage: { id: msg.id, senderId: msg.sender.id, senderName: msg.sender.displayName, body: msg.type === 'attachment' ? '📎 Attachment' : msg.body.slice(0, 120), type: msg.type, createdAt: msg.createdAt, deletedAt: null } } : c)));
        if (conv && !conv.muted) {
          toast('info', `${msg.sender.displayName} · ${conv.type === 'group' ? conv.name : 'Direct message'}`, msg.type === 'attachment' ? '📎 Sent an attachment' : msg.body.slice(0, 110), () => setActiveId(msg.conversationId));
        }
      }
      setTypingByConv((prev) => {
        const current = prev[msg.conversationId];
        if (!current?.includes(msg.sender.id)) return prev;
        return { ...prev, [msg.conversationId]: current.filter((id) => id !== msg.sender.id) };
      });
    });

    const offUpdated = chatSocket.on('message:updated', (msg) => {
      setMessagesByConv((prev) => {
        const list = prev[msg.conversationId];
        if (!list) return prev;
        return { ...prev, [msg.conversationId]: list.map((m) => (m.id === msg.id ? { ...m, ...msg } : m)) };
      });
    });

    const offReactions = chatSocket.on('message:reactions', (p) => {
      setMessagesByConv((prev) => {
        const list = prev[p.conversationId];
        if (!list) return prev;
        return { ...prev, [p.conversationId]: list.map((m) => (m.id === p.messageId ? { ...m, reactions: p.reactions } : m)) };
      });
    });

    const offRead = chatSocket.on('message:read', (p) => {
      // Another member read the conversation: any own message at/below the seq
      // is read for them; simplify to "read" when every other member read it.
      void refreshReceiptFlags(p.conversationId);
      if (p.userId === meRef.current?.id) {
        setConversations((prev) => prev.map((c) => (c.id === p.conversationId ? { ...c, lastReadSeq: Math.max(c.lastReadSeq, p.lastReadSeq) } : c)));
      }
    });

    const offDelivered = chatSocket.on('message:delivered', (p) => {
      void refreshReceiptFlags(p.conversationId);
    });

    const offUpsert = chatSocket.on('conversation:upsert', (conv) => {
      setConversations((prev) => {
        const exists = prev.some((c) => c.id === conv.id);
        if (exists) return prev.map((c) => (c.id === conv.id ? { ...c, ...conv } : c));
        return [conv, ...prev];
      });
    });

    const offChanged = chatSocket.on('conversation:changed', (p) => {
      void api.conversation(p.conversationId).then((conv) => {
        setConversations((prev) => prev.map((c) => (c.id === conv.id ? { ...c, ...conv } : c)));
      }).catch(() => undefined);
    });

    const offRemoved = chatSocket.on('conversation:removed', (p) => {
      if (p.userId === meRef.current?.id) {
        removeConversation(p.conversationId);
        if (p.reason === 'removed') toast('info', 'Removed from conversation');
      } else {
        void api.conversation(p.conversationId).then((conv) => {
          setConversations((prev) => prev.map((c) => (c.id === conv.id ? { ...c, ...conv } : c)));
        }).catch(() => undefined);
      }
    });

    const offTouch = chatSocket.on('conversation:touch', (p) => {
      setConversations((prev) => prev.map((c) => (c.id === p.conversationId ? {
        ...c,
        lastMessageAt: p.lastMessageAt,
        lastMessage: { id: c.lastMessage?.id ?? '', senderId: p.senderId, senderName: p.senderName, body: p.preview, type: 'text', createdAt: p.lastMessageAt, deletedAt: null },
      } : c)));
    });

    const offPresence = chatSocket.on('presence:update', (p) => {
      setPresence((prev) => ({ ...prev, [p.userId]: { online: p.online, lastSeenAt: p.lastSeenAt } }));
    });

    const offTyping = chatSocket.on('typing', (p) => {
      if (p.userId === meRef.current?.id) return;
      setTypingByConv((prev) => {
        const current = new Set(prev[p.conversationId] ?? []);
        if (p.typing) current.add(p.userId);
        else current.delete(p.userId);
        return { ...prev, [p.conversationId]: [...current] };
      });
      if (p.typing) {
        const key = `${p.conversationId}:${p.userId}`;
        clearTimeout(typingStopRef.current[key]);
        typingStopRef.current[key] = setTimeout(() => {
          setTypingByConv((prev) => {
            const current = new Set(prev[p.conversationId] ?? []);
            current.delete(p.userId);
            return { ...prev, [p.conversationId]: [...current] };
          });
        }, 6000);
      }
    });

    const offTypingSnapshot = chatSocket.on('typing:snapshot', (p) => {
      setTypingByConv((prev) => ({ ...prev, [p.conversationId]: p.userIds.filter((id) => id !== meRef.current?.id) }));
    });

    const offNotification = chatSocket.on('notification:new', (n) => {
      setUnreadNotifications((prev) => prev + 1);
      if (n.type === 'member_added') toast('info', n.title, n.body, () => n.conversationId && setActiveId(n.conversationId));
    });

    return () => {
      offConnect(); offDisconnect(); offNew(); offUpdated(); offReactions(); offRead();
      offDelivered(); offUpsert(); offChanged(); offRemoved(); offTouch(); offPresence();
      offTyping(); offTypingSnapshot(); offNotification();
      chatSocket.disconnect();
      void socket;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me]);

  const conversationsRef = useRef<Conversation[]>([]);
  conversationsRef.current = conversations;
  const messagesRef = useRef<Record<string, Message[]>>({});
  messagesRef.current = messagesByConv;

  // ── helpers over state ───────────────────────────────────────────
  function mergeConversations(prev: Conversation[], incoming: Conversation[]): Conversation[] {
    const map = new Map(prev.map((c) => [c.id, c]));
    for (const c of incoming) map.set(c.id, { ...map.get(c.id), ...c });
    return [...map.values()];
  }

  function appendMessage(msg: Message) {
    setMessagesByConv((prev) => {
      const list = prev[msg.conversationId];
      if (!list) return prev;
      const withoutOptimistic = list.filter((m) => !(m.pending && m.clientId === msg.clientId) && m.id !== msg.id);
      const merged = [...withoutOptimistic, msg].sort((a, b) => a.seq - b.seq);
      return { ...prev, [msg.conversationId]: merged };
    });
  }

  async function refreshReceiptFlags(conversationId: string) {
    // A cheap trick: refetch the last page so receipt flags stay accurate.
    // For busy rooms this is throttled by the socket's own batching.
    const list = messagesRef.current[conversationId];
    if (!list?.length) return;
    const latest = list[list.length - 1]!;
    try {
      const page = await api.history(conversationId, undefined, 40);
      setMessagesByConv((prev) => {
        const current = prev[conversationId];
        if (!current) return prev;
        const byId = new Map(page.messages.map((m) => [m.id, m]));
        return {
          ...prev,
          [conversationId]: current.map((m) => {
            const fresh = byId.get(m.id);
            return fresh ? { ...m, deliveredToAll: fresh.deliveredToAll, readByAll: fresh.readByAll, reactions: fresh.reactions } : m;
          }),
        };
      });
    } catch {
      void latest;
    }
  }

  const recoverMissedMessages = useCallback(async () => {
    const conversationId = activeIdRef.current;
    if (!conversationId) return;
    const list = messagesRef.current[conversationId];
    const lastSeq = list?.length ? list[list.length - 1]!.seq : 0;
    try {
      const res = await fetch(`/api/conversations/${conversationId}/messages/since?after=${lastSeq}`, {
        headers: { authorization: `Bearer ${api.getToken() ?? ''}` },
      });
      if (res.ok) {
        const { messages } = (await res.json()) as { messages: Message[] };
        if (messages.length) {
          setMessagesByConv((prev) => {
            const current = prev[conversationId] ?? [];
            const byId = new Map([...current, ...messages].map((m) => [m.id, m]));
            return { ...prev, [conversationId]: [...byId.values()].sort((a, b) => a.seq - b.seq) };
          });
        }
      }
      // Also catch conversations created while offline.
      const list2 = await api.conversations();
      setConversations((prev) => mergeConversations(prev, list2));
    } catch {
      /* stay silent — next reconnect retries */
    }
  }, []);

  // ── conversation selection ───────────────────────────────────────
  const setActiveId = useCallback((id: string | null) => {
    setActiveIdState(id);
    if (id) {
      setMobileListOpen(false);
      setDraftForAI(null);
      setEditing(null);
      setReplyTo(null);
      stickToBottomRef.current = true;
    }
  }, []);

  useEffect(() => {
    if (!activeId) return;
    setLoadingMessages(!messagesByConv[activeId]);
    void (async () => {
      try {
        const existing = messagesByConv[activeId];
        if (!existing) {
          const page = await api.history(activeId, undefined, 40);
          setMessagesByConv((prev) => ({ ...prev, [activeId]: page.messages }));
          setHasMoreByConv((prev) => ({ ...prev, [activeId]: page.hasMore }));
          setCursorByConv((prev) => ({ ...prev, [activeId]: page.nextCursor }));
        }
        const conv = conversationsRef.current.find((c) => c.id === activeId);
        if (conv && conv.unreadCount > 0) {
          const res = await api.markRead(activeId);
          chatSocket.read(activeId, res.lastReadSeq);
          setConversations((prev) => prev.map((c) => (c.id === activeId ? { ...c, unreadCount: 0, lastReadSeq: res.lastReadSeq } : c)));
        }
        requestAnimationFrame(() => scrollToBottom('auto'));
      } catch (err) {
        showError(err instanceof Error ? err.message : 'Could not load messages');
      } finally {
        setLoadingMessages(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  async function loadOlder() {
    if (!activeId) return;
    const cursor = cursorByConv[activeId];
    if (!cursor) return;
    const pane = messagesPaneRef.current;
    const prevHeight = pane?.scrollHeight ?? 0;
    try {
      const page = await api.history(activeId, cursor, 40);
      setMessagesByConv((prev) => ({ ...prev, [activeId]: [...page.messages, ...(prev[activeId] ?? [])] }));
      setHasMoreByConv((prev) => ({ ...prev, [activeId]: page.hasMore }));
      setCursorByConv((prev) => ({ ...prev, [activeId]: page.nextCursor }));
      requestAnimationFrame(() => {
        if (pane) pane.scrollTop = pane.scrollHeight - prevHeight;
      });
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Could not load older messages');
    }
  }

  // ── scrolling ────────────────────────────────────────────────────
  function scrollToBottom(behavior: ScrollBehavior = 'smooth') {
    messagesEndRef.current?.scrollIntoView({ behavior, block: 'end' });
  }

  useEffect(() => {
    if (stickToBottomRef.current) scrollToBottom();
  }, [activeMessages.length, activeId]);

  useEffect(() => {
    const pane = messagesPaneRef.current;
    if (!pane) return;
    const onScroll = () => {
      stickToBottomRef.current = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 120;
    };
    pane.addEventListener('scroll', onScroll, { passive: true });
    return () => pane.removeEventListener('scroll', onScroll);
  }, [activeId]);

  // reload via header menu
  useEffect(() => {
    const handler = () => {
      if (!activeId) return;
      setMessagesByConv((prev) => {
        const next = { ...prev };
        delete next[activeId];
        return next;
      });
      setActiveIdState((v) => (v === activeId ? null : v));
      setTimeout(() => setActiveIdState(activeId), 0);
    };
    window.addEventListener('chat:reload', handler);
    return () => window.removeEventListener('chat:reload', handler);
  }, [activeId]);

  // ── keyboard shortcuts ───────────────────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f' && activeIdRef.current) {
        e.preventDefault();
        setInChatSearch(true);
      }
      if (e.key === 'Escape') {
        setReplyTo(null);
        setEditing(null);
        setPaletteOpen(false);
        setLightbox(null);
        setInChatSearch(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ── sending ──────────────────────────────────────────────────────
  async function sendMessage(input: { body: string; attachmentId?: string | null }) {
    if (!activeId || !me) return;
    if (editing) {
      try {
        const updated = await api.editMessage(editing.id, input.body);
        setMessagesByConv((prev) => ({ ...prev, [activeId]: (prev[activeId] ?? []).map((m) => (m.id === updated.id ? updated : m)) }));
        setEditing(null);
        toast('success', 'Message edited');
      } catch (err) {
        showError(err instanceof Error ? err.message : 'Could not edit message');
        throw err;
      }
      return;
    }

    const clientId = newId();
    const optimistic: Message = {
      id: `pending-${clientId}`,
      conversationId: activeId,
      seq: Number.MAX_SAFE_INTEGER,
      sender: { id: me.id, displayName: me.displayName, avatarColor: me.avatarColor },
      type: input.attachmentId ? 'attachment' : 'text',
      body: input.body,
      clientId,
      createdAt: new Date().toISOString(),
      editedAt: null,
      deletedAt: null,
      replyTo: replyTo ? { id: replyTo.id, body: replyTo.body.slice(0, 140), senderName: replyTo.sender.displayName } : null,
      attachment: null,
      reactions: [],
      deliveredToAll: false,
      readByAll: false,
      pending: true,
    };
    stickToBottomRef.current = true;
    setMessagesByConv((prev) => ({ ...prev, [activeId]: [...(prev[activeId] ?? []), optimistic] }));
    const replyTarget = replyTo;
    setReplyTo(null);

    try {
      // Preferred path: socket with ack. Fallback: REST (also used offline).
      let acked = false;
      const socketResult = await chatSocket.sendMessage({
        conversationId: activeId,
        body: input.body,
        clientId,
        replyToId: replyTarget?.id ?? null,
      });
      if (socketResult.ok && socketResult.message) {
        acked = true;
        // If the message carried an attachment, the socket path only sends text;
        // resend through REST so the attachment binds atomically.
        if (input.attachmentId) {
          const res = await api.sendMessage(activeId, { clientId: `${clientId}-att`, body: input.body, type: 'attachment', attachmentId: input.attachmentId, replyToId: replyTarget?.id ?? null });
          replaceOptimistic(activeId, clientId, res.message);
          return;
        }
        replaceOptimistic(activeId, clientId, socketResult.message);
      }
      if (!acked) {
        const res = await api.sendMessage(activeId, {
          clientId,
          body: input.body,
          type: input.attachmentId ? 'attachment' : 'text',
          attachmentId: input.attachmentId,
          replyToId: replyTarget?.id ?? null,
        });
        replaceOptimistic(activeId, clientId, res.message);
      }
    } catch (err) {
      setMessagesByConv((prev) => ({
        ...prev,
        [activeId]: (prev[activeId] ?? []).map((m) => (m.clientId === clientId && m.pending ? { ...m, pending: false, failed: true } : m)),
      }));
      showError(err instanceof Error ? err.message : 'Message failed to send — tap retry');
    }
  }

  function replaceOptimistic(conversationId: string, clientId: string, msg: Message) {
    setMessagesByConv((prev) => {
      const list = prev[conversationId] ?? [];
      const exists = list.some((m) => m.id === msg.id);
      if (exists) return { ...prev, [conversationId]: list.filter((m) => !(m.clientId === clientId && m.pending)).map((m) => (m.id === msg.id ? msg : m)) };
      return {
        ...prev,
        [conversationId]: list.map((m) => (m.clientId === clientId && m.pending ? msg : m)),
      };
    });
    setConversations((prev) => prev.map((c) => (c.id === conversationId ? {
      ...c,
      lastMessageAt: msg.createdAt,
      lastMessage: { id: msg.id, senderId: msg.sender.id, senderName: msg.sender.displayName, body: msg.type === 'attachment' ? '📎 Attachment' : msg.body.slice(0, 120), type: msg.type, createdAt: msg.createdAt, deletedAt: null },
    } : c)));
  }

  async function retrySend(message: Message) {
    if (!activeId || !message.body) return;
    setMessagesByConv((prev) => ({ ...prev, [activeId]: (prev[activeId] ?? []).filter((m) => m.id !== message.id) }));
    await sendMessage({ body: message.body });
  }

  // ── message actions ──────────────────────────────────────────────
  function handleReact(m: Message, emoji: string) {
    if (!activeId) return;
    // optimistic toggle
    setMessagesByConv((prev) => {
      const list = prev[activeId] ?? [];
      return {
        ...prev,
        [activeId]: list.map((x) => {
          if (x.id !== m.id) return x;
          const existing = x.reactions.find((r) => r.emoji === emoji);
          let reactions;
          if (!existing) reactions = [...x.reactions, { emoji, count: 1, mine: true }];
          else if (existing.mine) reactions = existing.count === 1 ? x.reactions.filter((r) => r.emoji !== emoji) : x.reactions.map((r) => (r.emoji === emoji ? { ...r, count: r.count - 1, mine: false } : r));
          else reactions = x.reactions.map((r) => (r.emoji === emoji ? { ...r, count: r.count + 1, mine: true } : r));
          return { ...x, reactions };
        }),
      };
    });
    void api.react(m.id, emoji).catch(() => showError('Could not react'));
  }

  function handleDelete(m: Message) {
    if (!window.confirm('Delete this message for everyone?')) return;
    void api.deleteMessage(m.id).then((updated) => {
      setMessagesByConv((prev) => ({
        ...prev,
        [updated.conversationId]: (prev[updated.conversationId] ?? []).map((x) => (x.id === updated.id ? updated : x)),
      }));
    }).catch((err) => showError(err instanceof Error ? err.message : 'Could not delete'));
  }

  function handleEdit(m: Message) {
    setEditing(m);
  }

  function jumpToMessage(messageId: string) {
    const el = document.querySelector(`[data-message-id="${messageId}"]`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setHighlightId(messageId);
      setTimeout(() => setHighlightId(null), 1600);
    }
  }

  /** Deep-link into a message from global search: switch conv, load, jump. */
  async function openMessage(conversationId: string, messageId: string) {
    setActiveId(conversationId);
    let list = messagesByConv[conversationId];
    if (!list) {
      const page = await api.history(conversationId, undefined, 60);
      list = page.messages;
      setMessagesByConv((prev) => ({ ...prev, [conversationId]: page.messages }));
      setHasMoreByConv((prev) => ({ ...prev, [conversationId]: page.hasMore }));
      setCursorByConv((prev) => ({ ...prev, [conversationId]: page.nextCursor }));
    }
    if (!list.some((m) => m.id === messageId)) {
      // Message is older than the loaded page: fetch more until found (max 5 pages).
      let cursor = cursorByConv[conversationId];
      for (let i = 0; i < 5 && cursor; i++) {
        const page = await api.history(conversationId, cursor, 60);
        setMessagesByConv((prev) => ({ ...prev, [conversationId]: [...page.messages, ...(prev[conversationId] ?? [])] }));
        setCursorByConv((prev) => ({ ...prev, [conversationId]: page.nextCursor }));
        if (page.messages.some((m) => m.id === messageId)) break;
        cursor = page.nextCursor;
      }
    }
    setTimeout(() => jumpToMessage(messageId), 120);
  }

  function removeConversation(id: string) {
    setConversations((prev) => prev.filter((c) => c.id !== id));
    setMessagesByConv((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    if (activeIdRef.current === id) {
      const next = conversationsRef.current.find((c) => c.id !== id);
      setActiveIdState(next?.id ?? null);
    }
  }

  async function exportTranscript() {
    if (!activeConversation) return;
    const lines: string[] = [
      `# ${activeConversation.name}`,
      `Exported ${new Date().toLocaleString()} · ${activeMessages.length} messages loaded`,
      '',
    ];
    let lastDay = '';
    for (const m of activeMessages.filter((x) => !x.pending)) {
      const day = dayLabel(m.createdAt);
      if (day !== lastDay) {
        lines.push(`\n## ${day}`);
        lastDay = day;
      }
      const time = new Date(m.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      lines.push(`**${m.sender.displayName}** (${time})${m.deletedAt ? ': _message deleted_' : m.attachment ? `: 📎 ${m.attachment.name}${m.body ? ` — ${m.body}` : ''}` : `: ${m.body}`}`);
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${activeConversation.name.replace(/[^\w-]+/g, '_')}-transcript.md`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast('success', 'Transcript exported', `${activeMessages.length} messages saved as Markdown`);
  }

  // ── render ───────────────────────────────────────────────────────
  if (booting) {
    return (
      <div style={{ height: '100dvh', display: 'grid', placeItems: 'center', background: 'var(--bg-0)' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16 }}>
          <div style={{ width: 52, height: 52, borderRadius: 16, background: 'linear-gradient(135deg,#6366f1,#ec4899)', display: 'grid', placeItems: 'center', boxShadow: '0 12px 40px rgba(99,102,241,0.4)' }}>
            <span className="spinner" style={{ width: 22, height: 22, borderWidth: 2.5 }} />
          </div>
          <div style={{ color: 'var(--text-2)', fontSize: 13 }}>Opening your workspace…</div>
        </div>
      </div>
    );
  }

  if (!me) {
    return <AuthPage onAuthed={(user) => { setMe(user); setBootDone(); }} />;
  }

  function setBootDone() {
    void api.aiStatus().then(setAiStatus).catch(() => undefined);
  }

  const typingNames = activeId ? (typingByConv[activeId] ?? []).map((id) => activeConversation?.members.find((m) => m.id === id)?.displayName ?? 'Someone') : [];

  return (
    <div className="shell">
      <Sidebar
        me={me}
        conversations={conversations}
        activeId={activeId}
        presence={presence}
        typingByConv={typingByConv}
        filter={filter}
        onFilter={setFilter}
        onSelect={setActiveId}
        onCompose={() => setPickerMode('dm')}
        onNewGroup={() => setPickerMode('group')}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenSettings={() => setProfileOpen(true)}
        onOpenNotifications={() => setNotificationsOpen(true)}
        unreadNotifications={unreadNotifications}
        connected={connected}
        mobileOpen={mobileListOpen}
      />

      {activeConversation ? (
        <main className="chat-pane">
          <ChatHeader
            conversation={activeConversation}
            me={me}
            presence={presence}
            typingNames={typingNames}
            aiOpen={aiOpen}
            detailsOpen={detailsOpen}
            onToggleAI={() => { setAiOpen((v) => !v); if (!aiOpen) setDetailsOpen(false); }}
            onToggleDetails={() => { setDetailsOpen((v) => !v); if (!detailsOpen) setAiOpen(false); }}
            onBack={() => setMobileListOpen(true)}
            onSearchInChat={() => setInChatSearch(true)}
            onExport={() => void exportTranscript()}
          />

          {inChatSearch && (
            <InChatSearch
              conversation={activeConversation}
              onClose={() => setInChatSearch(false)}
              onJump={(id) => { setInChatSearch(false); jumpToMessage(id); }}
            />
          )}

          <div className="chat-body">
          <div className="chat-main">
          <div className="messages" ref={messagesPaneRef}>
            <div className="messages-inner">
              {hasMoreByConv[activeId!] && (
                <div className="load-more">
                  <button className="btn sm" onClick={() => void loadOlder()}>
                    <Icon name="chevronDown" size={13} /> Load earlier messages
                  </button>
                </div>
              )}
              {loadingMessages && (
                <div style={{ padding: '30px 0', display: 'flex', flexDirection: 'column', gap: 14 }}>
                  {[0, 1, 2, 3].map((i) => (
                    <div key={i} style={{ display: 'flex', gap: 10 }}>
                      <div className="skeleton" style={{ width: 38, height: 38, borderRadius: '50%' }} />
                      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <div className="skeleton" style={{ width: 120, height: 12 }} />
                        <div className="skeleton" style={{ width: `${45 + i * 12}%`, height: 14 }} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {!loadingMessages && activeMessages.length === 0 && (
                <div className="empty-pane" style={{ minHeight: 320 }}>
                  <div className="art"><Icon name="message" size={38} /></div>
                  <h2>This is the beginning</h2>
                  <p>
                    {activeConversation.type === 'group'
                      ? `Say hello to ${activeConversation.members.filter((m) => m.id !== me.id).slice(0, 3).map((m) => m.displayName.split(' ')[0]).join(', ')} and the rest of the group.`
                      : `Say hi to ${activeConversation.name}. Messages are delivered in real time.`}
                  </p>
                </div>
              )}
              {activeMessages.map((m, i) => {
                const prev = activeMessages[i - 1];
                const showDay = !prev || dayLabel(prev.createdAt) !== dayLabel(m.createdAt);
                const isFirstInGroup = !prev || prev.sender.id !== m.sender.id || showDay || (new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() > 5 * 60_000) || prev.type === 'system';
                const convOthers = activeConversation.members.filter((x) => x.id !== m.sender.id).length;
                const isRead = m.readByAll && convOthers > 0;
                return (
                  <div key={m.id}>
                    {showDay && <DayDivider iso={m.createdAt} />}
                    <MessageItem
                      message={m}
                      isOwn={m.sender.id === me.id}
                      isFirstInGroup={isFirstInGroup}
                      showAvatar={isFirstInGroup}
                      isRead={isRead}
                      highlighted={highlightId === m.id}
                      onReply={(msg) => { setReplyTo(msg); setComposerFocus((n) => n + 1); }}
                      onReact={handleReact}
                      onEdit={handleEdit}
                      onDelete={handleDelete}
                      onShowInfo={setInfoMessage}
                      onJumpTo={jumpToMessage}
                      onImageClick={(url, name) => setLightbox({ url, name })}
                      onRetry={retrySend}
                    />
                  </div>
                );
              })}
              <div ref={messagesEndRef} style={{ height: 1 }} />
            </div>
          </div>

          <div style={{ flexShrink: 0 }}>
            <div style={{ maxWidth: 860, margin: '0 auto', padding: '0 20px', minHeight: 26 }} className="typing-indicator">
              {typingNames.length > 0 && (
                <>
                  <span className="typing-dots"><span /><span /><span /></span>
                  <span>{typingNames.slice(0, 2).join(' and ')}{typingNames.length > 2 ? ` +${typingNames.length - 2}` : ''} {typingNames.length === 1 ? 'is' : 'are'} typing…</span>
                </>
              )}
            </div>
            <div style={{ maxWidth: 860, margin: '0 auto', padding: '0 20px' }}>
              {editing && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', background: 'var(--accent-soft)', border: '1px solid rgba(124,140,255,0.3)', borderRadius: 10, marginBottom: 8, fontSize: 12.5 }}>
                  <Icon name="edit" size={14} style={{ color: 'var(--accent)' }} />
                  <span style={{ flex: 1 }}>Editing message — <span style={{ color: 'var(--text-2)' }}>{editing.body.slice(0, 60)}…</span></span>
                  <button className="btn sm ghost" onClick={() => setEditing(null)}>Cancel</button>
                </div>
              )}
            </div>

            <Composer
              placeholder={
                activeConversation.type === 'group'
                  ? `Message ${activeConversation.name}`
                  : activeConversation.members.some((m) => m.id === '00000000-0000-7000-8000-000000000001')
                    ? 'Ask Aria anything — or use ✨ for summaries'
                    : `Message ${activeConversation.name}`
              }
              replyTo={replyTo}
              onCancelReply={() => setReplyTo(null)}
              onSend={async (input) => {
                if (editing) {
                  await sendMessage({ body: input.body });
                  return;
                }
                await sendMessage(input);
              }}
              onTyping={(typing) => {
                if (!activeId) return;
                chatSocket.typing(activeId, typing);
              }}
              onError={showError}
              focusSignal={composerFocus}
              insertDraft={draftForAI}
              editMessage={editing}
            />
          </div>
          </div>

          <div className="chat-drawers">
          {detailsOpen && (
            <DetailsDrawer
              conversation={activeConversation}
              me={me}
              presence={presence}
              onClose={() => setDetailsOpen(false)}
              onChanged={(conv) => {
                setConversations((prev) => prev.map((c) => (c.id === conv.id ? { ...c, ...conv } : c)));
              }}
              onRemoved={removeConversation}
              onOpenMembers={() => setMembersModal(activeConversation)}
              onError={(msg) => toast('info', msg)}
            />
          )}

          {aiOpen && (
            <AIPanel
              conversation={activeConversation}
              aiStatus={aiStatus}
              onClose={() => setAiOpen(false)}
              onInsertReply={(text) => {
                setDraftForAI({ text, seq: Date.now() });
                setComposerFocus((n) => n + 1);
                toast('success', 'Reply inserted into the composer');
              }}
              onError={showError}
            />
          )}
          </div>
          </div>
        </main>
      ) : (
        <main className="chat-pane">
          <div className="empty-pane">
            <div className="art"><Icon name="message" size={38} /></div>
            <h2>Your conversations live here</h2>
            <p>Pick a conversation on the left, or start a new one. Press <kbd>⌘K</kbd> to search everything.</p>
            <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
              <button className="btn primary" onClick={() => setPickerMode('dm')}><Icon name="message" size={15} /> New message</button>
              <button className="btn" onClick={() => setPickerMode('group')}><Icon name="users" size={15} /> New group</button>
            </div>
          </div>
        </main>
      )}

      {notificationsOpen && (
        <NotificationsPanel onClose={() => setNotificationsOpen(false)} onOpenConversation={setActiveId} />
      )}

      {paletteOpen && (
        <CommandPalette
          me={me}
          conversations={conversations}
          onClose={() => setPaletteOpen(false)}
          onOpenConversation={(id) => setActiveId(id)}
          onOpenMessage={(convId, msgId) => void openMessage(convId, msgId)}
          onStartDM={(userId) => {
            void api.createDirect(userId).then((conv) => {
              setConversations((prev) => mergeConversations(prev, [conv]));
              setActiveId(conv.id);
            }).catch((err) => showError(err instanceof Error ? err.message : 'Could not start conversation'));
          }}
        />
      )}

      {profileOpen && (
        <ProfileModal
          me={me}
          onClose={() => setProfileOpen(false)}
          onSave={async (input) => {
            const updated = await api.updateProfile(input);
            setMe(updated);
            toast('success', 'Profile updated');
          }}
          onLogout={() => {
            void api.logout().then(() => {
              setMe(null);
              setConversations([]);
              setMessagesByConv({});
              setActiveIdState(null);
            });
          }}
        />
      )}

      {pickerMode && (
        <PeoplePicker
          mode={pickerMode}
          me={me}
          conversations={conversations}
          onClose={() => setPickerMode(null)}
          onCreated={(conv) => {
            setConversations((prev) => mergeConversations(prev, [conv]));
            setActiveId(conv.id);
            setPickerMode(null);
            void api.history(conv.id, undefined, 40).then((page) => {
              setMessagesByConv((prev) => ({ ...prev, [conv.id]: page.messages }));
              setHasMoreByConv((prev) => ({ ...prev, [conv.id]: page.hasMore }));
              setCursorByConv((prev) => ({ ...prev, [conv.id]: page.nextCursor }));
            });
          }}
          onError={showError}
        />
      )}

      {membersModal && (
        <AddMembersModal
          conversation={membersModal}
          me={me}
          onClose={() => setMembersModal(null)}
          onChanged={(conv) => {
            setConversations((prev) => prev.map((c) => (c.id === conv.id ? { ...c, ...conv } : c)));
            setMembersModal(conv);
          }}
          onError={showError}
        />
      )}

      {infoMessage && <MessageInfoModal message={infoMessage} onClose={() => setInfoMessage(null)} />}
      {lightbox && <Lightbox url={lightbox.url} name={lightbox.name} onClose={() => setLightbox(null)} />}

      <ToastStack toasts={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))} />
    </div>
  );
}
