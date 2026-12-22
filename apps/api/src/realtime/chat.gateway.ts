import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from "@nestjs/websockets";
import type { Server, Socket } from "socket.io";
import {
  parseEnvelope,
  parseSocketJoinPayload,
  parseSocketTypingPayload,
  SchemaValidationError,
} from "@aura/contracts";
import { isSocketOriginAllowed } from "../config/env";
import { MessagesService } from "../messages/messages.service";
import { PrismaService } from "../prisma.service";

@WebSocketGateway({
  cors: {
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      if (isSocketOriginAllowed(origin, process.env)) {
        callback(null, true);
      } else {
        callback(new Error("Origin not allowed by CORS."), false);
      }
    },
  },
})
export class ChatGateway implements OnGatewayConnection {
  @WebSocketServer()
  server!: Server;

  constructor(
    private readonly messages: MessagesService,
    private readonly prisma: PrismaService
  ) {}

  handleConnection(client: Socket) {
    const userId = String(client.handshake.auth?.userId ?? "");
    if (userId) {
      client.join(`user:${userId}`);
    }
  }

  @SubscribeMessage("conversation.join")
  async handleJoin(
    @ConnectedSocket() client: Socket,
    @MessageBody() rawPayload: unknown
  ) {
    let payload: { conversationId: string };
    try {
      payload = parseSocketJoinPayload(rawPayload);
    } catch (err) {
      return {
        error: "validation_error",
        issues: err instanceof SchemaValidationError ? err.issues : ["Invalid payload"],
      };
    }

    const userId = String(client.handshake.auth?.userId ?? "");
    if (!userId) return { error: "unauthorized" };
    const member = await this.prisma.conversationMember.findUnique({
      where: { conversationId_userId: { conversationId: payload.conversationId, userId } },
    });
    if (!member) return { error: "forbidden" };
    client.join(`conv:${payload.conversationId}`);
    return { joined: payload.conversationId };
  }

  async evictBlockedPair(userA: string, userB: string) {
    const shared = await this.prisma.conversation.findMany({
      where: {
        AND: [
          { members: { some: { userId: userA } } },
          { members: { some: { userId: userB } } },
        ],
      },
      select: { id: true },
    });
    for (const conv of shared) {
      this.server.in(`user:${userA}`).socketsLeave(`conv:${conv.id}`);
      this.server.in(`user:${userB}`).socketsLeave(`conv:${conv.id}`);
    }
  }

  broadcastDeviceRevoked(userId: string, deviceId: string) {
    this.server.to(`user:${userId}`).emit("device.revoked", { userId, deviceId });
  }

  @SubscribeMessage("message.send")
  async handleSend(
    @ConnectedSocket() client: Socket,
    @MessageBody() rawDto: unknown
  ) {
    let dto;
    try {
      dto = parseEnvelope(rawDto);
    } catch (err) {
      return {
        error: "validation_error",
        statusCode: err instanceof SchemaValidationError ? err.statusCode : 400,
        issues: err instanceof SchemaValidationError ? err.issues : ["Invalid envelope"],
      };
    }

    const senderUserId = String(client.handshake.auth?.userId ?? "");
    const envelope = await this.messages.storeEncryptedEnvelope(senderUserId, dto);
    client.emit("message.accepted", {
      clientMsgId: envelope.clientMsgId,
      messageId: envelope.id,
      serverSeq: envelope.serverSeq,
      createdAt: envelope.createdAt,
    });
    this.server.to(`conv:${dto.conversationId}`).emit("message.received", envelope);
    return { accepted: true };
  }

  @SubscribeMessage("typing.started")
  handleTypingStart(@MessageBody() rawPayload: unknown) {
    let payload;
    try {
      payload = parseSocketTypingPayload(rawPayload);
    } catch (err) {
      return {
        error: "validation_error",
        issues: err instanceof SchemaValidationError ? err.issues : ["Invalid payload"],
      };
    }
    this.server.to(`conv:${payload.conversationId}`).emit("typing.started", payload);
    return { ok: true };
  }

  @SubscribeMessage("typing.stopped")
  handleTypingStop(@MessageBody() rawPayload: unknown) {
    let payload;
    try {
      payload = parseSocketTypingPayload(rawPayload);
    } catch (err) {
      return {
        error: "validation_error",
        issues: err instanceof SchemaValidationError ? err.issues : ["Invalid payload"],
      };
    }
    this.server.to(`conv:${payload.conversationId}`).emit("typing.stopped", payload);
    return { ok: true };
  }
}
