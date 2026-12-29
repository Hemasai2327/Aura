import { io, type Socket } from "socket.io-client";
import type {
  DecryptedMessagePayload,
  EncryptedEnvelopeDTO,
  MessageEventDTO,
  ServerMessageEnvelope,
} from "@aura/contracts";
import { AlphaEnvelopeAdapter } from "@aura/crypto";
import { getClientConfig } from "../config/env";

export interface RealtimeMessageEvent {
  envelope: ServerMessageEnvelope;
  decrypted: DecryptedMessagePayload;
}

export class AuraRealtimeClient {
  private socket: Socket | null = null;
  private readonly crypto = new AlphaEnvelopeAdapter();

  connect(
    wsUrl: string | undefined,
    accessToken: string,
    userId: string,
    conversationId: string,
    localPrivateKeyB64: string,
    handlers: {
      onMessage: (event: RealtimeMessageEvent) => void;
      onMessageEvent?: (event: MessageEventDTO) => void;
      onDeviceRevoked?: (deviceId: string) => void;
    }
  ): void {
    if (process.env.EXPO_PUBLIC_DEMO_MODE === "true") {
      throw new Error("Demo builds must never connect to a live WebSocket API.");
    }
    const config = getClientConfig();
    if (config.demo) {
      throw new Error("Demo builds must never connect to a live WebSocket API.");
    }
    if (!accessToken || typeof accessToken !== "string") {
      throw new Error("Access token required to connect to realtime WebSocket API.");
    }
    this.disconnect();
    this.socket = io(wsUrl ?? config.socketUrl, {
      auth: { accessToken },
      transports: ["websocket"],
    });

    this.socket.on("connect", () => {
      this.socket?.emit("conversation.join", { conversationId });
    });

    this.socket.on("message.received", (envelope: ServerMessageEnvelope) => {
      if (envelope.senderUserId === userId) return;
      void (async () => {
        try {
          const decrypted = await this.crypto.decryptMessageEnvelope(
            {
              conversationId: envelope.conversationId,
              clientMsgId: envelope.clientMsgId,
              senderDeviceId: envelope.senderDeviceId,
              cipherVersion: envelope.cipherVersion,
              ciphertextB64: envelope.ciphertextB64,
              nonceB64: envelope.nonceB64,
              authTagB64: envelope.authTagB64,
              keyId: envelope.keyId,
              createdAtClient: envelope.createdAt,
            },
            localPrivateKeyB64
          );
          handlers.onMessage({ envelope, decrypted });
        } catch {
          // Ignore envelopes encrypted for another device key
        }
      })();
    });

    this.socket.on("message.event", (evt: MessageEventDTO) => {
      handlers.onMessageEvent?.(evt);
    });

    this.socket.on("device.revoked", (evt: { userId: string; deviceId: string }) => {
      handlers.onDeviceRevoked?.(evt.deviceId);
    });
  }

  sendEnvelope(envelope: EncryptedEnvelopeDTO): void {
    this.socket?.emit("message.send", envelope);
  }

  disconnect(): void {
    this.socket?.disconnect();
    this.socket = null;
  }
}

