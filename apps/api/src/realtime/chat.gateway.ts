import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from "@nestjs/websockets";
import type { Server, Socket } from "socket.io";
import type { EncryptedEnvelopeDTO } from "@aura/contracts";
import { MessagesService } from "../messages/messages.service";
import { PrismaService } from "../prisma.service";

@WebSocketGateway({ cors: { origin: true } })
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
    @MessageBody() payload: { conversationId: string }
  ) {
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
    @MessageBody() dto: EncryptedEnvelopeDTO
  ) {
    const senderUserId = String(client.handshake.auth?.userId ?? "");
    const envelope = await this.messages.storeEncryptedEnvelope(senderUserId, dto);
    client.emit("message.accepted", {
      clientMsgId: envelope.clientMsgId,
      messageId: envelope.id,
      serverSeq: envelope.serverSeq,
      createdAt: envelope.createdAt,
    });
    this.server.to(`conv:${dto.conversationId}`).emit("message.received", envelope);
  }

  @SubscribeMessage("typing.started")
  handleTypingStart(@MessageBody() payload: { conversationId: string; userId: string }) {
    this.server.to(`conv:${payload.conversationId}`).emit("typing.started", payload);
  }

  @SubscribeMessage("typing.stopped")
  handleTypingStop(@MessageBody() payload: { conversationId: string; userId: string }) {
    this.server.to(`conv:${payload.conversationId}`).emit("typing.stopped", payload);
  }
}
