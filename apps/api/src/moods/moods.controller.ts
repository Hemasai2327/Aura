import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
} from "@nestjs/common";
import {
  MAX_MOOD_EXPIRY_MS,
  parseEncryptedMoodUpdateDTO,
  parseUuidParam,
  type EncryptedMoodUpdateDTO,
} from "@aura/contracts";
import { assertZeroPlaintextPayload } from "@aura/crypto";
import { DeviceService } from "../auth/device.service";
import { CurrentPrincipal, type Principal } from "../auth/principal";
import { RateLimitService } from "../auth/rate-limit.service";
import { SchemaValidationPipe } from "../common/schema-validation.pipe";
import { PrismaService } from "../prisma.service";

@Controller("moods")
export class MoodsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly devices: DeviceService,
    private readonly rateLimit: RateLimitService
  ) {}

  @Post()
  async updateMood(
    @CurrentPrincipal() principal: Principal,
    @Body(new SchemaValidationPipe(parseEncryptedMoodUpdateDTO)) dto: EncryptedMoodUpdateDTO
  ) {
    await this.devices.assertActiveDevice(principal);
    await this.rateLimit.consume("moods.update", {
      userId: principal.userId,
      deviceId: principal.deviceId,
    });
    const userId = principal.userId;
    assertZeroPlaintextPayload(dto as unknown as Record<string, unknown>);

    const expiresAt = new Date(dto.expiresAt);
    const now = Date.now();
    if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= now) {
      throw new BadRequestException("Mood expiry must be in the future.");
    }
    if (expiresAt.getTime() > now + MAX_MOOD_EXPIRY_MS) {
      throw new BadRequestException("Mood expiry cannot exceed 8 hours.");
    }

    const visibility = dto.visibility ?? "only_me";
    if (visibility === "only_me" && (dto.allowedRecipientIds?.length ?? 0) > 0) {
      throw new BadRequestException(
        'allowedRecipientIds must be empty when visibility is "only_me".'
      );
    }

    const allowedRecipientIds =
      visibility === "selected_contacts"
        ? [...new Set(dto.allowedRecipientIds ?? [])]
        : [];

    // Atomically replace only the current expiring ciphertext — no mood history/audit timeline
    const record = await this.prisma.$transaction(async (tx) => {
      await tx.encryptedMoodEnvelope.deleteMany({ where: { userId } });
      return tx.encryptedMoodEnvelope.create({
        data: {
          userId,
          visibility,
          visibilityKeyId: dto.visibilityKeyId,
          allowedRecipientIds,
          ciphertextB64: dto.ciphertextB64,
          nonceB64: dto.nonceB64,
          expiresAt,
        },
      });
    });

    return {
      status: "updated",
      visibility: record.visibility,
      visibilityKeyId: record.visibilityKeyId,
      expiresAt: record.expiresAt.toISOString(),
    };
  }

  @Get(":ownerUserId")
  async getMood(
    @CurrentPrincipal() principal: Principal,
    @Param("ownerUserId", new SchemaValidationPipe((v) => parseUuidParam(v, "ownerUserId")))
    ownerUserId: string
  ) {
    await this.devices.assertActiveDevice(principal);
    await this.rateLimit.consume("moods.read", {
      userId: principal.userId,
      deviceId: principal.deviceId,
    });
    const requesterId = principal.userId;

    if (requesterId !== ownerUserId) {
      const blocked = await this.prisma.blockedUser.findFirst({
        where: {
          OR: [
            { blockerId: requesterId, blockedId: ownerUserId },
            { blockerId: ownerUserId, blockedId: requesterId },
          ],
        },
      });
      if (blocked) {
        throw new NotFoundException("Mood not available.");
      }
    }

    const mood = await this.prisma.encryptedMoodEnvelope.findFirst({
      where: { userId: ownerUserId },
      orderBy: { updatedAt: "desc" },
    });
    if (!mood) {
      throw new NotFoundException("Mood not available.");
    }

    const now = new Date();
    if (mood.expiresAt.getTime() <= now.getTime()) {
      await this.prisma.encryptedMoodEnvelope.deleteMany({
        where: { userId: ownerUserId, expiresAt: { lte: now } },
      });
      throw new NotFoundException("Mood not available.");
    }

    if (requesterId !== ownerUserId) {
      if (mood.visibility === "only_me") {
        throw new NotFoundException("Mood not available.");
      } else if (mood.visibility === "selected_contacts") {
        const allowed = mood.allowedRecipientIds ?? [];
        if (!allowed.includes(requesterId)) {
          throw new NotFoundException("Mood not available.");
        }
      } else if (mood.visibility === "accepted_contacts") {
        const sharedConversation = await this.prisma.conversationMember.findFirst({
          where: {
            userId: ownerUserId,
            conversation: {
              members: {
                some: { userId: requesterId },
              },
            },
          },
          select: { conversationId: true },
        });
        if (!sharedConversation) {
          throw new NotFoundException("Mood not available.");
        }
      } else {
        throw new NotFoundException("Mood not available.");
      }
    }

    return {
      userId: mood.userId,
      visibility: mood.visibility,
      visibilityKeyId: mood.visibilityKeyId,
      ciphertextB64: mood.ciphertextB64,
      nonceB64: mood.nonceB64,
      expiresAt: mood.expiresAt.toISOString(),
    };
  }
}
