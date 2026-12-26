import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type {
  EncryptedEnvelopeDTO,
  MessageEventDTO,
  MessageEventType,
  MessageSyncResponse,
} from "@aura/contracts";
import { PrismaService } from "../prisma.service";

export interface AppendMessageEventInput {
  conversationId: string;
  messageId: string;
  clientMsgId: string;
  eventSeq?: number;
  eventType: MessageEventType;
  version: number;
  senderUserId: string;
  senderDeviceId: string;
  cipherVersion: string;
  ciphertextB64: string;
  nonceB64: string;
  authTagB64: string;
  keyId: string;
  deletedAt?: Date | null;
  createdAt?: Date;
}

export interface MessageEventRow {
  id: string;
  conversationId: string;
  messageId: string;
  clientMsgId: string;
  eventSeq: number;
  eventType: string;
  version: number;
  senderUserId: string;
  senderDeviceId: string;
  cipherVersion: string;
  ciphertextB64: string;
  nonceB64: string;
  authTagB64: string;
  keyId: string;
  deletedAt: Date | null;
  createdAt: Date;
}

@Injectable()
export class MessageEventsService {
  constructor(private readonly prisma: PrismaService) {}

  async appendEventAndOutbox(
    tx: Prisma.TransactionClient,
    input: AppendMessageEventInput
  ): Promise<{ event: MessageEventRow; eventDto: MessageEventDTO }> {
    let eventSeq = input.eventSeq;
    if (eventSeq === undefined) {
      const conv = await tx.conversation.update({
        where: { id: input.conversationId },
        data: { nextEventSeq: { increment: 1 } },
        select: { nextEventSeq: true },
      });
      eventSeq = conv.nextEventSeq - 1;
    }

    const now = input.createdAt ?? new Date();
    const deletedAt = input.deletedAt ?? null;

    const event = await tx.messageEvent.create({
      data: {
        conversationId: input.conversationId,
        messageId: input.messageId,
        clientMsgId: input.clientMsgId,
        eventSeq,
        eventType: input.eventType,
        version: input.version,
        senderUserId: input.senderUserId,
        senderDeviceId: input.senderDeviceId,
        cipherVersion: input.cipherVersion,
        ciphertextB64: input.ciphertextB64,
        nonceB64: input.nonceB64,
        authTagB64: input.authTagB64,
        keyId: input.keyId,
        deletedAt,
        createdAt: now,
      },
    });

    const eventDto = this.toEventDTO(event);

    await tx.outboxEvent.create({
      data: {
        eventId: event.id,
        conversationId: input.conversationId,
        eventSeq,
        eventType: input.eventType,
        payloadJson: JSON.stringify(eventDto),
        status: "pending",
        attempts: 0,
        nextAttemptAt: now,
        publishedAt: null,
        lastError: null,
      },
    });

    return { event, eventDto };
  }

  async listEventsSince(
    conversationId: string,
    afterSeq: number,
    limit = 50
  ): Promise<MessageSyncResponse> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { nextEventSeq: true, minRetainedEventSeq: true },
    });

    const latestEventSeq = conversation ? Math.max(0, conversation.nextEventSeq - 1) : 0;
    const minRetained = conversation?.minRetainedEventSeq ?? 1;
    const resyncRequired = afterSeq < minRetained - 1;

    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const rows = await this.prisma.messageEvent.findMany({
      where: {
        conversationId,
        eventSeq: { gt: afterSeq },
      },
      orderBy: { eventSeq: "asc" },
      take: safeLimit,
    });

    return {
      events: rows.map((row) => this.toEventDTO(row)),
      latestEventSeq,
      resyncRequired,
    };
  }

  toEventDTO(row: MessageEventRow): MessageEventDTO {
    return {
      eventId: row.id,
      conversationId: row.conversationId,
      messageId: row.messageId,
      clientMsgId: row.clientMsgId,
      eventSeq: row.eventSeq,
      eventType: row.eventType as MessageEventType,
      version: row.version,
      senderUserId: row.senderUserId,
      senderDeviceId: row.senderDeviceId,
      cipherVersion: row.cipherVersion as EncryptedEnvelopeDTO["cipherVersion"],
      ciphertextB64: row.ciphertextB64,
      nonceB64: row.nonceB64,
      authTagB64: row.authTagB64,
      keyId: row.keyId,
      deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
