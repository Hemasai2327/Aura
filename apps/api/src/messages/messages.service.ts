import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import type { EncryptedEnvelopeDTO, ServerMessageEnvelope } from "@aura/contracts";
import { assertZeroPlaintextPayload } from "@aura/crypto";
import { DeviceService } from "../auth/device.service";
import type { Principal } from "../auth/principal";
import { PrismaService } from "../prisma.service";

@Injectable()
export class MessagesService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly devices?: DeviceService
  ) {}

  async storeEncryptedEnvelope(
    senderUserId: string,
    dto: EncryptedEnvelopeDTO,
    principal?: Principal
  ): Promise<ServerMessageEnvelope> {
    assertZeroPlaintextPayload(dto as unknown as Record<string, unknown>);

    if (principal) {
      if (principal.userId !== senderUserId) {
        throw new ForbiddenException("Sender identity does not match authenticated principal.");
      }
      if (dto.senderDeviceId !== principal.deviceId) {
        throw new ForbiddenException("senderDeviceId does not match authenticated device.");
      }
      if (this.devices) {
        await this.devices.authorizeConversation(principal, dto.conversationId, "send");
      }
    }

    // Verify membership & ensure sender is not blocked
    const members = await this.prisma.conversationMember.findMany({
      where: { conversationId: dto.conversationId },
    });
    const isMember = members.some((m) => m.userId === senderUserId);
    if (!isMember) {
      throw new ForbiddenException("Not a member of this conversation.");
    }

    const peerIds = members.filter((m) => m.userId !== senderUserId).map((m) => m.userId);
    if (peerIds.length > 0) {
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

  async syncSince(
    userId: string,
    conversationId: string,
    afterSeq: number,
    limit = 50,
    principal?: Principal
  ): Promise<ServerMessageEnvelope[]> {
    if (principal) {
      if (principal.userId !== userId) {
        throw new ForbiddenException("User identity does not match authenticated principal.");
      }
      if (this.devices) {
        await this.devices.authorizeConversation(principal, conversationId, "sync");
      }
    } else {
      const member = await this.prisma.conversationMember.findUnique({
        where: { conversationId_userId: { conversationId, userId } },
      });
      if (!member) {
        throw new ForbiddenException("Not a member of this conversation.");
      }
    }

    const rows = await this.prisma.messageEnvelope.findMany({
      where: { conversationId, serverSeq: { gt: afterSeq } },
      orderBy: { serverSeq: "asc" },
      take: Math.min(limit, 100),
    });
    return rows.map((r) => this.toServerDTO(r));
  }

  async editEncryptedEnvelope(
    senderUserId: string,
    messageId: string,
    dto: Pick<EncryptedEnvelopeDTO, "ciphertextB64" | "nonceB64" | "authTagB64" | "keyId">,
    principal?: Principal
  ): Promise<ServerMessageEnvelope> {
    assertZeroPlaintextPayload(dto as unknown as Record<string, unknown>);
    const existing = await this.prisma.messageEnvelope.findUnique({ where: { id: messageId } });
    if (!existing) throw new NotFoundException("Message envelope not found.");
    if (existing.senderUserId !== senderUserId) {
      throw new ForbiddenException("Only the sender can update this message envelope.");
    }
    if (principal) {
      if (principal.userId !== senderUserId) {
        throw new ForbiddenException("Sender identity does not match authenticated principal.");
      }
      if (this.devices) {
        await this.devices.authorizeConversation(principal, existing.conversationId, "edit");
      }
    }

    const updated = await this.prisma.messageEnvelope.update({
      where: { id: messageId },
      data: {
        ciphertextB64: dto.ciphertextB64,
        nonceB64: dto.nonceB64,
        authTagB64: dto.authTagB64,
        keyId: dto.keyId,
      },
    });
    return this.toServerDTO(updated);
  }

  async tombstoneEncryptedEnvelope(
    senderUserId: string,
    messageId: string,
    dto?: Partial<Pick<EncryptedEnvelopeDTO, "ciphertextB64" | "nonceB64" | "authTagB64" | "keyId">>,
    principal?: Principal
  ): Promise<{ id: string; status: "tombstoned" }> {
    if (dto) {
      assertZeroPlaintextPayload(dto as unknown as Record<string, unknown>);
    }
    const existing = await this.prisma.messageEnvelope.findUnique({ where: { id: messageId } });
    if (!existing) throw new NotFoundException("Message envelope not found.");
    if (existing.senderUserId !== senderUserId) {
      throw new ForbiddenException("Only the sender can delete this message envelope.");
    }
    if (principal) {
      if (principal.userId !== senderUserId) {
        throw new ForbiddenException("Sender identity does not match authenticated principal.");
      }
      if (this.devices) {
        await this.devices.authorizeConversation(principal, existing.conversationId, "delete");
      }
    }

    await this.prisma.messageEnvelope.update({
      where: { id: messageId },
      data: {
        ciphertextB64: dto?.ciphertextB64 ?? "",
        nonceB64: dto?.nonceB64 ?? "",
        authTagB64: dto?.authTagB64 ?? "",
        keyId: dto?.keyId ?? existing.keyId,
      },
    });
    return { id: messageId, status: "tombstoned" };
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
