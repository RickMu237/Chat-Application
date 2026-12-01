export interface User {
  id: string;
  email: string;
  handle: string;
  displayName: string;
  avatarColor: string;
  bio: string;
  createdAt: string;
  online?: boolean;
  lastSeenAt?: string | null;
}

export interface Member {
  id: string;
  displayName: string;
  handle: string;
  avatarColor: string;
  role?: 'owner' | 'admin' | 'member';
}

export interface Reaction {
  emoji: string;
  count: number;
  mine: boolean;
}

export interface Attachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  url: string;
}

export interface Message {
  id: string;
  conversationId: string;
  seq: number;
  sender: { id: string; displayName: string; avatarColor: string };
  type: 'text' | 'attachment' | 'system';
  body: string;
  clientId: string | null;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  replyTo: { id: string; body: string; senderName: string } | null;
  attachment: Attachment | null;
  reactions: Reaction[];
  deliveredToAll: boolean;
  readByAll: boolean;
  pending?: boolean;
  failed?: boolean;
}

export interface Conversation {
  id: string;
  type: 'direct' | 'group';
  name: string;
  description: string;
  avatarColor: string;
  createdBy: string;
  lastMessageAt: string | null;
  createdAt: string;
  role: 'owner' | 'admin' | 'member';
  muted: boolean;
  unreadCount: number;
  lastReadSeq: number;
  members: Member[];
  lastMessage: {
    id: string;
    senderId: string;
    senderName: string;
    body: string;
    type: string;
    createdAt: string;
    deletedAt: string | null;
  } | null;
  typingUserIds?: string[];
}

export interface Notification {
  id: string;
  type: string;
  title: string;
  body: string;
  conversationId: string | null;
  messageId: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface SearchHit {
  messageId: string;
  conversationId: string;
  conversationName: string;
  conversationType: 'direct' | 'group';
  senderId: string;
  senderName: string;
  snippet: string;
  createdAt: string;
  seq: number;
}

export interface Presence {
  online: boolean;
  lastSeenAt: string | null;
}

export interface AIStatus {
  assistant: string;
  provider: string;
  available: boolean;
  model: string;
}

export interface Toast {
  id: string;
  kind: 'info' | 'success' | 'error';
  title: string;
  body?: string;
  onClick?: () => void;
}
