import { Body, Controller, Headers, Post } from "@nestjs/common";
import { PrismaService } from "../prisma.service";
import { parseEncryptedMoodUpdateDTO, type EncryptedMoodUpdateDTO } from "@aura/contracts";
import { assertZeroPlaintextPayload } from "@aura/crypto";
import { SchemaValidationPipe } from "../common/schema-validation.pipe";

@Controller("moods")
export class MoodsController {
  constructor(private readonly prisma: PrismaService) {}

  @Post()
  async updateMood(
    @Headers("x-aura-user-id") userId: string,
    @Body(new SchemaValidationPipe(parseEncryptedMoodUpdateDTO)) dto: EncryptedMoodUpdateDTO
  ) {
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
