import { Injectable, UnauthorizedException } from "@nestjs/common";
import { createHash } from "crypto";
import { PrismaService } from "../prisma.service";

export interface SessionWithRelations {
  id: string;
  userId: string;
  deviceId: string;
  familyId: string;
  accessTokenHash: string;
  refreshTokenHash: string;
  accessExpiresAt: Date;
  refreshExpiresAt: Date;
  revokedAt: Date | null;
  replacedBySessionId: string | null;
  createdAt: Date;
  user?: { id: string; deletedAt: Date | null } | null;
  device?: { id: string; revokedAt: Date | null } | null;
}

export interface CreateSessionRecordInput {
  userId: string;
  deviceId: string;
  familyId: string;
  accessTokenHash: string;
  refreshTokenHash: string;
  accessExpiresAt: Date;
  refreshExpiresAt: Date;
}

export interface UpsertVerifiedAccountInput {
  provider: string;
  subject: string;
  emailHash?: string;
  handle: string;
  platform: "ios" | "android" | "web";
  identityKey: string;
  deviceId?: string;
  termsVersion: string;
  privacyVersion: string;
  optionalCameraAccepted?: boolean;
}

@Injectable()
export class SessionRepository {
  constructor(private readonly prisma: PrismaService) {}

  findByAccessTokenHash(accessTokenHash: string): Promise<SessionWithRelations | null> {
    return this.prisma.deviceSession.findUnique({
      where: { accessTokenHash },
      include: {
        user: { select: { id: true, deletedAt: true } },
        device: { select: { id: true, revokedAt: true } },
      },
    }) as Promise<SessionWithRelations | null>;
  }

  findByRefreshTokenHash(refreshTokenHash: string): Promise<SessionWithRelations | null> {
    return this.prisma.deviceSession.findUnique({
      where: { refreshTokenHash },
      include: {
        user: { select: { id: true, deletedAt: true } },
        device: { select: { id: true, revokedAt: true } },
      },
    }) as Promise<SessionWithRelations | null>;
  }

  findById(sessionId: string): Promise<SessionWithRelations | null> {
    return this.prisma.deviceSession.findUnique({
      where: { id: sessionId },
      include: {
        user: { select: { id: true, deletedAt: true } },
        device: { select: { id: true, revokedAt: true } },
      },
    }) as Promise<SessionWithRelations | null>;
  }

  createSession(input: CreateSessionRecordInput): Promise<SessionWithRelations> {
    return this.prisma.deviceSession.create({
      data: input,
    }) as Promise<SessionWithRelations>;
  }

  async rotateRefreshSession(
    oldSessionId: string,
    familyId: string,
    newSession: CreateSessionRecordInput,
    revokedAt: Date
  ): Promise<SessionWithRelations | null> {
    return this.prisma.$transaction(async (tx) => {
      const claim = await tx.deviceSession.updateMany({
        where: {
          id: oldSessionId,
          revokedAt: null,
          replacedBySessionId: null,
        },
        data: { revokedAt },
      });
      if (claim.count !== 1) {
        await tx.deviceSession.updateMany({
          where: { familyId, revokedAt: null },
          data: { revokedAt },
        });
        return null;
      }
      const created = await tx.deviceSession.create({ data: newSession });
      await tx.deviceSession.update({
        where: { id: oldSessionId },
        data: { replacedBySessionId: created.id },
      });
      return created as SessionWithRelations;
    });
  }

  async revokeSession(sessionId: string, revokedAt = new Date()): Promise<void> {
    await this.prisma.deviceSession.update({
      where: { id: sessionId },
      data: { revokedAt },
    });
  }

  async revokeSessionFamily(familyId: string, revokedAt = new Date()): Promise<void> {
    await this.prisma.deviceSession.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt },
    });
  }

  async revokeDeviceSessions(
    userId: string,
    deviceId: string,
    revokedAt = new Date()
  ): Promise<void> {
    await this.prisma.deviceSession.updateMany({
      where: { userId, deviceId, revokedAt: null },
      data: { revokedAt },
    });
  }

  async revokeAllUserSessions(userId: string, revokedAt = new Date()): Promise<void> {
    await this.prisma.deviceSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt },
    });
  }

  async upsertVerifiedAccountAndDevice(input: UpsertVerifiedAccountInput): Promise<{
    userId: string;
    deviceId: string;
    handle: string;
    identityKey: string;
  }> {
    const derivedEmailHash =
      input.emailHash ??
      createHash("sha256")
        .update(`identity:${input.provider}:${input.subject}`)
        .digest("hex");

    return this.prisma.$transaction(async (tx) => {
      let user = await tx.user.findUnique({
        where: {
          identityProvider_identitySubject: {
            identityProvider: input.provider,
            identitySubject: input.subject,
          },
        },
      });

      if (user && user.deletedAt !== null) {
        throw new UnauthorizedException("Account has been deleted.");
      }

      if (!user) {
        user = await tx.user.create({
          data: {
            handle: input.handle,
            emailHash: derivedEmailHash,
            identityProvider: input.provider,
            identitySubject: input.subject,
            ageConfirmed18Plus: true,
          },
        });
      }

      const consents: Array<{
        userId: string;
        consentType: string;
        version: string;
        granted: boolean;
      }> = [
        {
          userId: user.id,
          consentType: "age_18_plus",
          version: input.termsVersion,
          granted: true,
        },
        {
          userId: user.id,
          consentType: "terms",
          version: input.termsVersion,
          granted: true,
        },
        {
          userId: user.id,
          consentType: "privacy",
          version: input.privacyVersion,
          granted: true,
        },
      ];
      if (input.optionalCameraAccepted !== undefined) {
        consents.push({
          userId: user.id,
          consentType: "optional_camera",
          version: input.privacyVersion,
          granted: input.optionalCameraAccepted,
        });
      }
      await tx.consentRecord.createMany({ data: consents });

      let device = input.deviceId
        ? await tx.device.findUnique({ where: { id: input.deviceId } })
        : null;

      if (device && device.userId === user.id && !device.revokedAt) {
        return {
          userId: user.id,
          deviceId: device.id,
          handle: user.handle,
          identityKey: device.identityKey,
        };
      }

      device = await tx.device.create({
        data: {
          userId: user.id,
          platform: input.platform,
          identityKey: input.identityKey,
        },
      });

      return {
        userId: user.id,
        deviceId: device.id,
        handle: user.handle,
        identityKey: device.identityKey,
      };
    });
  }
}
