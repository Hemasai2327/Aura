import { createHash } from "node:crypto";
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type {
  EncryptedEnvelopeDTO,
  MessageAck,
  MessageReceiptResponse,
  MessageSyncResponse,
  ReceiptStatus,
  ServerMessageEnvelope,
} from "@aura/contracts";
import { assertZeroPlaintextPayload } from "@aura/crypto";
import { DeviceService } from "../auth/device.service";
import type { Principal } from "../auth/principal";
import { PrismaService } from "../prisma.service";
import { MessageEventsService } from "./message-events.service";

interface EnvelopeRow {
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
  requestFingerprint?: string | null;
  version?: number;
  deletedAt?: Date | null;
  createdAt: Date;
}

export function computeRequestFingerprint(dto: {
  cipherVersion: string;
  ciphertextB64: string;
  nonceB64: string;
  authTagB64: string;
  keyId: string;
  senderDeviceId: string;
}): string {
  const canonical = JSON.stringify({
    cipherVersion: dto.cipherVersion,
    ciphertextB64: dto.ciphertextB64,
    nonceB64: dto.nonceB64,
    authTagB64: dto.authTagB64,
    keyId: dto.keyId,
    senderDeviceId: dto.senderDeviceId,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

function isUniqueConstraintError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}

@Injectable()
export class MessagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly devices: DeviceService,
    private readonly messageEvents: MessageEventsService
  ) {}

  async submitMessage(
    principal: Principal,
    dto: EncryptedEnvelopeDTO
  ): Promise<MessageAck> {
    const result = await this.persistEncryptedEnvelope(
      principal.userId,
      dto,
      principal
    );
    return result.ack;
  }

  async storeEncryptedEnvelope(
    senderUserId: string,
    dto: EncryptedEnvelopeDTO,
    principal?: Principal
  ): Promise<ServerMessageEnvelope> {
    const result = await this.persistEncryptedEnvelope(
      senderUserId,
      dto,
      principal
    );
    return this.toServerDTO(result.envelope);
  }

  private async persistEncryptedEnvelope(
    senderUserId: string,
    dto: EncryptedEnvelopeDTO,
    principal?: Principal
  ): Promise<{ envelope: EnvelopeRow; ack: MessageAck }> {
    assertZeroPlaintextPayload(dto as unknown as Record<string, unknown>);

    if (principal) {
      if (principal.userId !== senderUserId) {
        throw new ForbiddenException(
          "Sender identity does not match authenticated principal."
        );
      }
      if (dto.senderDeviceId !== principal.deviceId) {
        throw new ForbiddenException(
          "senderDeviceId does not match authenticated device."
        );
      }
      await this.devices.authorizeConversation(
        principal,
        dto.conversationId,
        "send"
      );
    }

    // Verify membership & ensure sender is not blocked
    const members = await this.prisma.conversationMember.findMany({
      where: { conversationId: dto.conversationId },
    });
    const isMember = members.some((m) => m.userId === senderUserId);
    if (!isMember) {
      throw new ForbiddenException("Not a member of this conversation.");
    }

    const peerIds = members
      .filter((m) => m.userId !== senderUserId)
      .map((m) => m.userId);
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

    const requestFingerprint = computeRequestFingerprint(dto);

    // Fast-path idempotent retry check on (conversationId, clientMsgId)
    const existing = await this.prisma.messageEnvelope.findUnique({
      where: {
        conversationId_clientMsgId: {
          conversationId: dto.conversationId,
          clientMsgId: dto.clientMsgId,
        },
      },
    });
    if (existing) {
      const ack = await this.resolveExistingAck(
        existing,
        senderUserId,
        requestFingerprint
      );
      return { envelope: existing, ack };
    }

    // Atomic seq + eventSeq + envelope + MessageEvent + OutboxEvent transaction
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existingInTx = await tx.messageEnvelope.findUnique({
          where: {
            conversationId_clientMsgId: {
              conversationId: dto.conversationId,
              clientMsgId: dto.clientMsgId,
            },
          },
        });
        if (existingInTx) {
          const ack = await this.resolveExistingAck(
            existingInTx,
            senderUserId,
            requestFingerprint,
            tx
          );
          return { envelope: existingInTx, ack };
        }

        const conv = await tx.conversation.update({
          where: { id: dto.conversationId },
          data: {
            nextSeq: { increment: 1 },
            nextEventSeq: { increment: 1 },
          },
          select: { nextSeq: true, nextEventSeq: true },
        });
        const assignedSeq = conv.nextSeq - 1;
        const assignedEventSeq = conv.nextEventSeq - 1;

        const envelope = await tx.messageEnvelope.create({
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
            requestFingerprint,
            version: 1,
            deletedAt: null,
          },
        });

        await this.messageEvents.appendEventAndOutbox(tx, {
          conversationId: dto.conversationId,
          messageId: envelope.id,
          clientMsgId: dto.clientMsgId,
          eventSeq: assignedEventSeq,
          eventType: "create",
          version: 1,
          senderUserId,
          senderDeviceId: dto.senderDeviceId,
          cipherVersion: dto.cipherVersion,
          ciphertextB64: dto.ciphertextB64,
          nonceB64: dto.nonceB64,
          authTagB64: dto.authTagB64,
          keyId: dto.keyId,
          deletedAt: null,
          createdAt: envelope.createdAt,
        });

        return {
          envelope,
          ack: {
            messageId: envelope.id,
            clientMsgId: envelope.clientMsgId,
            eventSeq: assignedEventSeq,
            serverSeq: assignedSeq,
            acceptedAt: envelope.createdAt.toISOString(),
          },
        };
      });
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        const winner = await this.prisma.messageEnvelope.findUnique({
          where: {
            conversationId_clientMsgId: {
              conversationId: dto.conversationId,
              clientMsgId: dto.clientMsgId,
            },
          },
        });
        if (winner) {
          const ack = await this.resolveExistingAck(
            winner,
            senderUserId,
            requestFingerprint
          );
          return { envelope: winner, ack };
        }
      }
      throw err;
    }
  }

  private async resolveExistingAck(
    existing: EnvelopeRow,
    senderUserId: string,
    requestFingerprint: string,
    tx?: {
      messageEvent?: {
        findFirst: (args: {
          where: { messageId: string; eventType: string };
          select: { eventSeq: true };
        }) => Promise<{ eventSeq: number } | null>;
      };
    }
  ): Promise<MessageAck> {
    if (existing.senderUserId !== senderUserId) {
      throw new ConflictException(
        "clientMsgId has already been used by another sender."
      );
    }

    const storedFingerprint =
      existing.requestFingerprint ?? computeRequestFingerprint(existing);
    if (storedFingerprint !== requestFingerprint) {
      throw new ConflictException(
        "clientMsgId has already been used with a different payload."
      );
    }

    const eventLookup = tx?.messageEvent ?? this.prisma.messageEvent;
    const createEvent = await eventLookup?.findFirst?.({
      where: { messageId: existing.id, eventType: "create" },
      select: { eventSeq: true },
    });

    return {
      messageId: existing.id,
      clientMsgId: existing.clientMsgId,
      eventSeq: createEvent?.eventSeq ?? existing.serverSeq,
      serverSeq: existing.serverSeq,
      acceptedAt: existing.createdAt.toISOString(),
    };
  }

  private async authorizeSync(
    userId: string,
    conversationId: string,
    principal?: Principal
  ): Promise<void> {
    if (principal) {
      if (principal.userId !== userId) {
        throw new ForbiddenException(
          "User identity does not match authenticated principal."
        );
      }
      await this.devices.authorizeConversation(principal, conversationId, "sync");
    } else {
      const member = await this.prisma.conversationMember.findUnique({
        where: { conversationId_userId: { conversationId, userId } },
      });
      if (!member) {
        throw new ForbiddenException("Not a member of this conversation.");
      }
    }
  }

  async syncEventsSince(
    userId: string,
    conversationId: string,
    afterSeq: number,
    limit = 50,
    principal?: Principal
  ): Promise<MessageSyncResponse> {
    await this.authorizeSync(userId, conversationId, principal);
    return this.messageEvents.listEventsSince(conversationId, afterSeq, limit);
  }

  async syncSince(
    userId: string,
    conversationId: string,
    afterSeq: number,
    limit = 50,
    principal?: Principal
  ): Promise<ServerMessageEnvelope[]> {
    await this.authorizeSync(userId, conversationId, principal);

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
    dto: Pick<
      EncryptedEnvelopeDTO,
      "ciphertextB64" | "nonceB64" | "authTagB64" | "keyId"
    >,
    principal?: Principal
  ): Promise<ServerMessageEnvelope> {
    assertZeroPlaintextPayload(dto as unknown as Record<string, unknown>);

    if (principal) {
      if (principal.userId !== senderUserId) {
        throw new ForbiddenException(
          "Sender identity does not match authenticated principal."
        );
      }
      // Enforce active device BEFORE revealing whether messageId exists
      await this.devices.assertActiveDevice(principal);
    }

    const existing = await this.prisma.messageEnvelope.findUnique({
      where: { id: messageId },
    });
    if (!existing) throw new NotFoundException("Message envelope not found.");
    if (existing.senderUserId !== senderUserId) {
      throw new ForbiddenException(
        "Only the sender can update this message envelope."
      );
    }
    if (principal) {
      await this.devices.authorizeConversation(
        principal,
        existing.conversationId,
        "edit"
      );
    }
    if (existing.deletedAt) {
      throw new ConflictException("Cannot edit a tombstoned message.");
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const current = await tx.messageEnvelope.findUnique({
        where: { id: messageId },
      });
      if (!current) {
        throw new NotFoundException("Message envelope not found.");
      }
      if (current.senderUserId !== senderUserId) {
        throw new ForbiddenException(
          "Only the sender can update this message envelope."
        );
      }
      if (current.deletedAt) {
        throw new ConflictException("Cannot edit a tombstoned message.");
      }

      const currentVersion = current.version ?? 1;
      const nextVersion = currentVersion + 1;

      const updateResult = await tx.messageEnvelope.updateMany({
        where: {
          id: messageId,
          deletedAt: null,
          version: currentVersion,
        },
        data: {
          ciphertextB64: dto.ciphertextB64,
          nonceB64: dto.nonceB64,
          authTagB64: dto.authTagB64,
          keyId: dto.keyId,
          version: nextVersion,
        },
      });
      if (updateResult.count !== 1) {
        throw new ConflictException(
          "Message was concurrently modified or tombstoned."
        );
      }

      const row: EnvelopeRow = {
        ...current,
        ciphertextB64: dto.ciphertextB64,
        nonceB64: dto.nonceB64,
        authTagB64: dto.authTagB64,
        keyId: dto.keyId,
        version: nextVersion,
      };

      await this.messageEvents.appendEventAndOutbox(tx, {
        conversationId: current.conversationId,
        messageId: row.id,
        clientMsgId: current.clientMsgId,
        eventType: "edit",
        version: nextVersion,
        senderUserId,
        senderDeviceId: principal?.deviceId ?? current.senderDeviceId,
        cipherVersion: current.cipherVersion,
        ciphertextB64: dto.ciphertextB64,
        nonceB64: dto.nonceB64,
        authTagB64: dto.authTagB64,
        keyId: dto.keyId,
        deletedAt: null,
      });

      return row;
    });

    return this.toServerDTO(updated);
  }

  async tombstoneEncryptedEnvelope(
    senderUserId: string,
    messageId: string,
    dto?: Partial<
      Pick<
        EncryptedEnvelopeDTO,
        "ciphertextB64" | "nonceB64" | "authTagB64" | "keyId"
      >
    >,
    principal?: Principal
  ): Promise<{ id: string; status: "tombstoned" }> {
    if (dto) {
      assertZeroPlaintextPayload(dto as unknown as Record<string, unknown>);
    }

    if (principal) {
      if (principal.userId !== senderUserId) {
        throw new ForbiddenException(
          "Sender identity does not match authenticated principal."
        );
      }
      // Enforce active device BEFORE revealing whether messageId exists
      await this.devices.assertActiveDevice(principal);
    }

    const existing = await this.prisma.messageEnvelope.findUnique({
      where: { id: messageId },
    });
    if (!existing) throw new NotFoundException("Message envelope not found.");
    if (existing.senderUserId !== senderUserId) {
      throw new ForbiddenException(
        "Only the sender can delete this message envelope."
      );
    }
    if (principal) {
      await this.devices.authorizeConversation(
        principal,
        existing.conversationId,
        "delete"
      );
    }
    if (existing.deletedAt) {
      throw new ConflictException("Message is already tombstoned.");
    }

    await this.prisma.$transaction(async (tx) => {
      const current = await tx.messageEnvelope.findUnique({
        where: { id: messageId },
      });
      if (!current) {
        throw new NotFoundException("Message envelope not found.");
      }
      if (current.senderUserId !== senderUserId) {
        throw new ForbiddenException(
          "Only the sender can delete this message envelope."
        );
      }
      if (current.deletedAt) {
        throw new ConflictException("Message is already tombstoned.");
      }

      const deletedAt = new Date();
      const currentVersion = current.version ?? 1;
      const nextVersion = currentVersion + 1;
      const tombstoneCipher = {
        ciphertextB64: dto?.ciphertextB64 ?? "",
        nonceB64: dto?.nonceB64 ?? "",
        authTagB64: dto?.authTagB64 ?? "",
        keyId: dto?.keyId ?? current.keyId,
      };

      const updateResult = await tx.messageEnvelope.updateMany({
        where: {
          id: messageId,
          deletedAt: null,
          version: currentVersion,
        },
        data: {
          ...tombstoneCipher,
          version: nextVersion,
          deletedAt,
        },
      });
      if (updateResult.count !== 1) {
        throw new ConflictException(
          "Message was concurrently modified or tombstoned."
        );
      }

      await this.messageEvents.appendEventAndOutbox(tx, {
        conversationId: current.conversationId,
        messageId,
        clientMsgId: current.clientMsgId,
        eventType: "tombstone",
        version: nextVersion,
        senderUserId,
        senderDeviceId: principal?.deviceId ?? current.senderDeviceId,
        cipherVersion: current.cipherVersion,
        ...tombstoneCipher,
        deletedAt,
      });
    });

    return { id: messageId, status: "tombstoned" };
  }

  async recordReceipt(
    principal: Principal,
    messageId: string,
    status: ReceiptStatus,
    shareReadReceipts = true
  ): Promise<MessageReceiptResponse> {
    // Enforce active device BEFORE revealing whether messageId exists
    await this.devices.assertActiveDevice(principal);

    const existing = await this.prisma.messageEnvelope.findUnique({
      where: { id: messageId },
    });
    if (!existing) {
      throw new NotFoundException("Message envelope not found.");
    }

    await this.devices.authorizeConversation(
      principal,
      existing.conversationId,
      "receipt"
    );

    if (existing.senderUserId === principal.userId) {
      throw new ForbiddenException("Cannot record a receipt on your own message.");
    }

    if (status === "read" && shareReadReceipts === false) {
      return {
        messageId,
        status: "suppressed",
        shared: false,
      };
    }

    const saved = await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const whereKey = {
        messageId_userId: {
          messageId,
          userId: principal.userId,
        },
      };

      const currentReceipt = await tx.messageReceipt.findUnique({
        where: whereKey,
      });

      if (currentReceipt) {
        // Enforce monotonic delivered -> read transition (never downgrade read to delivered)
        if (currentReceipt.status === "read" && status === "delivered") {
          return currentReceipt;
        }

        const updateResult = await tx.messageReceipt.updateMany({
          where: {
            messageId,
            userId: principal.userId,
            status: { not: "read" },
          },
          data: {
            status,
            updatedAt: now,
          },
        });
        if (updateResult.count === 0) {
          const latest = await tx.messageReceipt.findUnique({ where: whereKey });
          return latest ?? { ...currentReceipt, status: "read" };
        }
        return { ...currentReceipt, status, updatedAt: now };
      }

      try {
        return await tx.messageReceipt.create({
          data: {
            messageId,
            userId: principal.userId,
            status,
            updatedAt: now,
          },
        });
      } catch (err) {
        if (!isUniqueConstraintError(err)) {
          throw err;
        }
        const winner = await tx.messageReceipt.findUnique({ where: whereKey });
        if (!winner) {
          throw err;
        }
        if (winner.status === "read" || status === "delivered") {
          return winner;
        }
        const updateResult = await tx.messageReceipt.updateMany({
          where: {
            messageId,
            userId: principal.userId,
            status: { not: "read" },
          },
          data: {
            status,
            updatedAt: now,
          },
        });
        if (updateResult.count === 0) {
          const latest = await tx.messageReceipt.findUnique({ where: whereKey });
          return latest ?? { ...winner, status: "read" };
        }
        return { ...winner, status, updatedAt: now };
      }
    });

    return {
      messageId,
      status: saved.status as ReceiptStatus,
      shared: true,
      updatedAt: saved.updatedAt.toISOString(),
    };
  }

  private toServerDTO(row: EnvelopeRow): ServerMessageEnvelope {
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
