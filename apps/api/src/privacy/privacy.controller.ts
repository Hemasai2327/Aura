import { Body, Controller, Delete, Param, Post } from "@nestjs/common";
import { PrismaService } from "../prisma.service";
import { ChatGateway } from "../realtime/chat.gateway";
import { parseReportAbuseDTO, parseUuidParam, type ReportAbuseDTO } from "@aura/contracts";
import { CurrentPrincipal, type Principal } from "../auth/principal";
import { SessionService } from "../auth/session.service";
import { SchemaValidationPipe } from "../common/schema-validation.pipe";

@Controller()
export class PrivacyController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly chatGateway: ChatGateway,
    private readonly sessions?: SessionService
  ) {}

  @Post("blocks/:blockedId")
  async blockUser(
    @CurrentPrincipal() principal: Principal,
    @Param("blockedId", new SchemaValidationPipe((v) => parseUuidParam(v, "blockedId")))
    blockedId: string
  ) {
    const blockerId = principal.userId;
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
    @CurrentPrincipal() principal: Principal,
    @Param("blockedId", new SchemaValidationPipe((v) => parseUuidParam(v, "blockedId")))
    blockedId: string
  ) {
    const blockerId = principal.userId;
    await this.prisma.blockedUser.deleteMany({ where: { blockerId, blockedId } });
    return { status: "unblocked", blockedId };
  }

  @Delete("devices/:deviceId")
  async revokeDevice(
    @CurrentPrincipal() principal: Principal,
    @Param("deviceId", new SchemaValidationPipe((v) => parseUuidParam(v, "deviceId")))
    deviceId: string
  ) {
    const userId = principal.userId;
    await this.prisma.device.updateMany({
      where: { id: deviceId, userId },
      data: { revokedAt: new Date() },
    });
    if (this.sessions) {
      await this.sessions.revokeDeviceSessions(userId, deviceId);
    }
    this.chatGateway.broadcastDeviceRevoked(userId, deviceId);
    return { status: "revoked", deviceId };
  }

  @Post("reports")
  async reportAbuse(
    @CurrentPrincipal() principal: Principal,
    @Body(new SchemaValidationPipe(parseReportAbuseDTO)) dto: ReportAbuseDTO
  ) {
    const reporterUserId = principal.userId;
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
  async deleteAccount(@CurrentPrincipal() principal: Principal) {
    await this.prisma.user.delete({ where: { id: principal.userId } });
    return { status: "deleted", deletedAt: new Date().toISOString() };
  }
}
