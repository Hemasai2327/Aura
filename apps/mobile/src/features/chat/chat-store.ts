import {
  advanceMessageStatus,
  type LocalMessage,
  type OutboxEntry,
} from "./message-state";

export interface ConversationChatState {
  conversationId: string;
  messages: LocalMessage[];
  lastAppliedEventSeq: number;
  appliedEventIds: string[];
  outbox: OutboxEntry[];
  unreadCount: number;
}

export interface ChatStoreSnapshot {
  conversations: Record<string, ConversationChatState>;
}

export interface ChatStore {
  getConversation(conversationId: string): ConversationChatState;
  getMessages(conversationId: string): LocalMessage[];
  findMessage(
    conversationId: string,
    key: { clientMsgId?: string; serverId?: string }
  ): LocalMessage | undefined;
  upsertMessage(
    message: LocalMessage,
    options?: { allowPreSentRetryReset?: boolean }
  ): LocalMessage;
  getLastAppliedEventSeq(conversationId: string): number;
  setLastAppliedEventSeq(conversationId: string, seq: number): void;
  hasAppliedEvent(conversationId: string, eventId: string): boolean;
  markEventApplied(conversationId: string, eventId: string, eventSeq?: number): void;
  upsertOutboxEntry(entry: OutboxEntry): void;
  removeOutboxEntry(conversationId: string, clientMsgId: string): void;
  getOutbox(conversationId?: string): OutboxEntry[];
  getConversationIdsWithOutbox(): string[];
  getUnreadCount(conversationId: string): number;
  incrementUnread(conversationId: string): number;
  resetUnread(conversationId: string): void;
  snapshot(): ChatStoreSnapshot;
  restore(snapshot: ChatStoreSnapshot): void;
  clear(): void;
}

export function detectEventGap(lastAppliedEventSeq: number, nextEventSeq: number): boolean {
  if (!Number.isFinite(nextEventSeq)) {
    return false;
  }
  const normalizedLast = Math.max(0, Math.floor(lastAppliedEventSeq));
  return nextEventSeq > normalizedLast + 1;
}

function emptyConversationState(conversationId: string): ConversationChatState {
  return {
    conversationId,
    messages: [],
    lastAppliedEventSeq: 0,
    appliedEventIds: [],
    outbox: [],
    unreadCount: 0,
  };
}

function cloneConversationState(state: ConversationChatState): ConversationChatState {
  return {
    conversationId: state.conversationId,
    messages: state.messages.map((m) => ({ ...m })),
    lastAppliedEventSeq: state.lastAppliedEventSeq,
    appliedEventIds: [...state.appliedEventIds],
    outbox: state.outbox.map((entry) => ({
      ...entry,
      draft: { ...entry.draft },
    })),
    unreadCount: state.unreadCount,
  };
}

function sortMessages(messages: LocalMessage[]): void {
  messages.sort((a, b) => {
    if (a.eventSeq !== undefined && b.eventSeq !== undefined && a.eventSeq !== b.eventSeq) {
      return a.eventSeq - b.eventSeq;
    }
    if (a.createdAt !== b.createdAt) {
      return a.createdAt - b.createdAt;
    }
    return a.clientMsgId.localeCompare(b.clientMsgId);
  });
}

function sortOutbox(outbox: OutboxEntry[]): void {
  outbox.sort((a, b) => {
    if (a.createdAt !== b.createdAt) {
      return a.createdAt - b.createdAt;
    }
    return a.clientMsgId.localeCompare(b.clientMsgId);
  });
}

