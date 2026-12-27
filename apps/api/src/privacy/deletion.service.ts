import { Injectable, UnauthorizedException } from "@nestjs/common";
import { createHash, randomBytes } from "crypto";
import type {
  CreateDeletionRequestDTO,
  DeletionReceipt,
  DeletionRequestResponse,
} from "@aura/contracts";
import { DeviceService } from "../auth/device.service";
import type { Principal } from "../auth/principal";
import { PrismaService } from "../prisma.service";
import { ChatGateway } from "../realtime/chat.gateway";

export const RETAINED_ABUSE_REPORT_EXCEPTION =
  "abuse_reports_retained_for_legal_and_safety_compliance";

export const DELETION_REQUEST_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

export const UNIFORM_DELETION_REQUEST_MESSAGE =
  "If an account matches this request, a verification link has been queued for the registered email address. No account is deleted until verification is completed.";

function hashVerificationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

@Injectable()
export class DeletionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly chatGateway: ChatGateway,
    private readonly devices: DeviceService
  ) {}

  async deleteAccount(principal: Principal): Promise<DeletionReceipt> {
    if (!principal?.userId || !principal?.deviceId) {
      throw new UnauthorizedException("Authentication required.");
    }

    const existingUser = await this.prisma.user.findUnique({
      where: { id: principal.userId },
      select: { id: true, deletedAt: true },
    });

    if (!existingUser) {
      this.chatGateway.disconnectUserSockets(principal.userId);
      return {
        status: "deleted",
        deletedAt: new Date().toISOString(),
        retainedExceptions: [RETAINED_ABUSE_REPORT_EXCEPTION],
      };
    }

    if (existingUser.deletedAt !== null) {
      this.chatGateway.disconnectUserSockets(principal.userId);
      return {
        status: "deleted",
        deletedAt: existingUser.deletedAt.toISOString(),
        retainedExceptions: [RETAINED_ABUSE_REPORT_EXCEPTION],
      };
    }

    await this.devices.assertActiveDevice(principal);

    const deletedAt = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: principal.userId },
        select: { id: true, deletedAt: true },
      });

      if (!user) {
        return new Date();
      }
      if (user.deletedAt !== null) {
        return user.deletedAt;
      }

      const now = new Date();
      const userId = principal.userId;

      await tx.prekey.deleteMany({ where: { device: { userId } } });
      await tx.device.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now, pushToken: null, identityKey: "" },
      });
      await tx.deviceSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.inviteToken.deleteMany({ where: { inviterId: userId } });
      await tx.encryptedMoodEnvelope.deleteMany({ where: { userId } });
      await tx.messageReceipt.deleteMany({ where: { userId } });
      await tx.consentRecord.deleteMany({ where: { userId } });
      await tx.blockedUser.deleteMany({
        where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
      });

      // Mark user tombstoned and scrub identifiers while preserving documented
      // AbuseReport records for safety/legal compliance (never exposed to ordinary users).
      await tx.user.update({
        where: { id: userId },
        data: {
          deletedAt: now,
          handle: `deleted_${userId}`,
          emailHash: `deleted:${userId}`,
          identityProvider: null,
          identitySubject: null,
        },
      });

      return now;
    });

    this.chatGateway.disconnectUserSockets(principal.userId);

    return {
      status: "deleted",
      deletedAt: deletedAt.toISOString(),
      retainedExceptions: [RETAINED_ABUSE_REPORT_EXCEPTION],
    };
  }

  /**
   * Creates a pending, hashed-token external deletion request without deleting
   * any account or leaking whether the supplied emailHash or handle exists.
   */
  async createExternalDeletionRequest(
    dto: CreateDeletionRequestDTO
  ): Promise<DeletionRequestResponse> {
    const rawToken = randomBytes(32).toString("base64url");
    const tokenHash = hashVerificationToken(rawToken);
    const expiresAt = new Date(Date.now() + DELETION_REQUEST_TTL_MS);

    const normalizedHandle = dto.handle?.trim().replace(/^@/, "").toLowerCase();
    let matchedUserId: string | null = null;
    const candidate = await this.prisma.user.findUnique({
      where: { emailHash: dto.emailHash },
      select: { id: true, handle: true, deletedAt: true },
    });
    if (
      candidate &&
      candidate.deletedAt === null &&
      (normalizedHandle === undefined || candidate.handle === normalizedHandle)
    ) {
      matchedUserId = candidate.id;
    }

    const request = await this.prisma.accountDeletionRequest.create({
      data: {
        userId: matchedUserId,
        emailHash: dto.emailHash,
        tokenHash,
        status: "pending_verification",
        expiresAt,
      },
    });

    return {
      requestId: request.id,
      status: "pending_verification",
      expiresAt: expiresAt.toISOString(),
      message: UNIFORM_DELETION_REQUEST_MESSAGE,
    };
  }
}
