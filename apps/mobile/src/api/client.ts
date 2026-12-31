import type {
  AuthSessionResponse,
  ConversationListResponse,
  ConversationPeerKeysResponse,
  ConversationSummary,
  CreateSessionDTO,
  DecryptedMessagePayload,
  DeletionReceipt,
  EncryptedEnvelopeDTO,
  EncryptedMoodUpdateDTO,
  LogoutSessionDTO,
  MessageAck,
  MessageReceiptResponse,
  MessageSyncResponse,
  MoodVisibility,
  ReceiptStatus,
  ReportAbuseDTO,
  ServerMessageEnvelope,
} from "@aura/contracts";
import { AlphaEnvelopeAdapter } from "@aura/crypto";
import {
  enqueueOutboxEnvelope,
  listOutboxEnvelopes,
  removeOutboxEnvelope,
} from "../storage/localDb";
import { getClientConfig } from "../config/env";

function assertNotDemoMode(baseUrl?: string): void {
  if (process.env.EXPO_PUBLIC_DEMO_MODE === "true") {
    throw new Error("Demo builds must never connect to a live API.");
  }
  const config = getClientConfig();
  if (config.demo || baseUrl?.trim() === "offline://demo") {
    throw new Error("Demo builds must never connect to a live API.");
  }
}

function isEncryptedEnvelopeJson(raw: string): boolean {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return false;
    }
    if (parsed.pendingDraft === true || "draft" in parsed) {
      return false;
    }
    return (
      typeof parsed.conversationId === "string" &&
      typeof parsed.clientMsgId === "string" &&
      typeof parsed.senderDeviceId === "string" &&
      typeof parsed.cipherVersion === "string" &&
      typeof parsed.ciphertextB64 === "string" &&
      typeof parsed.nonceB64 === "string" &&
      typeof parsed.authTagB64 === "string" &&
      typeof parsed.keyId === "string"
    );
  } catch {
    return false;
  }
}

export class AuraApiClient {
  private readonly crypto = new AlphaEnvelopeAdapter();
  private readonly baseUrl: string;

