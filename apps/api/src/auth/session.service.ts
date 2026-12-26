import { Injectable, UnauthorizedException } from "@nestjs/common";
import { createHash, randomBytes, randomUUID } from "crypto";
import type { AuthSessionResponse, CreateSessionDTO } from "@aura/contracts";
import { IdentityService, type IdentityVerifier } from "./identity.service";
import type { Principal } from "./principal";
import { SessionRepository } from "./session.repository";

export const ACCESS_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export function hashOpaqueToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function generateOpaqueToken(): string {
  return randomBytes(32).toString("base64url");
}

export type SessionRevocationEvent =
  | { kind: "session"; sessionId: string }
  | { kind: "device"; userId: string; deviceId: string }
  | { kind: "user"; userId: string };

export type SessionRevocationListener = (event: SessionRevocationEvent) => void;

@Injectable()
export class SessionService {
  private readonly verifier: IdentityVerifier;
  private readonly revocationListeners: SessionRevocationListener[] = [];

  constructor(
    private readonly repository: SessionRepository,
    identityService: IdentityService
  ) {
    this.verifier = identityService;
  }

  registerRevocationListener(listener: SessionRevocationListener): void {
    this.revocationListeners.push(listener);
  }

  private notifyRevoked(event: SessionRevocationEvent): void {
    for (const listener of this.revocationListeners) {
      listener(event);
    }
  }

  async createSession(dto: CreateSessionDTO): Promise<AuthSessionResponse> {
    const identity = await this.verifier.verify(dto.identityAssertion, dto.nonce);

    const account = await this.repository.upsertVerifiedAccountAndDevice({
      provider: identity.provider,
      subject: identity.subject,
      emailHash: identity.emailHash,
      handle: dto.handle,
      platform: dto.platform,
      identityKey: dto.identityKey,
      deviceId: dto.deviceId,
      termsVersion: dto.termsVersion,
      privacyVersion: dto.privacyVersion,
      optionalCameraAccepted: dto.optionalCameraAccepted,
    });

    const now = Date.now();
    const accessToken = generateOpaqueToken();
    const refreshToken = generateOpaqueToken();
    const accessExpiresAt = new Date(now + ACCESS_TOKEN_TTL_MS);
    const refreshExpiresAt = new Date(now + REFRESH_TOKEN_TTL_MS);
    const familyId = randomUUID();

    const session = await this.repository.createSession({
      userId: account.userId,
      deviceId: account.deviceId,
      familyId,
      accessTokenHash: hashOpaqueToken(accessToken),
      refreshTokenHash: hashOpaqueToken(refreshToken),
      accessExpiresAt,
      refreshExpiresAt,
    });

    return {
      userId: account.userId,
      deviceId: account.deviceId,
      sessionId: session.id,
      handle: account.handle,
      identityKey: account.identityKey,
      accessToken,
      refreshToken,
      accessExpiresAt: accessExpiresAt.toISOString(),
      refreshExpiresAt: refreshExpiresAt.toISOString(),
    };
  }

  async authenticate(accessToken: string): Promise<Principal> {
    if (!accessToken || typeof accessToken !== "string" || accessToken.length < 32) {
      throw new UnauthorizedException("Invalid access token.");
    }

    const session = await this.repository.findByAccessTokenHash(hashOpaqueToken(accessToken));
    if (!session) {
      throw new UnauthorizedException("Invalid or expired session.");
    }
    if (session.revokedAt) {
      throw new UnauthorizedException("Session has been revoked.");
    }
    if (session.accessExpiresAt.getTime() <= Date.now()) {
      throw new UnauthorizedException("Access token expired.");
    }
    if (session.device && session.device.revokedAt) {
      throw new UnauthorizedException("Device has been revoked.");
    }
    if (session.user && session.user.deletedAt) {
      throw new UnauthorizedException("Account is no longer active.");
    }

    return {
      userId: session.userId,
      deviceId: session.deviceId,
      sessionId: session.id,
    };
  }

  async assertSessionActive(sessionId: string): Promise<void> {
    if (!sessionId || typeof sessionId !== "string") {
      throw new UnauthorizedException("Invalid session.");
    }
    const session = await this.repository.findById(sessionId);
    if (!session) {
      throw new UnauthorizedException("Invalid or expired session.");
    }
    if (session.revokedAt) {
      throw new UnauthorizedException("Session has been revoked.");
    }
    if (session.accessExpiresAt.getTime() <= Date.now()) {
      throw new UnauthorizedException("Access token expired.");
    }
    if (session.device && session.device.revokedAt) {
      throw new UnauthorizedException("Device has been revoked.");
    }
    if (session.user && session.user.deletedAt) {
      throw new UnauthorizedException("Account is no longer active.");
    }
  }

