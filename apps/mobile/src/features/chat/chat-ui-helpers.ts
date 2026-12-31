import type { IntentLabel } from "@aura/contracts";
import type { LocalMessage, LocalMessageStatus } from "./message-state";

export interface UiConversationMessage {
  id: string;
  clientMsgId: string;
  serverId?: string;
  sender: "me" | "peer";
  text: string;
  intent?: IntentLabel;
  replyToMessageId?: string;
  edited?: boolean;
  deleted?: boolean;
  isClarificationRequest?: boolean;
  status?: LocalMessageStatus;
  errorMessage?: string;
  createdAt: number;
}

export function formatMessageStatusLabel(status: LocalMessageStatus): string {
  switch (status) {
    case "pending":
      return "Queued";
    case "encrypting":
      return "Encrypting…";
    case "sending":
      return "Sending…";
    case "sent":
      return "✓ Sent";
    case "delivered":
      return "✓✓ Delivered";
    case "read":
      return "✓✓ Read";
    case "failed":
      return "Failed";
  }
}

export function localMessageToUi(msg: LocalMessage): UiConversationMessage {
  const deleted = msg.tombstoned || msg.text === "Message deleted";
  return {
    id: msg.serverId ?? msg.clientMsgId,
    clientMsgId: msg.clientMsgId,
    serverId: msg.serverId,
    sender: msg.sender,
    text: deleted ? "Message deleted" : msg.text,
    intent: deleted ? undefined : msg.intent,
    replyToMessageId: msg.replyToMessageId,
    edited: msg.version > 1 && !deleted ? true : undefined,
    deleted: deleted || undefined,
    status: msg.sender === "me" ? msg.status : undefined,
    errorMessage: msg.errorMessage,
    createdAt: msg.createdAt,
  };
}

export function canRetryMessageStatus(status?: LocalMessageStatus): boolean {
  return status === "pending" || status === "failed";
}

export function countPendingOrFailedMessages(messages: LocalMessage[]): number {
  return messages.filter(
    (m) => m.sender === "me" && !m.tombstoned && (m.status === "pending" || m.status === "failed")
  ).length;
}
