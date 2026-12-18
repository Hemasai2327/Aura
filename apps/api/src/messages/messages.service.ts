import { Injectable, ForbiddenException } from "@nestjs/common";
import { PrismaService } from "../prisma.service";
import type { EncryptedEnvelopeDTO, ServerMessageEnvelope } from "@aura/contracts";
import { assertZeroPlaintextPayload } from "@aura/crypto";

@Injectable()
export class MessagesService {
  constructor(private readonly prisma: PrismaService) {}

  async storeEncryptedEnvelope(
    senderUserId: string,
    dto: EncryptedEnvelopeDTO
  ): Promise<ServerMessageEnvelope> {
    assertZeroPlaintextPayload(dto as unknown as Record<string, unknown>);

    // Verify membership & ensure sender is not blocked
    const members = await this.prisma.conversationMember.findMany({
      where: { conversationId: dto.conversationId },
    });
    const isMember = members.some((m) => m.userId === senderUserId);
    if (!isMember) {
      throw new ForbiddenException("Not a member of this conversation.");
    }

    const peerIds = members.filter((m) => m.userId !== senderUserId).map((m) => m.userId);
    const activeBlock = await this.prisma.blockedUser.findFirst({
      where: {
        OR: [
          { blockerId: senderUserId, blockedId: { in: peerIds } },
          { blockerId: { in: peerIds }, blockedId: senderUserId },
        ],
      },
    });
    if (activeBlock) {
      throw new ForbiddenException("Message delivery blocked.");
    }

    // Idempotent retry check on (conversationId, clientMsgId)
    const existing = await this.prisma.messageEnvelope.findUnique({
      where: {
        conversationId_clientMsgId: {
          conversationId: dto.conversationId,
          clientMsgId: dto.clientMsgId,
        },
      },
    });
    if (existing) {
      return this.toServerDTO(existing);
    }

    // Monotonic server_seq transaction for offline ordering safety
    const stored = await this.prisma.$transaction(async (tx) => {
      const conv = await tx.conversation.update({
        where: { id: dto.conversationId },
        data: { nextSeq: { increment: 1 } },
        select: { nextSeq: true },
      });
      const assignedSeq = conv.nextSeq - 1;

      return tx.messageEnvelope.create({
        data: {
          conversationId: dto.conversationId,
          clientMsgId: dto.clientMsgId,
          serverSeq: assignedSeq,
          senderUserId,
          senderDeviceId: dto.senderDeviceId,
          cipherVersion: dto.cipherVersion,
          ciphertextB64: dto.ciphertextB64,
          nonceB64: dto.nonceB64,
          authTagB64: dto.authTagB64,
          keyId: dto.keyId,
        },
      });
    });

    return this.toServerDTO(stored);
  }

  async syncSince(conversationId: string, afterSeq: number, limit = 50): Promise<ServerMessageEnvelope[]> {
    const rows = await this.prisma.messageEnvelope.findMany({
      where: { conversationId, serverSeq: { gt: afterSeq } },
      orderBy: { serverSeq: "asc" },
      take: Math.min(limit, 100),
    });
    return rows.map((r) => this.toServerDTO(r));
  }

  private toServerDTO(row: {
    id: string;
    conversationId: string;
    clientMsgId: string;
    serverSeq: number;
    senderUserId: string;
    senderDeviceId: string;
    cipherVersion: string;
    ciphertextB64: string;
    nonceB64: string;
    authTagB64: string;
    keyId: string;
    createdAt: Date;
  }): ServerMessageEnvelope {
    return {
      id: row.id,
      conversationId: row.conversationId,
      clientMsgId: row.clientMsgId,
      serverSeq: row.serverSeq,
      senderUserId: row.senderUserId,
      senderDeviceId: row.senderDeviceId,
      cipherVersion: row.cipherVersion as ServerMessageEnvelope["cipherVersion"],
      ciphertextB64: row.ciphertextB64,
      nonceB64: row.nonceB64,
      authTagB64: row.authTagB64,
      keyId: row.keyId,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
