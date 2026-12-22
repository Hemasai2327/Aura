import { Body, Controller, Delete, Optional, Param, Post } from "@nestjs/common";
import { parseReportAbuseDTO, parseUuidParam, type ReportAbuseDTO } from "@aura/contracts";
import { DeviceService } from "../auth/device.service";
import { CurrentPrincipal, type Principal } from "../auth/principal";
import { RateLimitService } from "../auth/rate-limit.service";
import { SessionService } from "../auth/session.service";
import { SchemaValidationPipe } from "../common/schema-validation.pipe";
import { PrismaService } from "../prisma.service";
import { ChatGateway } from "../realtime/chat.gateway";

@Controller()
export class PrivacyController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly chatGateway: ChatGateway,
    @Optional() private readonly sessions?: SessionService,
    @Optional() private readonly devices?: DeviceService,
    @Optional() private readonly rateLimit?: RateLimitService
  ) {}

  @Post("blocks/:blockedId")
  async blockUser(
    @CurrentPrincipal() principal: Principal,
    @Param("blockedId", new SchemaValidationPipe((v) => parseUuidParam(v, "blockedId")))
    blockedId: string
  ) {
    if (this.devices) {
      await this.devices.assertActiveDevice(principal);
    }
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
    if (this.devices) {
      await this.devices.assertActiveDevice(principal);
    }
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
    if (this.devices) {
      await this.devices.assertActiveDevice(principal);
    }
    if (this.rateLimit) {
      await this.rateLimit.consume("devices.revoke", {
        userId: principal.userId,
        deviceId: principal.deviceId,
      });
    }
    const userId = principal.userId;
    await this.prisma.device.updateMany({
      where: { id: deviceId, userId },
      data: { revokedAt: new Date() },
    });
    if (this.sessions) {
      await this.sessions.revokeDeviceSessions(userId, deviceId);
    }
    this.chatGateway.broadcastDeviceRevoked(userId, deviceId);
    this.chatGateway.disconnectDeviceSockets?.(userId, deviceId);
    return { status: "revoked", deviceId };
  }

  @Post("reports")
  async reportAbuse(
    @CurrentPrincipal() principal: Principal,
    @Body(new SchemaValidationPipe(parseReportAbuseDTO)) dto: ReportAbuseDTO
  ) {
    if (this.devices) {
      await this.devices.assertActiveDevice(principal);
    }
    if (this.rateLimit) {
      await this.rateLimit.consume("reports.create", {
        userId: principal.userId,
        deviceId: principal.deviceId,
      });
    }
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
    if (this.devices) {
      await this.devices.assertActiveDevice(principal);
    }
    if (this.rateLimit) {
      await this.rateLimit.consume("account.delete", {
        userId: principal.userId,
        deviceId: principal.deviceId,
      });
    }
    await this.prisma.user.delete({ where: { id: principal.userId } });
    return { status: "deleted", deletedAt: new Date().toISOString() };
  }
}
