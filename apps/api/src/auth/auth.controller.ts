import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Optional,
  Param,
  Post,
  Req,
} from "@nestjs/common";
import {
  parseCreateSessionDTO,
  parseLogoutSessionDTO,
  parseRefreshSessionDTO,
  parseUuidParam,
  type CreateSessionDTO,
  type LogoutSessionDTO,
  type RefreshSessionDTO,
} from "@aura/contracts";
import { SchemaValidationPipe } from "../common/schema-validation.pipe";
import { PrismaService } from "../prisma.service";
import { extractBearerToken } from "./auth.guard";
import { DeviceService } from "./device.service";
import { CurrentPrincipal, Public, type Principal } from "./principal";
import { extractClientIp, RateLimitService } from "./rate-limit.service";
import { SessionService } from "./session.service";

@Controller("auth")
export class AuthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    @Optional() private readonly devices?: DeviceService,
    @Optional() private readonly rateLimit?: RateLimitService
  ) {}

  @Public()
  @Post("session")
  async createSession(
    @Body(new SchemaValidationPipe(parseCreateSessionDTO)) dto: CreateSessionDTO,
    @Req() request?: { ip?: string; socket?: { remoteAddress?: string } }
  ) {
    if (this.rateLimit) {
      await this.rateLimit.consume("auth.session", { ip: extractClientIp(request) });
    }
    return this.sessions.createSession(dto);
  }

  @Public()
  @Post("refresh")
  async refreshSession(
    @Body(new SchemaValidationPipe(parseRefreshSessionDTO)) dto: RefreshSessionDTO,
    @Req() request?: { ip?: string; socket?: { remoteAddress?: string } }
  ) {
    if (this.rateLimit) {
      await this.rateLimit.consume("auth.refresh", { ip: extractClientIp(request) });
    }
    return this.sessions.refresh(dto.refreshToken);
  }

  @Public()
  @Post("logout")
  async logoutSession(
    @Headers("authorization") authorization: string | undefined,
    @Body(new SchemaValidationPipe(parseLogoutSessionDTO)) dto: LogoutSessionDTO,
    @Req() request?: { ip?: string; socket?: { remoteAddress?: string } }
  ) {
    if (this.rateLimit) {
      await this.rateLimit.consume("auth.logout", { ip: extractClientIp(request) });
    }
    const accessToken = extractBearerToken(authorization) ?? undefined;
    return this.sessions.logout({
      accessToken,
      refreshToken: dto?.refreshToken,
      revokeAllDevices: dto?.revokeAllDevices,
    });
  }

  @Get("devices/:userId")
  async getActiveDevices(
    @CurrentPrincipal() principal: Principal,
    @Param("userId", new SchemaValidationPipe((v) => parseUuidParam(v, "userId"))) userId: string
  ) {
    if (this.devices) {
      await this.devices.assertActiveDevice(principal);
    }
    if (principal.userId !== userId) {
      throw new ForbiddenException("Cannot access another user's devices.");
    }
    const devices = await this.prisma.device.findMany({
      where: { userId, revokedAt: null },
      select: { id: true, platform: true, identityKey: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    });
    return { userId, devices };
  }
}
