import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { test } from "node:test";
import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import {
  parseCreateSessionDTO,
  parseLogoutSessionDTO,
  parseRefreshSessionDTO,
  SchemaValidationError,
} from "@aura/contracts";
import { assertProductionReleaseGate } from "../dist/config/release-gate.js";
import { parseServerEnv } from "../dist/config/env.js";
import {
  IdentityService,
  LocalFakeIdentityVerifier,
  OidcJwtIdentityVerifier,
} from "../dist/auth/identity.service.js";
import { DeviceService } from "../dist/auth/device.service.js";
import { InMemoryRateLimitStore, RateLimitService } from "../dist/auth/rate-limit.service.js";
import { SessionRepository } from "../dist/auth/session.repository.js";
import { SessionService } from "../dist/auth/session.service.js";
import { AuthGuard } from "../dist/auth/auth.guard.js";
import { AuthController } from "../dist/auth/auth.controller.js";

function b64urlJson(obj) {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
}

function signEs256Jwt(privateKey, headerExtra, payload) {
  const header = { alg: "ES256", typ: "JWT", ...headerExtra };
  const input = `${b64urlJson(header)}.${b64urlJson(payload)}`;
  const sig = cryptoSign("sha256", Buffer.from(input, "utf8"), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${input}.${sig.toString("base64url")}`;
}

function createInMemoryAuthPrisma() {
  const users = [];
  const devices = [];
  const sessions = [];
  const consents = [];
  let seq = 0;
  const nextId = (prefix) => `${prefix}-${++seq}`;

  const hydrateSession = (s) => {
    if (!s) return null;
    return {
      ...s,
      user: users.find((u) => u.id === s.userId) ?? null,
      device: devices.find((d) => d.id === s.deviceId) ?? null,
    };
  };

  const prisma = {
    state: { users, devices, sessions, consents },
    user: {
      findUnique: async ({ where }) => {
        if (where.id) return users.find((u) => u.id === where.id) ?? null;
        if (where.identityProvider_identitySubject) {
          const { identityProvider, identitySubject } = where.identityProvider_identitySubject;
          return (
            users.find(
              (u) =>
                u.identityProvider === identityProvider &&
                u.identitySubject === identitySubject
            ) ?? null
          );
        }
        return null;
      },
      create: async ({ data }) => {
        const user = {
          id: data.id ?? nextId("user"),
          handle: data.handle,
          emailHash: data.emailHash,
          identityProvider: data.identityProvider ?? null,
          identitySubject: data.identitySubject ?? null,
          ageConfirmed18Plus: data.ageConfirmed18Plus ?? false,
          homeRegion: "ap-south-1",
          createdAt: new Date(),
          deletedAt: null,
        };
        users.push(user);
        return user;
      },
      update: async ({ where, data }) => {
        const user = users.find((u) => u.id === where.id);
        Object.assign(user, data);
        return user;
      },
    },
    device: {
      findUnique: async ({ where }) => devices.find((d) => d.id === where.id) ?? null,
      findMany: async ({ where }) =>
        devices.filter(
          (d) =>
            d.userId === where.userId &&
            (where.revokedAt === null ? d.revokedAt === null : true)
        ),
      create: async ({ data }) => {
        const device = {
          id: data.id ?? nextId("dev"),
          userId: data.userId,
          platform: data.platform,
          identityKey: data.identityKey,
          pushToken: null,
          revokedAt: null,
          createdAt: new Date(),
        };
        devices.push(device);
        return device;
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const d of devices) {
          if (
            (where.id === undefined || d.id === where.id) &&
            (where.userId === undefined || d.userId === where.userId)
          ) {
            Object.assign(d, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    consentRecord: {
      createMany: async ({ data }) => {
        for (const row of data) {
          consents.push({ id: nextId("consent"), ...row, recordedAt: new Date() });
        }
        return { count: data.length };
      },
    },
    deviceSession: {
      findUnique: async ({ where }) => {
        if (where.accessTokenHash) {
          return hydrateSession(sessions.find((s) => s.accessTokenHash === where.accessTokenHash));
        }
        if (where.refreshTokenHash) {
          return hydrateSession(
            sessions.find((s) => s.refreshTokenHash === where.refreshTokenHash)
          );
        }
        if (where.id) {
          return hydrateSession(sessions.find((s) => s.id === where.id));
        }
        return null;
      },
      create: async ({ data }) => {
        const session = {
          id: data.id ?? nextId("sess"),
          userId: data.userId,
          deviceId: data.deviceId,
          familyId: data.familyId,
          accessTokenHash: data.accessTokenHash,
          refreshTokenHash: data.refreshTokenHash,
          accessExpiresAt: data.accessExpiresAt,
          refreshExpiresAt: data.refreshExpiresAt,
          revokedAt: data.revokedAt ?? null,
          replacedBySessionId: data.replacedBySessionId ?? null,
          createdAt: new Date(),
        };
        sessions.push(session);
        return session;
      },
      update: async ({ where, data }) => {
        const session = sessions.find((s) => s.id === where.id);
        Object.assign(session, data);
        return session;
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const s of sessions) {
          const matchesId = where.id === undefined || s.id === where.id;
          const matchesFamily = where.familyId === undefined || s.familyId === where.familyId;
          const matchesUser = where.userId === undefined || s.userId === where.userId;
          const matchesDevice = where.deviceId === undefined || s.deviceId === where.deviceId;
          const matchesNotRevoked = where.revokedAt === null ? s.revokedAt === null : true;
          const matchesNotReplaced =
            where.replacedBySessionId === null ? s.replacedBySessionId === null : true;
          if (
            matchesId &&
            matchesFamily &&
            matchesUser &&
            matchesDevice &&
            matchesNotRevoked &&
            matchesNotReplaced
          ) {
            Object.assign(s, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    $transaction: async (fn) => fn(prisma),
  };

  return prisma;
}

function makeExecContext(headers = {}, handler = () => {}) {
  const req = { headers };
  return {
    req,
    getHandler: () => handler,
    getClass: () => class DummyController {},
    switchToHttp: () => ({
      getRequest: () => req,
    }),
  };
}

function makeValidConsentBody(identityAssertion, handle = "alice_18", nonce) {
  return {
    identityAssertion,
    handle,
    platform: "ios",
    identityKey: "MTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTI=",
    ageConfirmed18Plus: true,
    termsAccepted: true,
    privacyAccepted: true,
    termsVersion: "v1.0",
    privacyVersion: "v1.0",
    ...(nonce ? { nonce } : {}),
  };
}

test("consent DTO rejects missing or non-literal-true booleans with validation error (400)", () => {
  const base = makeValidConsentBody("fake.token.here");
  assert.doesNotThrow(() => parseCreateSessionDTO(base));

  for (const field of ["ageConfirmed18Plus", "termsAccepted", "privacyAccepted"]) {
    for (const badVal of [false, "true", 1, null, undefined]) {
      const broken = { ...base };
      if (badVal === undefined) {
        delete broken[field];
      } else {
        broken[field] = badVal;
      }
      assert.throws(
        () => parseCreateSessionDTO(broken),
        (err) => err instanceof SchemaValidationError && err.statusCode === 400,
        `Expected 400 when ${field}=${String(badVal)}`
      );
    }
  }

  // Client-supplied emailHash must be rejected as an unknown key
  assert.throws(
    () => parseCreateSessionDTO({ ...base, emailHash: "a".repeat(64) }),
    (err) => err instanceof SchemaValidationError && err.statusCode === 400
  );

  // Refresh / logout schema smoke checks
  assert.throws(
    () => parseRefreshSessionDTO({ refreshToken: "short" }),
    (err) => err instanceof SchemaValidationError && err.statusCode === 400
  );
  assert.doesNotThrow(() => parseLogoutSessionDTO({}));
});

test("LocalFakeIdentityVerifier is forbidden in staging and production", () => {
  assert.throws(
    () => new LocalFakeIdentityVerifier({ env: "staging", issuer: "https://issuer.test", audience: "aura" }),
    /forbidden|staging|production/i
  );
  assert.throws(
    () => new LocalFakeIdentityVerifier({ env: "production", issuer: "https://issuer.test", audience: "aura" }),
    /forbidden|staging|production/i
  );

  assert.throws(
    () =>
      assertProductionReleaseGate({
        NODE_ENV: "production",
        AURA_CRYPTO_MODE: "libsignal-v1",
        AURA_AUTH_MODE: "jwt-verified",
        AURA_IDENTITY_VERIFIER: "test-fake",
        JWT_ACCESS_SECRET: "a_very_strong_random_access_secret_at_least_32_chars",
        JWT_REFRESH_SECRET: "a_very_strong_random_refresh_secret_at_least_32_chars",
      }),
    /identity verifier|test-fake/i
  );

  assert.throws(
    () =>
      parseServerEnv({
        AURA_ENV: "staging",
        DATABASE_URL: "postgresql://aura:pass@db.staging.aura.example:5432/aura",
        REDIS_URL: "rediss://cache.staging.aura.example:6380",
        AURA_API_URL: "https://api.staging.aura.example/v1",
        AURA_SOCKET_URL: "wss://api.staging.aura.example",
        CORS_ORIGIN: "https://app.staging.aura.example",
        JWT_ACCESS_SECRET: "a_very_strong_random_access_secret_at_least_32_chars",
        JWT_REFRESH_SECRET: "a_very_strong_random_refresh_secret_at_least_32_chars",
        AURA_IDENTITY_VERIFIER: "test-fake",
      }),
    /identity verifier|test-fake/i
  );
});

test("AuthGuard denies missing token and ignores spoofed x-aura-user-id header (401)", async () => {
  const prisma = createInMemoryAuthPrisma();
  const repo = new SessionRepository(prisma);
  const verifier = new LocalFakeIdentityVerifier({
    env: "test",
    issuer: "https://issuer.test",
    audience: "aura-api",
    secret: "test_only_hmac_secret_that_is_at_least_32_chars",
  });
  const sessions = new SessionService(repo, IdentityService.withVerifier(verifier));
  const devices = new DeviceService(prisma);
  const reflector = new Reflector();
  const guard = new AuthGuard(reflector, sessions, devices);

  // No Authorization header => 401
  await assert.rejects(
    () => guard.canActivate(makeExecContext({})),
    (err) => err instanceof UnauthorizedException
  );

  // Spoofed x-aura-user-id with no Bearer token => 401
  await assert.rejects(
    () => guard.canActivate(makeExecContext({ "x-aura-user-id": "victim-user-id" })),
    (err) => err instanceof UnauthorizedException
  );
});

test("forged, tampered, expired, wrong-aud, alg:none, and emailHash-only assertions are rejected (401)", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "ES256", use: "sig" };
  const verifier = new OidcJwtIdentityVerifier({
    allowedIssuers: ["https://idp.aura.example"],
    audience: "aura-mobile",
    jwksByKid: new Map([["k1", jwk]]),
  });

  const nowSec = Math.floor(Date.now() / 1000);
  const validPayload = {
    iss: "https://idp.aura.example",
    aud: "aura-mobile",
    sub: "oidc-subject-1",
    iat: nowSec - 10,
    exp: nowSec + 300,
    nonce: "nonce-123456",
  };

  // Valid token passes
  const goodToken = signEs256Jwt(privateKey, { kid: "k1" }, validPayload);
  const verified = await verifier.verify(goodToken, "nonce-123456");
  assert.equal(verified.subject, "oidc-subject-1");
  assert.equal(verified.provider, "https://idp.aura.example");

  // alg: none rejected
  const algNone = `${b64urlJson({ alg: "none", typ: "JWT" })}.${b64urlJson(validPayload)}.`;
  await assert.rejects(() => verifier.verify(algNone), UnauthorizedException);

  // Tampered payload rejected
  const parts = goodToken.split(".");
  const tampered = `${parts[0]}.${b64urlJson({ ...validPayload, sub: "attacker" })}.${parts[2]}`;
  await assert.rejects(() => verifier.verify(tampered), UnauthorizedException);

  // Expired token rejected
  const expired = signEs256Jwt(privateKey, { kid: "k1" }, { ...validPayload, exp: nowSec - 300 });
  await assert.rejects(() => verifier.verify(expired), UnauthorizedException);

  // Wrong audience rejected
  const wrongAud = signEs256Jwt(privateKey, { kid: "k1" }, { ...validPayload, aud: "other-app" });
  await assert.rejects(() => verifier.verify(wrongAud), UnauthorizedException);

  // Missing sub with emailHash rejected (cannot use emailHash as identity)
  const noSub = signEs256Jwt(
    privateKey,
    { kid: "k1" },
    { ...validPayload, sub: undefined, emailHash: "client_supplied_hash" }
  );
  await assert.rejects(() => verifier.verify(noSub), UnauthorizedException);

  // Nonce mismatch rejected
  await assert.rejects(() => verifier.verify(goodToken, "wrong-nonce"), UnauthorizedException);
});

test("session lifecycle: hash-only storage, refresh rotation, replay revokes family, expired refresh denied, revoked device enforced, cross-user access 403", async () => {
  const prisma = createInMemoryAuthPrisma();
  const repo = new SessionRepository(prisma);
  const verifier = new LocalFakeIdentityVerifier({
    env: "test",
    issuer: "https://issuer.test",
    audience: "aura-api",
    secret: "test_only_hmac_secret_that_is_at_least_32_chars",
  });
  const sessions = new SessionService(repo, IdentityService.withVerifier(verifier));
  const devices = new DeviceService(prisma);
  const rateLimit = new RateLimitService(new InMemoryRateLimitStore());
  const authController = new AuthController(prisma, sessions, devices, rateLimit);
  const guard = new AuthGuard(new Reflector(), sessions, devices);

  const assertA = verifier.mintTestAssertion({ subject: "sub-alice" });
  const assertB = verifier.mintTestAssertion({ subject: "sub-bob" });

  // Issue session A & B
  const sessA = await authController.createSession(makeValidConsentBody(assertA, "alice_18"));
  const sessB = await authController.createSession(makeValidConsentBody(assertB, "bob_18"));

  // Raw tokens are NEVER stored in DB; only SHA-256 hashes
  const storedA = prisma.state.sessions.find((s) => s.id === sessA.sessionId);
  assert.ok(storedA);
  assert.notEqual(storedA.accessTokenHash, sessA.accessToken);
  assert.notEqual(storedA.refreshTokenHash, sessA.refreshToken);
  assert.equal(
    storedA.accessTokenHash,
    createHash("sha256").update(sessA.accessToken).digest("hex")
  );

  // Bearer auth succeeds & attaches principal
  const ctxA = makeExecContext({ authorization: `Bearer ${sessA.accessToken}` });
  assert.equal(await guard.canActivate(ctxA), true);
  assert.deepEqual(ctxA.req.principal, {
    userId: sessA.userId,
    deviceId: sessA.deviceId,
    sessionId: sessA.sessionId,
  });

  // Cross-user device access => 403
  await assert.rejects(
    () => authController.getActiveDevices(ctxA.req.principal, sessB.userId),
    (err) => err instanceof ForbiddenException
  );

  // Same user device access succeeds
  const ownDevices = await authController.getActiveDevices(ctxA.req.principal, sessA.userId);
  assert.equal(ownDevices.userId, sessA.userId);
  assert.equal(ownDevices.devices.length, 1);

  // Refresh rotates tokens
  const rotatedA = await authController.refreshSession({ refreshToken: sessA.refreshToken });
  assert.notEqual(rotatedA.accessToken, sessA.accessToken);
  assert.notEqual(rotatedA.refreshToken, sessA.refreshToken);

  // Old access token no longer works (401)
  await assert.rejects(
    () => sessions.authenticate(sessA.accessToken),
    (err) => err instanceof UnauthorizedException
  );

  // Replay of old refresh token => 401 AND revokes entire session family (including rotatedA)
  await assert.rejects(
    () => authController.refreshSession({ refreshToken: sessA.refreshToken }),
    (err) => err instanceof UnauthorizedException
  );
  await assert.rejects(
    () => sessions.authenticate(rotatedA.accessToken),
    (err) => err instanceof UnauthorizedException
  );
  await assert.rejects(
    () => authController.refreshSession({ refreshToken: rotatedA.refreshToken }),
    (err) => err instanceof UnauthorizedException
  );

  // Expired refresh token => 401
  const storedB = prisma.state.sessions.find((s) => s.id === sessB.sessionId);
  storedB.refreshExpiresAt = new Date(Date.now() - 1000);
  await assert.rejects(
    () => authController.refreshSession({ refreshToken: sessB.refreshToken }),
    (err) => err instanceof UnauthorizedException
  );

  // Revoked device => 401 even for fresh session
  const sessC = await authController.createSession(
    makeValidConsentBody(verifier.mintTestAssertion({ subject: "sub-carol" }), "carol_18")
  );
  await sessions.authenticate(sessC.accessToken); // works before revoke
  await prisma.device.updateMany({
    where: { id: sessC.deviceId, userId: sessC.userId },
    data: { revokedAt: new Date() },
  });
  await assert.rejects(
    () => sessions.authenticate(sessC.accessToken),
    (err) => err instanceof UnauthorizedException
  );
});

test("concurrent refresh with the same token prevents fork and revokes entire family", async () => {
  const prisma = createInMemoryAuthPrisma();
  const repo = new SessionRepository(prisma);
  const verifier = new LocalFakeIdentityVerifier({
    env: "test",
    issuer: "https://issuer.test",
    audience: "aura-api",
    secret: "test_only_hmac_secret_that_is_at_least_32_chars",
  });
  const sessions = new SessionService(repo, IdentityService.withVerifier(verifier));
  const devices = new DeviceService(prisma);
  const rateLimit = new RateLimitService(new InMemoryRateLimitStore());
  const authController = new AuthController(prisma, sessions, devices, rateLimit);

  const sess = await authController.createSession(
    makeValidConsentBody(verifier.mintTestAssertion({ subject: "sub-race" }), "race_user")
  );
  const originalFamilyId = prisma.state.sessions.find((s) => s.id === sess.sessionId).familyId;

  const results = await Promise.allSettled([
    authController.refreshSession({ refreshToken: sess.refreshToken }),
    authController.refreshSession({ refreshToken: sess.refreshToken }),
  ]);

  const fulfilled = results.filter((r) => r.status === "fulfilled");
  const rejected = results.filter((r) => r.status === "rejected");

  assert.equal(rejected.length, 1, "Second concurrent refresh must be rejected as replay");
  assert.ok(rejected[0].reason instanceof UnauthorizedException);

  // Only one child session may have been created in this family
  const familySessions = prisma.state.sessions.filter((s) => s.familyId === originalFamilyId);
  assert.equal(familySessions.length, 2, "Must not fork more than one child session");

  // Entire family must be revoked after replay detection
  for (const s of familySessions) {
    assert.ok(s.revokedAt !== null, `Session ${s.id} in family must be revoked`);
  }
  if (fulfilled.length === 1) {
    await assert.rejects(
      () => sessions.authenticate(fulfilled[0].value.accessToken),
      (err) => err instanceof UnauthorizedException
    );
  }
});

test("AuthGuard rejects a revoked device even if session row is not yet revoked", async () => {
  const prisma = createInMemoryAuthPrisma();
  const repo = new SessionRepository(prisma);
  const verifier = new LocalFakeIdentityVerifier({
    env: "test",
    issuer: "https://issuer.test",
    audience: "aura-api",
    secret: "test_only_hmac_secret_that_is_at_least_32_chars",
  });
  const sessions = new SessionService(repo, IdentityService.withVerifier(verifier));
  const devices = new DeviceService(prisma);
  const guard = new AuthGuard(new Reflector(), sessions, devices);

  const sess = await sessions.createSession(
    makeValidConsentBody(verifier.mintTestAssertion({ subject: "sub-guard-rev" }), "guard_rev")
  );
  const origAuthenticate = sessions.authenticate.bind(sessions);
  sessions.authenticate = async () => ({
    userId: sess.userId,
    deviceId: sess.deviceId,
    sessionId: sess.sessionId,
  });

  await prisma.device.updateMany({
    where: { id: sess.deviceId, userId: sess.userId },
    data: { revokedAt: new Date() },
  });

  await assert.rejects(
    () => guard.canActivate(makeExecContext({ authorization: `Bearer ${sess.accessToken}` })),
    (err) => err instanceof ForbiddenException
  );

  sessions.authenticate = origAuthenticate;
});

test("SessionService.logout handles single session family, revokeAllDevices, and refresh-token fallback", async () => {
  const prisma = createInMemoryAuthPrisma();
  const repo = new SessionRepository(prisma);
  const verifier = new LocalFakeIdentityVerifier({
    env: "test",
    issuer: "https://issuer.test",
    audience: "aura-api",
    secret: "test_only_hmac_secret_that_is_at_least_32_chars",
  });
  const sessions = new SessionService(repo, IdentityService.withVerifier(verifier));
  const revocationEvents = [];
  sessions.registerRevocationListener((evt) => revocationEvents.push(evt));

  const assertion1 = verifier.mintTestAssertion({ subject: "sub-logout-user" });
  const dev1 = await sessions.createSession(makeValidConsentBody(assertion1, "logout_user"));
  const dev2 = await sessions.createSession(
    makeValidConsentBody(verifier.mintTestAssertion({ subject: "sub-logout-user" }), "logout_user")
  );

  // Single-session logout revokes only dev1 family and notifies session revocation
  await sessions.logout({ accessToken: dev1.accessToken });
  await assert.rejects(() => sessions.authenticate(dev1.accessToken), UnauthorizedException);
  await assert.doesNotReject(() => sessions.authenticate(dev2.accessToken));
  assert.deepEqual(revocationEvents[0], { kind: "session", sessionId: dev1.sessionId });

  // Refresh-token fallback when access token is invalid/expired
  const dev3 = await sessions.createSession(
    makeValidConsentBody(verifier.mintTestAssertion({ subject: "sub-logout-user" }), "logout_user")
  );
  await sessions.logout({
    accessToken: "invalid_expired_token_placeholder_32chars",
    refreshToken: dev3.refreshToken,
  });
  await assert.rejects(() => sessions.authenticate(dev3.accessToken), UnauthorizedException);
  assert.deepEqual(revocationEvents[1], { kind: "session", sessionId: dev3.sessionId });

  // revokeAllDevices revokes remaining active sessions for the user and notifies user revocation
  const dev4 = await sessions.createSession(
    makeValidConsentBody(verifier.mintTestAssertion({ subject: "sub-logout-user" }), "logout_user")
  );
  await sessions.logout({ accessToken: dev2.accessToken, revokeAllDevices: true });
  await assert.rejects(() => sessions.authenticate(dev2.accessToken), UnauthorizedException);
  await assert.rejects(() => sessions.authenticate(dev4.accessToken), UnauthorizedException);
  assert.deepEqual(revocationEvents[2], { kind: "user", userId: dev2.userId });
});

