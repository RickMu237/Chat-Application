/**
 * Event catalog — the single source of truth for domain events exchanged
 * between modules and background workers (blueprint §10 / docs/event-catalog.md).
 */

export interface DomainEventMap {
  'user.registered': { userId: string; email: string; displayName: string };
  'conversation.created': {
    conversationId: string;
    type: 'direct' | 'group';
    actorId: string;
    memberIds: string[];
    name: string | null;
  };
  'conversation.member_added': {
    conversationId: string;
    actorId: string;
    memberIds: string[];
  };
  'conversation.member_removed': {
    conversationId: string;
    actorId: string;
    memberId: string;
    reason: 'left' | 'removed';
  };
  'message.created': {
    messageId: string;
    conversationId: string;
    senderId: string;
    senderName: string;
    preview: string;
    memberIds: string[];
    createdAt: string;
  };
  'message.read': {
    conversationId: string;
    userId: string;
    upToMessageId: string;
  };
  'notification.dispatch': {
    notificationId: string;
    userId: string;
    channel: 'push' | 'email' | 'in-app';
  };
}

export type DomainEventName = keyof DomainEventMap;

export interface Envelope<K extends DomainEventName = DomainEventName> {
  id: string;
  name: K;
  occurredAt: string;
  correlationId?: string;
  payload: DomainEventMap[K];
}

export const EVENTS: DomainEventName[] = [
  'user.registered',
  'conversation.created',
  'conversation.member_added',
  'conversation.member_removed',
  'message.created',
  'message.read',
  'notification.dispatch',
];
