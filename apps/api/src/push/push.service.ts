import { ForbiddenException, Inject, Injectable, Optional } from "@nestjs/common";
import type { RegisterPushTokenDTO } from "@aura/contracts";
import { assertOpaqueWakeMetadata } from "@aura/crypto";
import type { Principal } from "../auth/principal";
import { PrismaService } from "../prisma.service";

export const PUSH_PROVIDER = Symbol("AURA_PUSH_PROVIDER");

export interface OpaqueWakeMetadata {
  type: "aura.wake";
  eventId: string;
}

export interface PushSendRequest {
  token: string;
  platform: string;
  metadata: OpaqueWakeMetadata;
}

export interface PushProvider {
  sendOpaqueWake(request: PushSendRequest): Promise<void>;
}

export type PushProviderErrorCode =
  | "InvalidToken"
  | "Unregistered"
  | "Transient"
  | "Unknown";

export class PushProviderError extends Error {
  readonly code: PushProviderErrorCode;

  constructor(code: PushProviderErrorCode, message?: string) {
    super(message ?? `Push provider error: ${code}`);
    this.name = "PushProviderError";
    this.code = code;
  }
}

export function isPermanentPushTokenError(err: unknown): boolean {
  if (err instanceof PushProviderError) {
    return err.code === "InvalidToken" || err.code === "Unregistered";
  }
  if (typeof err === "object" && err !== null) {
    const candidate = err as { code?: unknown; name?: unknown; reason?: unknown };
    const values = [candidate.code, candidate.name, candidate.reason];
    return values.some((v) => v === "InvalidToken" || v === "Unregistered");
  }
  return false;
}

export type PushDispatchStatus =
  | "sent"
  | "skipped_not_found"
  | "skipped_revoked"
  | "skipped_no_token"
  | "skipped_no_provider"
  | "token_cleared"
  | "failed";

export interface PushDispatchResult {
  deviceId: string;
  eventId: string;
  status: PushDispatchStatus;
  attempts: number;
  tokenCleared: boolean;
  error?: string;
}

@Injectable()
export class PushService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(PUSH_PROVIDER) private readonly provider?: PushProvider
  ) {}

  async registerToken(
    principal: Principal,
    dto: RegisterPushTokenDTO
  ): Promise<{ deviceId: string; status: "registered" }> {
    const updated = await this.prisma.device.updateMany({
      where: {
        id: principal.deviceId,
        userId: principal.userId,
        revokedAt: null,
      },
      data: {
        pushToken: dto.token,
      },
    });
    if (updated.count === 0) {
      throw new ForbiddenException("Device is revoked or does not belong to this account.");
    }
    return { deviceId: principal.deviceId, status: "registered" };
  }

  async removeToken(
    principal: Principal
  ): Promise<{ deviceId: string; status: "removed" }> {
    const updated = await this.prisma.device.updateMany({
      where: {
        id: principal.deviceId,
        userId: principal.userId,
        revokedAt: null,
      },
      data: {
        pushToken: null,
      },
    });
    if (updated.count === 0) {
      throw new ForbiddenException("Device is revoked or does not belong to this account.");
    }
    return { deviceId: principal.deviceId, status: "removed" };
  }

  async clearTokenForDevice(deviceId: string, failedToken: string): Promise<void> {
    await this.prisma.device.updateMany({
      where: { id: deviceId, pushToken: failedToken },
      data: { pushToken: null },
    });
  }

  buildOpaqueWakeMetadata(eventId: string): OpaqueWakeMetadata {
    const metadata: OpaqueWakeMetadata = {
      type: "aura.wake",
      eventId,
    };
    assertOpaqueWakeMetadata(metadata);
    return metadata;
  }

  async dispatchOpaqueWake(
    deviceId: string,
    eventId: string
  ): Promise<PushDispatchResult> {
    const device = await this.prisma.device.findUnique({
      where: { id: deviceId },
      select: {
        id: true,
        userId: true,
        platform: true,
        pushToken: true,
        revokedAt: true,
        user: { select: { deletedAt: true } },
      },
    });

    if (!device) {
      return {
        deviceId,
        eventId,
        status: "skipped_not_found",
        attempts: 0,
        tokenCleared: false,
      };
    }

    if (device.revokedAt !== null || device.user?.deletedAt != null) {
      return {
        deviceId,
        eventId,
        status: "skipped_revoked",
        attempts: 0,
        tokenCleared: false,
      };
    }

    if (!device.pushToken) {
      return {
        deviceId,
        eventId,
        status: "skipped_no_token",
        attempts: 0,
        tokenCleared: false,
      };
    }

    const metadata = this.buildOpaqueWakeMetadata(eventId);

    if (!this.provider) {
      return {
        deviceId,
        eventId,
        status: "skipped_no_provider",
        attempts: 0,
        tokenCleared: false,
      };
    }

    try {
      await this.provider.sendOpaqueWake({
        token: device.pushToken,
        platform: device.platform,
        metadata,
      });
      return {
        deviceId,
        eventId,
        status: "sent",
        attempts: 1,
        tokenCleared: false,
      };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      if (isPermanentPushTokenError(err)) {
        await this.clearTokenForDevice(device.id, device.pushToken);
        return {
          deviceId,
          eventId,
          status: "token_cleared",
          attempts: 1,
          tokenCleared: true,
          error: errorMessage,
        };
      }
      return {
        deviceId,
        eventId,
        status: "failed",
        attempts: 1,
        tokenCleared: false,
        error: errorMessage,
      };
    }
  }
}
