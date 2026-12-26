import { Body, Controller, Post } from "@nestjs/common";
import { parseEncryptedMoodUpdateDTO, type EncryptedMoodUpdateDTO } from "@aura/contracts";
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

    // Store only the current expiring ciphertext — no mood history/audit timeline
    await this.prisma.encryptedMoodEnvelope.deleteMany({ where: { userId } });
    const record = await this.prisma.encryptedMoodEnvelope.create({
      data: {
        userId,
        visibility: dto.visibility,
        visibilityKeyId: dto.visibilityKeyId,
        ciphertextB64: dto.ciphertextB64,
        nonceB64: dto.nonceB64,
        expiresAt: new Date(dto.expiresAt),
      },
    });

    return {
      status: "updated",
      visibilityKeyId: record.visibilityKeyId,
      expiresAt: record.expiresAt.toISOString(),
    };
  }
}
