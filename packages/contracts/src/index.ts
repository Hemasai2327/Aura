export const INTENT_LABELS = [
  "agreeing",
  "reassuring",
  "calm",
  "joking",
  "affectionate",
  "busy",
  "apologetic",
  "supportive",
  "serious",
  "neutral",
  "frustrated",
] as const;

export type IntentLabel = (typeof INTENT_LABELS)[number];

export interface IntentMetadata {
  label: IntentLabel;
  customText?: string;
  source: "user_confirmed";
  iconKey: string;
}

export type MessageSubtype =
  | "text"
  | "clarification_request"
  | "clarification_response"
  | "edit_revision"
  | "tombstone_delete";

export interface DecryptedMessagePayload {
  schemaVersion: 1;
  subtype: MessageSubtype;
  messageId: string;
  text: string;
  replyToMessageId?: string;
  intent?: IntentMetadata;
  animationId?: string;
  clarificationTargetId?: string;
  clarificationStatus?: "asked" | "answered" | "dismissed_silent";
  editedAt?: string;
}

export interface EncryptedEnvelopeDTO {
  conversationId: string;
  clientMsgId: string;
  senderDeviceId: string;
  cipherVersion: "alpha-envelope-v1" | "signal-dr-v1" | "mls-v1";
  ciphertextB64: string;
  nonceB64: string;
  authTagB64: string;
  keyId: string;
  createdAtClient: string;
}

export interface ServerMessageEnvelope {
  id: string;
  conversationId: string;
  clientMsgId: string;
  serverSeq: number;
  senderUserId: string;
  senderDeviceId: string;
  cipherVersion: EncryptedEnvelopeDTO["cipherVersion"];
  ciphertextB64: string;
  nonceB64: string;
  authTagB64: string;
  keyId: string;
  createdAt: string;
}

export type MoodVisibility = "only_me" | "selected_contacts" | "accepted_contacts";

export interface EncryptedMoodUpdateDTO {
  visibility: MoodVisibility;
  visibilityKeyId: string;
  ciphertextB64: string;
  nonceB64: string;
  expiresAt: string;
  allowedRecipientIds?: string[];
}

export interface ReportAbuseDTO {
  reportedUserId: string;
  reason: "harassment" | "coercion" | "impersonation" | "spam" | "other";
  messageFrankingProof?: {
    messageId: string;
    senderSignatureB64: string;
    userApprovedExcerpt: string;
    timestamp: string;
  };
}

export const ZERO_KNOWLEDGE_EVENTS = [
  "pair_invite_created",
  "pair_invite_accepted",
  "message_sent_ack",
  "message_delivered_count",
  "intent_attached_count",
  "clarify_request_count",
  "mood_updated_count",
  "camera_session_started",
  "camera_fallback_low_light",
] as const;

export type ZeroKnowledgeEventName = (typeof ZERO_KNOWLEDGE_EVENTS)[number];

export interface SocketEventMap {
  "message.send": EncryptedEnvelopeDTO;
  "message.accepted": { clientMsgId: string; messageId: string; serverSeq: number; createdAt: string };
  "message.received": ServerMessageEnvelope;
  "message.delivered": { messageId: string; conversationId: string; deliveredAt: string };
  "message.read": { messageId: string; conversationId: string; readAt: string };
  "typing.started": { conversationId: string; userId: string };
  "typing.stopped": { conversationId: string; userId: string };
  "presence.updated": { userId: string; status: "online" | "offline" };
  "connection.requested": { requestId: string; fromUserId: string };
  "connection.accepted": { conversationId: string; peerUserId: string };
  "mood.updated": { userId: string; visibilityKeyId: string; expiresAt: string };
  "device.revoked": { userId: string; deviceId: string };
}

export const CLARIFY_TEMPLATES = [
  "Quick check — are you okay with this, or just replying fast?",
  "Want to make sure I read your tone right. All good?",
  "No rush at all — should we talk this through later?",
] as const;

/**
 * Opaque push wake payload sent by AURA backend via APNs (mutable-content: 1)
 * or FCM (data-only message). Zero plaintext message or intent fields allowed.
 */
export interface EncryptedPushWakePayload {
  type: "aura.message.wake" | "aura.mood.wake";
  conversationId?: string;
  messageId?: string;
  senderUserId: string;
  senderDisplayName: string;
  cipherVersion: EncryptedEnvelopeDTO["cipherVersion"];
  ciphertextB64: string;
  nonceB64: string;
  authTagB64: string;
  keyId: string;
}

export interface LockScreenNotificationDisplay {
  title: string;
  body: string;
  isFallback: boolean;
}

export interface RegisterDTO {
  handle: string;
  emailHash: string;
  ageConfirmed18Plus: boolean;
  platform: "ios" | "android" | "web";
  identityKey: string;
  termsVersion?: string;
}

export interface CreateSessionDTO {
  identityAssertion: string;
  handle: string;
  platform: "ios" | "android" | "web";
  identityKey: string;
  deviceId?: string;
  nonce?: string;
  ageConfirmed18Plus: true;
  termsAccepted: true;
  privacyAccepted: true;
  termsVersion: string;
  privacyVersion: string;
  optionalCameraAccepted?: boolean;
}

export interface RefreshSessionDTO {
  refreshToken: string;
}

export interface LogoutSessionDTO {
  refreshToken?: string;
  revokeAllDevices?: boolean;
}

export interface AuthSessionResponse {
  userId: string;
  deviceId: string;
  sessionId: string;
  handle: string;
  identityKey: string;
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: string;
  refreshExpiresAt: string;
}

export interface ConversationParticipantSummary {
  userId: string;
  handle: string;
  joinedAt: string;
}

export interface ConversationSummary {
  id: string;
  nextSeq: number;
  createdAt: string;
  participants: ConversationParticipantSummary[];
}

export interface ConversationListResponse {
  conversations: ConversationSummary[];
  nextCursor: string | null;
}

export interface PeerPublicDeviceKey {
  deviceId: string;
  userId: string;
  platform: "ios" | "android" | "web";
  identityKey: string;
  createdAt: string;
}

export interface ConversationPeerKeysResponse {
  conversationId: string;
  devices: PeerPublicDeviceKey[];
}

export interface CreateDeletionRequestDTO {
  emailHash: string;
  handle?: string;
}

export interface DeletionRequestResponse {
  requestId: string;
  status: "pending_verification";
  expiresAt: string;
  message: string;
}

export interface DeletionReceipt {
  status: "deleted";
  deletedAt: string;
  retainedExceptions: string[];
}

export interface RegisterPushTokenDTO {
  token: string;
  platform?: "ios" | "android" | "web";
}

export * from "./schemas.js";
export * from "./events.js";
