import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Param,
  Post,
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
import { CurrentPrincipal, Public, type Principal } from "./principal";
import { SessionService } from "./session.service";

@Controller("auth")
export class AuthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService
  ) {}

  @Public()
  @Post("session")
  createSession(
    @Body(new SchemaValidationPipe(parseCreateSessionDTO)) dto: CreateSessionDTO
  ) {
    return this.sessions.createSession(dto);
  }

  @Public()
  @Post("refresh")
  refreshSession(
    @Body(new SchemaValidationPipe(parseRefreshSessionDTO)) dto: RefreshSessionDTO
  ) {
    return this.sessions.refresh(dto.refreshToken);
  }

  @Public()
  @Post("logout")
  logoutSession(
    @Headers("authorization") authorization: string | undefined,
    @Body(new SchemaValidationPipe(parseLogoutSessionDTO)) dto: LogoutSessionDTO
  ) {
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
