import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from "@nestjs/websockets";
import type { Server, Socket } from "socket.io";
import type { EncryptedEnvelopeDTO } from "@aura/contracts";
import { MessagesService } from "../messages/messages.service";

@WebSocketGateway({ cors: { origin: true } })
export class ChatGateway {
  @WebSocketServer()
  server!: Server;

  constructor(private readonly messages: MessagesService) {}

  @SubscribeMessage("conversation.join")
  handleJoin(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { conversationId: string }
  ) {
    client.join(`conv:${payload.conversationId}`);
    return { joined: payload.conversationId };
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
