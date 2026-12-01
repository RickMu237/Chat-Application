/**
 * Shared contracts between the API, worker and web client.
 * Types are duplicated structurally in client/src/lib/types.ts for a
 * dependency-free client bundle; this package is the canonical reference for
 * any non-TypeScript consumer (mobile apps, third-party integrations).
 */

export type ConversationType = 'direct' | 'group';
export type ConversationRole = 'owner' | 'admin' | 'member';
export type MessageType = 'text' | 'attachment' | 'system';

export interface PublicUser {
  id: string;
  email: string;
  handle: string;
  displayName: string;
  avatarColor: string;
  bio: string;
  createdAt: string;
}

export interface ConversationSummary {
  id: string;
  type: ConversationType;
  name: string;
  description: string;
  avatarColor: string;
  createdBy: string;
  lastMessageAt: string | null;
  createdAt: string;
  role: ConversationRole;
  muted: boolean;
  unreadCount: number;
  lastReadSeq: number;
  members: { id: string; displayName: string; handle: string; avatarColor: string; role: ConversationRole }[];
  lastMessage: MessagePreview | null;
}

export interface MessagePreview {
  id: string;
  senderId: string;
  senderName: string;
  body: string;
  type: MessageType;
  createdAt: string;
  deletedAt: string | null;
}

export interface MessageDTO {
  id: string;
  conversationId: string;
  seq: number;
  sender: { id: string; displayName: string; avatarColor: string };
  type: MessageType;
  body: string;
  clientId: string | null;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  replyTo: { id: string; body: string; senderName: string } | null;
  attachment: { id: string; name: string; mime: string; size: number; url: string } | null;
  reactions: { emoji: string; count: number; mine: boolean }[];
  deliveredToAll: boolean;
  readByAll: boolean;
}

export const SOCKET_EVENTS = {
  // client → server
  messageSend: 'message:send',
  typingStart: 'typing:start',
  typingStop: 'typing:stop',
  conversationRead: 'conversation:read',
  heartbeat: 'heartbeat',
  // server → client
  messageNew: 'message:new',
  messageUpdated: 'message:updated',
  messageReactions: 'message:reactions',
  messageRead: 'message:read',
  messageDelivered: 'message:delivered',
  conversationUpsert: 'conversation:upsert',
  conversationChanged: 'conversation:changed',
  conversationRemoved: 'conversation:removed',
  conversationTouch: 'conversation:touch',
  presenceUpdate: 'presence:update',
  typing: 'typing',
  typingSnapshot: 'typing:snapshot',
  notificationNew: 'notification:new',
  assistantReply: 'assistant:reply',
} as const;

export interface ApiError {
  error: { code: string; message: string; details?: unknown };
}
