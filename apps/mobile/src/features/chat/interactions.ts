import type { DecryptedMessagePayload, IntentLabel } from "@aura/contracts";

export const CLARIFY_COOLDOWN_MS = 30_000;

export interface ClarifyCooldownState {
  lastRequestedAtByConversation: Record<string, number>;
}

export interface ClarificationLocalState {
  dismissedIds: Record<string, true>;
}

export interface MessageDraftOptions {
  messageId: string;
  text: string;
  replyToMessageId?: string;
  intent?: IntentLabel;
  iconKey?: string;
  customIntentText?: string;
}

export function canRequestClarification(
  state: ClarifyCooldownState,
  conversationId: string,
  nowMs = Date.now()
): boolean {
  const lastRequestedAt = state.lastRequestedAtByConversation[conversationId];
  if (lastRequestedAt === undefined) {
    return true;
  }
  return nowMs - lastRequestedAt >= CLARIFY_COOLDOWN_MS;
}

export function recordClarificationRequest(
  state: ClarifyCooldownState,
  conversationId: string,
  nowMs = Date.now()
): ClarifyCooldownState {
  return {
    lastRequestedAtByConversation: {
      ...state.lastRequestedAtByConversation,
      [conversationId]: nowMs,
    },
  };
}

export function declineClarificationSilently(
  state: ClarificationLocalState,
  messageId: string
): { state: ClarificationLocalState; outboundEvent: null } {
  return {
    state: {
      dismissedIds: {
        ...state.dismissedIds,
        [messageId]: true,
      },
    },
    outboundEvent: null,
  };
}

export function buildMessageDraft(options: MessageDraftOptions): DecryptedMessagePayload {
  const payload: DecryptedMessagePayload = {
    schemaVersion: 1,
    subtype: "text",
    messageId: options.messageId,
    text: options.text,
  };

  if (options.replyToMessageId) {
    payload.replyToMessageId = options.replyToMessageId;
  }

  if (options.intent) {
    payload.intent = {
      label: options.intent,
      source: "user_confirmed",
      iconKey: options.iconKey ?? options.intent,
      ...(options.customIntentText ? { customText: options.customIntentText } : {}),
    };
  }

  return payload;
}
