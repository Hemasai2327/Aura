import {
  ConflictException,
  ForbiddenException,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from "@nestjs/websockets";
import type { Server, Socket } from "socket.io";
import {
  type MessageEventDTO,
  parseEnvelope,
  parseSocketJoinPayload,
  parseSocketTypingPayload,
  SchemaValidationError,
} from "@aura/contracts";
import { extractBearerToken } from "../auth/auth.guard";
import { DeviceService } from "../auth/device.service";
import type { Principal } from "../auth/principal";
import {
  RateLimitExceededException,
  RateLimitService,
} from "../auth/rate-limit.service";
import { SessionService } from "../auth/session.service";
import { isSocketOriginAllowed } from "../config/env";
import { MessagesService } from "../messages/messages.service";
import { PrismaService } from "../prisma.service";
import { OutboxWorker } from "./outbox-worker";

function extractSocketAccessToken(client: Socket): string | null {
  const authToken = client.handshake.auth?.accessToken;
  if (typeof authToken === "string" && authToken.trim().length > 0) {
    return authToken.trim();
  }
  return extractBearerToken(client.handshake.headers?.authorization);
}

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
export class ChatGateway implements OnGatewayInit, OnGatewayConnection {
  @WebSocketServer()
  server!: Server;

  constructor(
    private readonly messages: MessagesService,
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly devices: DeviceService,
    private readonly rateLimit: RateLimitService,
    @Optional() private readonly outboxWorker?: OutboxWorker
  ) {
    this.outboxWorker?.setPublisherIfUnset({
      publish: async (conversationId, event) => {
        this.publishMessageEvent(conversationId, event);
      },
    });
    this.sessions.registerRevocationListener?.((event) => {
      if (event.kind === "user") {
        this.disconnectUserSockets(event.userId);
      } else if (event.kind === "device") {
        this.disconnectDeviceSockets(event.userId, event.deviceId);
      } else if (event.kind === "session") {
        this.disconnectSessionSockets(event.sessionId);
      }
    });
  }

  publishMessageEvent(conversationId: string, event: MessageEventDTO): void {
    this.server?.to?.(`conv:${conversationId}`)?.emit?.("message.event", event);
  }

  private getPrincipal(client: Socket): Principal | null {
    const candidate = client.data?.principal as Principal | undefined;
    if (!candidate?.userId || !candidate?.deviceId || !candidate?.sessionId) {
      return null;
    }
    return candidate;
  }

  private async verifySocketSession(client: Socket, principal: Principal): Promise<boolean> {
    try {
      await this.sessions.assertSessionActive(principal.sessionId);
      return true;
    } catch {
      client.disconnect(true);
      return false;
    }
  }

  afterInit(server: Server): void {
    // Authenticate during Socket.IO handshake middleware so client.data.principal
    // and scoped rooms are ready before the client receives "connect".
    server.use(async (socket, next) => {
      const accessToken = extractSocketAccessToken(socket);
      if (!accessToken) {
        next(new Error("unauthorized"));
        return;
      }
      try {
        const principal = await this.sessions.authenticate(accessToken);
        await this.devices.assertActiveDevice(principal);
        socket.data.principal = principal;
        socket.join(`user:${principal.userId}`);
        socket.join(`device:${principal.userId}:${principal.deviceId}`);
        socket.join(`session:${principal.sessionId}`);
        next();
      } catch {
        next(new Error("unauthorized"));
      }
    });
  }

  async handleConnection(client: Socket): Promise<void> {
    if (this.getPrincipal(client)) {
      return;
    }
    const accessToken = extractSocketAccessToken(client);
    if (!accessToken) {
      client.disconnect(true);
      return;
    }

    try {
      const principal = await this.sessions.authenticate(accessToken);
      await this.devices.assertActiveDevice(principal);
      client.data.principal = principal;
      client.join(`user:${principal.userId}`);
      client.join(`device:${principal.userId}:${principal.deviceId}`);
      client.join(`session:${principal.sessionId}`);
    } catch {
      client.disconnect(true);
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

    const principal = this.getPrincipal(client);
    if (!principal) {
      client.disconnect(true);
      return { error: "unauthorized" };
    }

    if (!(await this.verifySocketSession(client, principal))) {
      return { error: "unauthorized" };
    }

    try {
      await this.devices.authorizeConversation(principal, payload.conversationId, "join");
    } catch {
      return { error: "forbidden" };
    }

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

  broadcastConversationPaired(
    conversationId: string,
    inviterId: string,
    redeemerId: string
  ) {
    this.server?.to?.(`user:${inviterId}`)?.emit?.("conversation.paired", {
      conversationId,
      peerUserId: redeemerId,
    });
    this.server?.to?.(`user:${redeemerId}`)?.emit?.("conversation.paired", {
      conversationId,
      peerUserId: inviterId,
    });
  }

  disconnectDeviceSockets(userId: string, deviceId: string) {
    const room = this.server?.in?.(`device:${userId}:${deviceId}`);
    if (room && typeof room.disconnectSockets === "function") {
      room.disconnectSockets(true);
    }
  }

  disconnectSessionSockets(sessionId: string) {
    const room = this.server?.in?.(`session:${sessionId}`);
    if (room && typeof room.disconnectSockets === "function") {
      room.disconnectSockets(true);
    }
  }

  disconnectUserSockets(userId: string) {
    const room = this.server?.in?.(`user:${userId}`);
    if (room && typeof room.disconnectSockets === "function") {
      room.disconnectSockets(true);
    }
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

    const principal = this.getPrincipal(client);
    if (!principal) {
      client.disconnect(true);
      return { error: "unauthorized" };
    }

    if (!(await this.verifySocketSession(client, principal))) {
      return { error: "unauthorized" };
    }

    try {
      await this.rateLimit.consume("messages.send", {
        userId: principal.userId,
        deviceId: principal.deviceId,
      });
    } catch (err) {
      if (err instanceof RateLimitExceededException) {
        return { error: "rate_limited", retryAfterSeconds: err.retryAfterSeconds };
      }
      if (err instanceof ServiceUnavailableException) {
        return { error: "service_unavailable" };
      }
      throw err;
    }

    try {
      this.devices.assertSenderDeviceMatches(principal, dto.senderDeviceId);
      await this.devices.authorizeConversation(principal, dto.conversationId, "send");
      const ack = await this.messages.submitMessage(principal, dto);
      client.emit("message.accepted", ack);
      if (this.outboxWorker) {
        await this.outboxWorker.publishPendingEvents().catch(() => {});
      }
      return { accepted: true, ...ack };
    } catch (err) {
      if (err instanceof ForbiddenException) {
        return { error: "forbidden" };
      }
      if (err instanceof ConflictException) {
        return { error: "conflict", statusCode: 409, message: err.message };
      }
      throw err;
    }
  }

  @SubscribeMessage("typing.started")
  async handleTypingStart(
    @ConnectedSocket() client: Socket,
    @MessageBody() rawPayload: unknown
  ) {
    return this.handleTypingEvent(client, rawPayload, "typing.started");
  }

  @SubscribeMessage("typing.stopped")
  async handleTypingStop(
    @ConnectedSocket() client: Socket,
    @MessageBody() rawPayload: unknown
  ) {
    return this.handleTypingEvent(client, rawPayload, "typing.stopped");
  }

  private async handleTypingEvent(
    client: Socket,
    rawPayload: unknown,
    eventName: "typing.started" | "typing.stopped"
  ) {
    let payload: { conversationId: string; userId: string };
    try {
      payload = parseSocketTypingPayload(rawPayload);
    } catch (err) {
      return {
        error: "validation_error",
        issues: err instanceof SchemaValidationError ? err.issues : ["Invalid payload"],
      };
    }

    const principal = this.getPrincipal(client);
    if (!principal) {
      client.disconnect(true);
      return { error: "unauthorized" };
    }

    if (!(await this.verifySocketSession(client, principal))) {
      return { error: "unauthorized" };
    }

    if (payload.userId !== principal.userId) {
      return { error: "forbidden" };
    }

    try {
      await this.rateLimit.consume("typing", {
        userId: principal.userId,
        deviceId: principal.deviceId,
      });
    } catch (err) {
      if (err instanceof RateLimitExceededException) {
        return { error: "rate_limited", retryAfterSeconds: err.retryAfterSeconds };
      }
      return { error: "service_unavailable" };
    }

    try {
      await this.devices.authorizeConversation(principal, payload.conversationId, "typing");
    } catch {
      return { error: "forbidden" };
    }

    this.server.to(`conv:${payload.conversationId}`).emit(eventName, {
      conversationId: payload.conversationId,
      userId: principal.userId,
    });
    return { ok: true };
  }
}
