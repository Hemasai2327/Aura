import type { EncryptedEnvelopeDTO } from "./index.js";

export type MessageEventType = "create" | "edit" | "tombstone";

export interface MessageEventDTO {
  eventId: string;
  conversationId: string;
  messageId: string;
  clientMsgId: string;
  eventSeq: number;
  eventType: MessageEventType;
  version: number;
  senderUserId: string;
  senderDeviceId: string;
  cipherVersion: EncryptedEnvelopeDTO["cipherVersion"];
  ciphertextB64: string;
  nonceB64: string;
  authTagB64: string;
  keyId: string;
  deletedAt: string | null;
  createdAt: string;
}

export interface MessageAck {
  messageId: string;
  clientMsgId: string;
  eventSeq: number;
  serverSeq: number;
  acceptedAt: string;
}

export interface MessageSyncResponse {
  events: MessageEventDTO[];
  latestEventSeq: number;
  resyncRequired: boolean;
}