export function createChatStore(initialSnapshot?: ChatStoreSnapshot): ChatStore {
  const conversations = new Map<string, ConversationChatState>();
  const appliedEventSets = new Map<string, Set<string>>();

  function ensureConversation(conversationId: string): ConversationChatState {
    let state = conversations.get(conversationId);
    if (!state) {
      state = emptyConversationState(conversationId);
      conversations.set(conversationId, state);
      appliedEventSets.set(conversationId, new Set());
    }
    return state;
  }

  function restoreSnapshot(snapshot: ChatStoreSnapshot): void {
    conversations.clear();
    appliedEventSets.clear();
    for (const [conversationId, raw] of Object.entries(snapshot.conversations ?? {})) {
      const cloned = cloneConversationState({
        conversationId: raw.conversationId || conversationId,
        messages: raw.messages ?? [],
        lastAppliedEventSeq: raw.lastAppliedEventSeq ?? 0,
        appliedEventIds: raw.appliedEventIds ?? [],
        outbox: raw.outbox ?? [],
        unreadCount: raw.unreadCount ?? 0,
      });
      sortMessages(cloned.messages);
      sortOutbox(cloned.outbox);
      conversations.set(cloned.conversationId, cloned);
      appliedEventSets.set(cloned.conversationId, new Set(cloned.appliedEventIds));
    }
  }

  if (initialSnapshot) {
    restoreSnapshot(initialSnapshot);
  }

  return {
    getConversation(conversationId: string): ConversationChatState {
      return cloneConversationState(ensureConversation(conversationId));
    },

    getMessages(conversationId: string): LocalMessage[] {
      return ensureConversation(conversationId).messages.map((m) => ({ ...m }));
    },

    findMessage(
      conversationId: string,
      key: { clientMsgId?: string; serverId?: string }
    ): LocalMessage | undefined {
      const state = ensureConversation(conversationId);
      const found = state.messages.find(
        (m) =>
          (key.serverId && m.serverId === key.serverId) ||
          (key.clientMsgId && m.clientMsgId === key.clientMsgId)
      );
      return found ? { ...found } : undefined;
    },

    upsertMessage(
      incoming: LocalMessage,
      options?: { allowPreSentRetryReset?: boolean }
    ): LocalMessage {
      const state = ensureConversation(incoming.conversationId);
      const idx = state.messages.findIndex(
        (m) =>
          (incoming.serverId && m.serverId === incoming.serverId) ||
          m.clientMsgId === incoming.clientMsgId
      );

      if (idx === -1) {
        const stored: LocalMessage = { ...incoming };
        state.messages.push(stored);
        sortMessages(state.messages);
        return { ...stored };
      }

      const existing = state.messages[idx];
      if (!existing) {
        const stored: LocalMessage = { ...incoming };
        state.messages.push(stored);
        sortMessages(state.messages);
        return { ...stored };
      }
      const tombstoned = existing.tombstoned || incoming.tombstoned;
      const canResetPreSent =
        options?.allowPreSentRetryReset === true &&
        !existing.tombstoned &&
        incoming.status === "pending" &&
        (existing.status === "encrypting" || existing.status === "sending");
      const mergedStatus = canResetPreSent
        ? "pending"
        : advanceMessageStatus(existing.status, incoming.status, {
            tombstoned: existing.tombstoned,
          });

      const merged: LocalMessage = {
        ...existing,
        ...incoming,
        clientMsgId: existing.clientMsgId,
        serverId: incoming.serverId ?? existing.serverId,
        eventSeq:
          incoming.eventSeq !== undefined
            ? Math.max(existing.eventSeq ?? 0, incoming.eventSeq)
            : existing.eventSeq,
        version: Math.max(existing.version, incoming.version),
        tombstoned,
        deletedAt: tombstoned ? (existing.deletedAt ?? incoming.deletedAt ?? null) : null,
        text: tombstoned ? "" : incoming.text,
        intent: tombstoned ? undefined : incoming.intent,
        status: mergedStatus,
        createdAt: Math.min(existing.createdAt, incoming.createdAt),
        updatedAt: Math.max(existing.updatedAt, incoming.updatedAt),
      };

      state.messages[idx] = merged;
      sortMessages(state.messages);
      return { ...merged };
    },

    getLastAppliedEventSeq(conversationId: string): number {
      return ensureConversation(conversationId).lastAppliedEventSeq;
    },

    setLastAppliedEventSeq(conversationId: string, seq: number): void {
      const state = ensureConversation(conversationId);
      if (Number.isFinite(seq) && seq > state.lastAppliedEventSeq) {
        state.lastAppliedEventSeq = seq;
      }
    },

    hasAppliedEvent(conversationId: string, eventId: string): boolean {
      ensureConversation(conversationId);
      return appliedEventSets.get(conversationId)?.has(eventId) ?? false;
    },

    markEventApplied(conversationId: string, eventId: string, eventSeq?: number): void {
      const state = ensureConversation(conversationId);
      let seen = appliedEventSets.get(conversationId);
      if (!seen) {
        seen = new Set();
        appliedEventSets.set(conversationId, seen);
      }
      if (!seen.has(eventId)) {
        seen.add(eventId);
        state.appliedEventIds.push(eventId);
      }
      if (eventSeq !== undefined && Number.isFinite(eventSeq) && eventSeq > state.lastAppliedEventSeq) {
        state.lastAppliedEventSeq = eventSeq;
      }
    },

    upsertOutboxEntry(entry: OutboxEntry): void {
      const state = ensureConversation(entry.conversationId);
      const copy: OutboxEntry = {
        ...entry,
        draft: { ...entry.draft },
      };
      const idx = state.outbox.findIndex((item) => item.clientMsgId === entry.clientMsgId);
      if (idx === -1) {
        state.outbox.push(copy);
      } else {
        state.outbox[idx] = copy;
      }
      sortOutbox(state.outbox);
    },

    removeOutboxEntry(conversationId: string, clientMsgId: string): void {
      const state = ensureConversation(conversationId);
      const idx = state.outbox.findIndex((item) => item.clientMsgId === clientMsgId);
      if (idx !== -1) {
        state.outbox.splice(idx, 1);
      }
    },

    getOutbox(conversationId?: string): OutboxEntry[] {
      if (conversationId !== undefined) {
        return ensureConversation(conversationId).outbox.map((entry) => ({
          ...entry,
          draft: { ...entry.draft },
        }));
      }

      const all: OutboxEntry[] = [];
      for (const state of conversations.values()) {
        for (const entry of state.outbox) {
          all.push({
            ...entry,
            draft: { ...entry.draft },
          });
        }
      }
      sortOutbox(all);
      return all;
    },

    getConversationIdsWithOutbox(): string[] {
      const ids: string[] = [];
      for (const [conversationId, state] of conversations.entries()) {
        if (state.outbox.length > 0) {
          ids.push(conversationId);
        }
      }
      return ids;
    },

    getUnreadCount(conversationId: string): number {
      return ensureConversation(conversationId).unreadCount;
    },

    incrementUnread(conversationId: string): number {
      const state = ensureConversation(conversationId);
      state.unreadCount += 1;
      return state.unreadCount;
    },

    resetUnread(conversationId: string): void {
      const state = ensureConversation(conversationId);
      state.unreadCount = 0;
    },

    snapshot(): ChatStoreSnapshot {
      const serialized: Record<string, ConversationChatState> = {};
      for (const [conversationId, state] of conversations.entries()) {
        serialized[conversationId] = cloneConversationState(state);
      }
      return { conversations: serialized };
    },

    restore(snapshot: ChatStoreSnapshot): void {
      restoreSnapshot(snapshot);
    },

    clear(): void {
      conversations.clear();
      appliedEventSets.clear();
    },
  };
}