  async refresh(refreshToken: string): Promise<{
    userId: string;
    deviceId: string;
    sessionId: string;
    accessToken: string;
    refreshToken: string;
    accessExpiresAt: string;
    refreshExpiresAt: string;
  }> {
    if (!refreshToken || typeof refreshToken !== "string" || refreshToken.length < 32) {
      throw new UnauthorizedException("Invalid refresh token.");
    }

    const existing = await this.repository.findByRefreshTokenHash(hashOpaqueToken(refreshToken));
    if (!existing) {
      throw new UnauthorizedException("Invalid refresh token.");
    }

    const now = new Date();

    // Replay / reuse detection: revoke the entire token family immediately.
    if (existing.revokedAt || existing.replacedBySessionId) {
      await this.repository.revokeSessionFamily(existing.familyId, now);
      this.notifyRevoked({ kind: "device", userId: existing.userId, deviceId: existing.deviceId });
      throw new UnauthorizedException("Refresh token reuse detected. Session family revoked.");
    }

    if (existing.refreshExpiresAt.getTime() <= now.getTime()) {
      await this.repository.revokeSession(existing.id, now);
      throw new UnauthorizedException("Refresh token expired.");
    }

    if (existing.device && existing.device.revokedAt) {
      await this.repository.revokeSessionFamily(existing.familyId, now);
      throw new UnauthorizedException("Device has been revoked.");
    }

    if (existing.user && existing.user.deletedAt) {
      await this.repository.revokeSessionFamily(existing.familyId, now);
      throw new UnauthorizedException("Account is no longer active.");
    }

    const nextAccessToken = generateOpaqueToken();
    const nextRefreshToken = generateOpaqueToken();
    const accessExpiresAt = new Date(now.getTime() + ACCESS_TOKEN_TTL_MS);
    const refreshExpiresAt = new Date(now.getTime() + REFRESH_TOKEN_TTL_MS);

    const nextSession = await this.repository.rotateRefreshSession(
      existing.id,
      existing.familyId,
      {
        userId: existing.userId,
        deviceId: existing.deviceId,
        familyId: existing.familyId,
        accessTokenHash: hashOpaqueToken(nextAccessToken),
        refreshTokenHash: hashOpaqueToken(nextRefreshToken),
        accessExpiresAt,
        refreshExpiresAt,
      },
      now
    );

    if (!nextSession) {
      this.notifyRevoked({ kind: "device", userId: existing.userId, deviceId: existing.deviceId });
      throw new UnauthorizedException("Refresh token reuse detected. Session family revoked.");
    }

    return {
      userId: nextSession.userId,
      deviceId: nextSession.deviceId,
      sessionId: nextSession.id,
      accessToken: nextAccessToken,
      refreshToken: nextRefreshToken,
      accessExpiresAt: accessExpiresAt.toISOString(),
      refreshExpiresAt: refreshExpiresAt.toISOString(),
    };
  }

  async logout(opts: {
    accessToken?: string;
    refreshToken?: string;
    revokeAllDevices?: boolean;
  }): Promise<{ status: "logged_out" }> {
    const now = new Date();

    if (opts.accessToken) {
      try {
        const principal = await this.authenticate(opts.accessToken);
        if (opts.revokeAllDevices) {
          await this.repository.revokeAllUserSessions(principal.userId, now);
          this.notifyRevoked({ kind: "user", userId: principal.userId });
          return { status: "logged_out" };
        }
        const session = await this.repository.findById(principal.sessionId);
        if (session) {
          await this.repository.revokeSessionFamily(session.familyId, now);
        }
        this.notifyRevoked({ kind: "session", sessionId: principal.sessionId });
        return { status: "logged_out" };
      } catch {
        // Fall through to refreshToken if provided
      }
    }

    if (opts.refreshToken) {
      const session = await this.repository.findByRefreshTokenHash(
        hashOpaqueToken(opts.refreshToken)
      );
      if (session) {
        if (opts.revokeAllDevices) {
          await this.repository.revokeAllUserSessions(session.userId, now);
          this.notifyRevoked({ kind: "user", userId: session.userId });
        } else {
          await this.repository.revokeSessionFamily(session.familyId, now);
          this.notifyRevoked({ kind: "session", sessionId: session.id });
        }
      }
    }

    return { status: "logged_out" };
  }

  async revokeDeviceSessions(userId: string, deviceId: string): Promise<void> {
    await this.repository.revokeDeviceSessions(userId, deviceId);
    this.notifyRevoked({ kind: "device", userId, deviceId });
  }
}
