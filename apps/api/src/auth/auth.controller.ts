import { BadRequestException, Body, Controller, Get, Param, Post } from "@nestjs/common";
import { parseRegisterDTO, parseUuidParam, type RegisterDTO } from "@aura/contracts";
import { SchemaValidationPipe } from "../common/schema-validation.pipe";
import { PrismaService } from "../prisma.service";

@Controller("auth")
export class AuthController {
  constructor(private readonly prisma: PrismaService) {}

  @Post("register")
  async register(@Body(new SchemaValidationPipe(parseRegisterDTO)) dto: RegisterDTO) {
    if (dto.ageConfirmed18Plus !== true) {
      throw new BadRequestException("AURA pilot is restricted to adults (18+).");
    }
    if (!dto.handle?.trim() || !dto.emailHash?.trim() || !dto.identityKey?.trim()) {
      throw new BadRequestException("handle, emailHash, and identityKey are required.");
    }

    const version = dto.termsVersion ?? "v1.0";
    const result = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          handle: dto.handle.trim().toLowerCase(),
          emailHash: dto.emailHash.trim(),
          ageConfirmed18Plus: true,
          consentRecords: {
            create: [
              { consentType: "age_18_plus", version, granted: true },
              { consentType: "terms", version, granted: true },
              { consentType: "privacy", version, granted: true },
            ],
          },
          devices: {
            create: {
              platform: dto.platform ?? "android",
              identityKey: dto.identityKey.trim(),
            },
          },
        },
        include: { devices: true },
      });

      return {
        userId: user.id,
        deviceId: user.devices[0]!.id,
        handle: user.handle,
        identityKey: user.devices[0]!.identityKey,
      };
    });

    return result;
  }

  @Get("devices/:userId")
  async getActiveDevices(
    @Param("userId", new SchemaValidationPipe((v) => parseUuidParam(v, "userId"))) userId: string
  ) {
    const devices = await this.prisma.device.findMany({
      where: { userId, revokedAt: null },
      select: { id: true, platform: true, identityKey: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    });
    return { userId, devices };
  }
}

