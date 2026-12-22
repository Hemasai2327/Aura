import { Body, Controller, Delete, Headers, Param, Post } from "@nestjs/common";
import { PrismaService } from "../prisma.service";
import { ChatGateway } from "../realtime/chat.gateway";
import { parseReportAbuseDTO, parseUuidParam, type ReportAbuseDTO } from "@aura/contracts";
import { SchemaValidationPipe } from "../common/schema-validation.pipe";

@Controller()
export class PrivacyController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly chatGateway: ChatGateway
  ) {}

  @Post("blocks/:blockedId")
  async blockUser(
    @Headers("x-aura-user-id") blockerId: string,
    @Param("blockedId", new SchemaValidationPipe((v) => parseUuidParam(v, "blockedId")))
    blockedId: string
  ) {
    await this.prisma.blockedUser.upsert({
      where: { blockerId_blockedId: { blockerId, blockedId } },
      update: {},
      create: { blockerId, blockedId },
    });
    await this.chatGateway.evictBlockedPair(blockerId, blockedId);
    return { status: "blocked", blockedId };
  }

  @Delete("blocks/:blockedId")
  async unblockUser(
    @Headers("x-aura-user-id") blockerId: string,
    @Param("blockedId", new SchemaValidationPipe((v) => parseUuidParam(v, "blockedId")))
    blockedId: string
  ) {
    await this.prisma.blockedUser.deleteMany({ where: { blockerId, blockedId } });
    return { status: "unblocked", blockedId };
  }

  @Delete("devices/:deviceId")
  async revokeDevice(
    @Headers("x-aura-user-id") userId: string,
    @Param("deviceId", new SchemaValidationPipe((v) => parseUuidParam(v, "deviceId")))
    deviceId: string
  ) {
    await this.prisma.device.updateMany({
      where: { id: deviceId, userId },
      data: { revokedAt: new Date() },
    });
    this.chatGateway.broadcastDeviceRevoked(userId, deviceId);
    return { status: "revoked", deviceId };
  }

  @Post("reports")
  async reportAbuse(
    @Headers("x-aura-user-id") reporterUserId: string,
    @Body(new SchemaValidationPipe(parseReportAbuseDTO)) dto: ReportAbuseDTO
  ) {
    const report = await this.prisma.abuseReport.create({
      data: {
        reporterUserId,
        reportedUserId: dto.reportedUserId,
        reason: dto.reason,
        messageId: dto.messageFrankingProof?.messageId,
        senderSignatureB64: dto.messageFrankingProof?.senderSignatureB64,
        userApprovedExcerpt: dto.messageFrankingProof?.userApprovedExcerpt,
      },
    });
    return { reportId: report.id, status: "received" };
  }

  /** App Store & Google Play mandatory in-app account deletion endpoint */
  @Delete("account")
  async deleteAccount(@Headers("x-aura-user-id") userId: string) {
    await this.prisma.user.delete({ where: { id: userId } });
    return { status: "deleted", deletedAt: new Date().toISOString() };
  }
}