  constructor(
    private readonly deviceId: string,
    private readonly accessToken: string,
    baseUrl?: string
  ) {
    assertNotDemoMode(baseUrl);
    if (!accessToken || accessToken.trim().length < 32) {
      throw new Error("Verified Bearer access token is required.");
    }
    this.baseUrl = baseUrl ?? getClientConfig().apiBaseUrl;
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.accessToken}`,
        ...(init?.headers ?? {}),
      },
    });
    if (!res.ok) {
      throw new Error(`AURA API ${res.status}: ${await res.text()}`);
    }
    return (await res.json()) as T;
  }

  async sendEnvelope(
    envelope: EncryptedEnvelopeDTO,
    options?: { signal?: AbortSignal }
  ): Promise<MessageAck> {
    const ack = await this.request<ServerMessageEnvelope>("/messages", {
      method: "POST",
      body: JSON.stringify(envelope),
      signal: options?.signal,
    });
    return {
      messageId: ack.id,
      clientMsgId: ack.clientMsgId,
      eventSeq: ack.serverSeq,
      serverSeq: ack.serverSeq,
      acceptedAt: ack.createdAt,
    };
  }

  async sendEncryptedMessage(
    conversationId: string,
    clientMsgId: string,
    peerPublicKeyB64: string,
    payload: DecryptedMessagePayload
  ): Promise<ServerMessageEnvelope | null> {
    const envelope = await this.crypto.encryptMessageEnvelope(
      conversationId,
      clientMsgId,
      this.deviceId,
      peerPublicKeyB64,
      payload
    );

    // Durable local queue first so offline sends survive app restarts
    await enqueueOutboxEnvelope(clientMsgId, conversationId, JSON.stringify(envelope));

    try {
      const ack = await this.request<ServerMessageEnvelope>("/messages", {
        method: "POST",
        body: JSON.stringify(envelope),
      });
      await removeOutboxEnvelope(clientMsgId);
      return ack;
    } catch {
      return null;
    }
  }

  async flushOutbox(): Promise<number> {
    const pending = await listOutboxEnvelopes();
    let flushed = 0;
    for (const item of pending) {
      if (!isEncryptedEnvelopeJson(item.envelopeJson)) {
        // Never transmit malformed JSON or unencrypted draft sentinels
        continue;
      }
      try {
        await this.request<ServerMessageEnvelope>("/messages", {
          method: "POST",
          body: item.envelopeJson,
        });
        await removeOutboxEnvelope(item.clientMsgId);
        flushed += 1;
      } catch {
        break;
      }
    }
    return flushed;
  }

  syncMessageEvents(
    conversationId: string,
    afterSeq: number,
    limit?: number,
    options?: { signal?: AbortSignal }
  ): Promise<MessageSyncResponse> {
    const query = new URLSearchParams({
      conversationId,
      afterSeq: String(afterSeq),
    });
    if (limit !== undefined) {
      query.set("limit", String(limit));
    }
    return this.request<MessageSyncResponse>(`/messages/sync?${query.toString()}`, {
      signal: options?.signal,
    });
  }

  async syncAndDecrypt(
    conversationId: string,
    afterSeq: number,
    localPrivateKeyB64: string
  ): Promise<Array<{ envelope: ServerMessageEnvelope; decrypted: DecryptedMessagePayload }>> {
    const syncResponse = await this.syncMessageEvents(conversationId, afterSeq);
    const out: Array<{ envelope: ServerMessageEnvelope; decrypted: DecryptedMessagePayload }> = [];
    for (const event of syncResponse.events) {
      if (event.eventType === "tombstone") {
        continue;
      }
      const decrypted = await this.crypto.decryptMessageEnvelope(
        {
          conversationId: event.conversationId,
          clientMsgId: event.clientMsgId,
          senderDeviceId: event.senderDeviceId,
          cipherVersion: event.cipherVersion,
          ciphertextB64: event.ciphertextB64,
          nonceB64: event.nonceB64,
          authTagB64: event.authTagB64,
          keyId: event.keyId,
          createdAtClient: event.createdAt,
        },
        localPrivateKeyB64
      );
      const envelope: ServerMessageEnvelope = {
        id: event.messageId,
        conversationId: event.conversationId,
        clientMsgId: event.clientMsgId,
        serverSeq: event.eventSeq,
        senderUserId: event.senderUserId,
        senderDeviceId: event.senderDeviceId,
        cipherVersion: event.cipherVersion,
        ciphertextB64: event.ciphertextB64,
        nonceB64: event.nonceB64,
        authTagB64: event.authTagB64,
        keyId: event.keyId,
        createdAt: event.createdAt,
      };
      out.push({ envelope, decrypted });
    }
    return out;
  }

  createInvite(): Promise<{ inviteUrl: string; expiresAt: string }> {
    return this.request("/invites", { method: "POST" });
  }

  static async createSession(
    baseUrl: string,
    payload: CreateSessionDTO
  ): Promise<AuthSessionResponse> {
    assertNotDemoMode(baseUrl);

    const res = await fetch(`${baseUrl}/auth/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(`AURA Auth ${res.status}: ${await res.text()}`);
    }
    return (await res.json()) as AuthSessionResponse;
  }

  static async refreshSession(
    baseUrl: string,
    refreshToken: string
  ): Promise<Omit<AuthSessionResponse, "handle" | "identityKey">> {
    assertNotDemoMode(baseUrl);

    const res = await fetch(`${baseUrl}/auth/refresh`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken }),
    });
    if (!res.ok) {
      throw new Error(`AURA Refresh ${res.status}: ${await res.text()}`);
    }
    return (await res.json()) as Omit<AuthSessionResponse, "handle" | "identityKey">;
  }

  logout(body: LogoutSessionDTO = {}): Promise<{ status: "logged_out" }> {
    return this.request("/auth/logout", {
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  getActiveDevices(userId: string): Promise<{
    userId: string;
    devices: Array<{
      id: string;
      platform: "ios" | "android" | "web";
      identityKey: string;
      createdAt: string;
    }>;
  }> {
    return this.request(`/auth/devices/${encodeURIComponent(userId)}`);
  }

  revokeDevice(deviceId: string): Promise<{ status: string; deviceId: string }> {
    return this.request(`/devices/${encodeURIComponent(deviceId)}`, {
      method: "DELETE",
    });
  }

  editMessage(
    messageId: string,
    dto: Pick<EncryptedEnvelopeDTO, "ciphertextB64" | "nonceB64" | "authTagB64" | "keyId">
  ): Promise<ServerMessageEnvelope> {
    return this.request<ServerMessageEnvelope>(
      `/messages/${encodeURIComponent(messageId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(dto),
      }
    );
  }

  deleteMessage(
    messageId: string,
    dto?: Partial<
      Pick<EncryptedEnvelopeDTO, "ciphertextB64" | "nonceB64" | "authTagB64" | "keyId">
    >
  ): Promise<{ id: string; status: "tombstoned" }> {
    return this.request<{ id: string; status: "tombstoned" }>(
      `/messages/${encodeURIComponent(messageId)}`,
      {
        method: "DELETE",
        ...(dto !== undefined ? { body: JSON.stringify(dto) } : {}),
      }
    );
  }

  recordReceipt(
    messageId: string,
    status: ReceiptStatus,
    shareReadReceipts?: boolean
  ): Promise<MessageReceiptResponse> {
    return this.request<MessageReceiptResponse>(
      `/messages/${encodeURIComponent(messageId)}/receipt`,
      {
        method: "POST",
        body: JSON.stringify({
          status,
          ...(shareReadReceipts !== undefined ? { shareReadReceipts } : {}),
        }),
      }
    );
  }

  listConversations(params?: {
    cursor?: string;
    limit?: number;
  }): Promise<ConversationListResponse> {
    const query = new URLSearchParams();
    if (params?.cursor) query.set("cursor", params.cursor);
    if (params?.limit !== undefined) query.set("limit", String(params.limit));
    const qs = query.toString();
    return this.request<ConversationListResponse>(`/conversations${qs ? `?${qs}` : ""}`);
  }

  getConversation(conversationId: string): Promise<ConversationSummary> {
    return this.request<ConversationSummary>(
      `/conversations/${encodeURIComponent(conversationId)}`
    );
  }

  getConversationPeerKeys(conversationId: string): Promise<ConversationPeerKeysResponse> {
    return this.request<ConversationPeerKeysResponse>(
      `/conversations/${encodeURIComponent(conversationId)}/peer-keys`
    );
  }

  async getPeerIdentityKey(conversationId: string): Promise<string | null> {
    const res = await this.getConversationPeerKeys(conversationId);
    return res.devices[0]?.identityKey ?? null;
  }

  redeemInvite(token: string): Promise<{ conversationId: string; peerUserId: string }> {
    return this.request(`/invites/${encodeURIComponent(token)}/redeem`, { method: "POST" });
  }

  publishMood(
    dto: EncryptedMoodUpdateDTO
  ): Promise<{
    status: string;
    visibility: MoodVisibility;
    visibilityKeyId: string;
    expiresAt: string;
  }> {
    return this.request("/moods", { method: "POST", body: JSON.stringify(dto) });
  }

  updateMood(dto: EncryptedMoodUpdateDTO): Promise<{ status: string; expiresAt: string }> {
    return this.publishMood(dto);
  }

  getMood(ownerUserId: string): Promise<{
    userId: string;
    visibility: MoodVisibility;
    visibilityKeyId: string;
    ciphertextB64: string;
    nonceB64: string;
    expiresAt: string;
  }> {
    return this.request(`/moods/${encodeURIComponent(ownerUserId)}`);
  }

  blockUser(blockedId: string): Promise<{ status: string }> {
    return this.request(`/blocks/${encodeURIComponent(blockedId)}`, { method: "POST" });
  }

  unblockUser(blockedId: string): Promise<{ status: string; blockedId: string }> {
    return this.request(`/blocks/${encodeURIComponent(blockedId)}`, { method: "DELETE" });
  }

  reportAbuse(dto: ReportAbuseDTO): Promise<{ reportId: string; status: string }> {
    return this.request("/reports", { method: "POST", body: JSON.stringify(dto) });
  }

  deleteAccount(): Promise<DeletionReceipt> {
    return this.request<DeletionReceipt>("/account", { method: "DELETE" });
  }
}

