import {
  Body,
  Controller,
  Delete,
  NotFoundException,
  Param,
  Post,
  Req,
} from "@nestjs/common";
import {
  parseCreateDeletionRequestDTO,
  parseReportAbuseDTO,
  parseUuidParam,
  type CreateDeletionRequestDTO,
  type ReportAbuseDTO,
} from "@aura/contracts";
import { DeviceService } from "../auth/device.service";
import { CurrentPrincipal, Public, type Principal } from "../auth/principal";
import { extractClientIp, RateLimitService } from "../auth/rate-limit.service";
import { SessionService } from "../auth/session.service";
import { SchemaValidationPipe } from "../common/schema-validation.pipe";
import { PrismaService } from "../prisma.service";
import { ChatGateway } from "../realtime/chat.gateway";
import { DeletionService } from "./deletion.service";
import { ReportService } from "./report.service";

@Controller()
export class PrivacyController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly chatGateway: ChatGateway,
    private readonly sessions: SessionService,
    private readonly devices: DeviceService,
    private readonly rateLimit: RateLimitService,
    private readonly reports: ReportService,
    private readonly deletion: DeletionService
  ) {}

  @Post("blocks/:blockedId")
  async blockUser(
    @CurrentPrincipal() principal: Principal,
    @Param("blockedId", new SchemaValidationPipe((v) => parseUuidParam(v, "blockedId")))
    blockedId: string
  ) {
    await this.devices.assertActiveDevice(principal);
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
    await this.devices.assertActiveDevice(principal);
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
    await this.devices.assertActiveDevice(principal);
    await this.rateLimit.consume("devices.revoke", {
      userId: principal.userId,
      deviceId: principal.deviceId,
    });
    const userId = principal.userId;
    const updated = await this.prisma.device.updateMany({
      where: { id: deviceId, userId },
      data: { revokedAt: new Date() },
    });
    if (updated.count === 0) {
      throw new NotFoundException("Device not found.");
    }
    await this.sessions.revokeDeviceSessions(userId, deviceId);
    this.chatGateway.broadcastDeviceRevoked(userId, deviceId);
    this.chatGateway.disconnectDeviceSockets(userId, deviceId);
    return { status: "revoked", deviceId };
  }

  @Post("reports")
  async reportAbuse(
    @CurrentPrincipal() principal: Principal,
    @Body(new SchemaValidationPipe(parseReportAbuseDTO)) dto: ReportAbuseDTO
  ) {
    await this.devices.assertActiveDevice(principal);
    await this.rateLimit.consume("reports.create", {
      userId: principal.userId,
      deviceId: principal.deviceId,
    });
    return this.reports.createReport(principal, dto);
  }

  /** Public external deletion request endpoint requiring email verification proof */
  @Public()
  @Post("account/deletion-requests")
  async requestAccountDeletion(
    @Body(new SchemaValidationPipe(parseCreateDeletionRequestDTO))
    dto: CreateDeletionRequestDTO,
    @Req() request?: { ip?: string; socket?: { remoteAddress?: string } }
  ) {
    await this.rateLimit.consume("account.deletion_request", {
      ip: extractClientIp(request),
    });
    return this.deletion.createExternalDeletionRequest(dto);
  }

  /** App Store & Google Play mandatory in-app account deletion endpoint */
  @Delete("account")
  async deleteAccount(@CurrentPrincipal() principal: Principal) {
    await this.rateLimit.consume("account.delete", {
      userId: principal.userId,
      deviceId: principal.deviceId,
    });
    return this.deletion.deleteAccount(principal);
  }
}
