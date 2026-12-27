import assert from "node:assert/strict";
import { test } from "node:test";
import { UnauthorizedException } from "@nestjs/common";
import {
  SchemaValidationError,
  parseCreateDeletionRequestDTO,
} from "@aura/contracts";
import { AuthGuard } from "../dist/auth/auth.guard.js";
import { DeviceService } from "../dist/auth/device.service.js";
import {
  InMemoryRateLimitStore,
  RateLimitService,
} from "../dist/auth/rate-limit.service.js";
import { SessionRepository } from "../dist/auth/session.repository.js";
import { DeletionService } from "../dist/privacy/deletion.service.js";
import { PrivacyController } from "../dist/privacy/privacy.controller.js";
import { ReportService } from "../dist/privacy/report.service.js";
import { Reflector } from "@nestjs/core";

const UUID = {
  alice: "11111111-1111-4111-8111-111111111111",
  bob: "22222222-2222-4222-8222-222222222222",
  devAlice1: "aaaa1111-1111-4111-8111-111111111111",
  devAlice2: "aaaa2222-2222-4222-8222-222222222222",
  devBob1: "bbbb1111-1111-4111-8111-111111111111",
  sessAlice1: "55551111-1111-4111-8111-111111111111",
  sessAlice2: "55552222-2222-4222-8222-222222222222",
  msg1: "f1111111-1111-4111-8111-111111111111",
};

const ALICE_EMAIL_HASH = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6";
const UNKNOWN_EMAIL_HASH = "deadbeefcafebabe0011223344556677";

function createDeletionHarness() {
  const users = new Map([
    [
      UUID.alice,
      {
        id: UUID.alice,
        handle: "alice",
        emailHash: ALICE_EMAIL_HASH,
        identityProvider: "apple",
        identitySubject: "sub-alice-123",
        deletedAt: null,
      },
    ],
    [
      UUID.bob,
      {
        id: UUID.bob,
        handle: "bob",
        emailHash: "bbbbccccddddeeeeffff000011112222",
        identityProvider: "google",
        identitySubject: "sub-bob-456",
        deletedAt: null,
      },
    ],
  ]);

  const devices = new Map([
    [UUID.devAlice1, { id: UUID.devAlice1, userId: UUID.alice, revokedAt: null, pushToken: "tok-1", identityKey: "ik-alice-1" }],
    [UUID.devAlice2, { id: UUID.devAlice2, userId: UUID.alice, revokedAt: null, pushToken: "tok-2", identityKey: "ik-alice-2" }],
    [UUID.devBob1, { id: UUID.devBob1, userId: UUID.bob, revokedAt: null, pushToken: "tok-b", identityKey: "ik-bob-1" }],
  ]);

  const sessions = new Map([
    [UUID.sessAlice1, { id: UUID.sessAlice1, userId: UUID.alice, deviceId: UUID.devAlice1, revokedAt: null }],
    [UUID.sessAlice2, { id: UUID.sessAlice2, userId: UUID.alice, deviceId: UUID.devAlice2, revokedAt: null }],
  ]);

  let prekeys = [
    { id: "pk-1", deviceId: UUID.devAlice1 },
    { id: "pk-2", deviceId: UUID.devAlice2 },
    { id: "pk-b", deviceId: UUID.devBob1 },
  ];
  let invites = [
    { id: "inv-1", inviterId: UUID.alice },
    { id: "inv-b", inviterId: UUID.bob },
  ];
  let moods = [
    { id: "mood-1", userId: UUID.alice },
    { id: "mood-b", userId: UUID.bob },
  ];
  let receipts = [
    { id: "rcpt-1", userId: UUID.alice, messageId: UUID.msg1 },
    { id: "rcpt-b", userId: UUID.bob, messageId: UUID.msg1 },
  ];
  let consents = [
    { id: "con-1", userId: UUID.alice },
    { id: "con-b", userId: UUID.bob },
  ];
  let blocks = [
    { id: "blk-1", blockerId: UUID.alice, blockedId: UUID.bob },
  ];
  const abuseReports = [
    {
      id: "rep-1",
      reporterUserId: UUID.bob,
      reportedUserId: UUID.alice,
      reason: "harassment",
      verificationStatus: "unverified_user_report",
    },
  ];
  const deletionRequests = [];
  const disconnectedUsers = [];

  const dbOps = {
    user: {
      findUnique: async ({ where }) => {
        if (where.id) return users.get(where.id) ?? null;
        if (where.emailHash) {
          for (const u of users.values()) {
            if (u.emailHash === where.emailHash) return u;
          }
          return null;
        }
        if (where.identityProvider_identitySubject) {
          const { identityProvider, identitySubject } = where.identityProvider_identitySubject;
          for (const u of users.values()) {
            if (
              u.identityProvider === identityProvider &&
              u.identitySubject === identitySubject
            ) {
              return u;
            }
          }
          return null;
        }
        return null;
      },
      update: async ({ where, data }) => {
        const u = users.get(where.id);
        if (!u) throw new Error("User not found");
        Object.assign(u, data);
        return u;
      },
    },
    device: {
      findUnique: async ({ where }) => devices.get(where.id) ?? null,
      create: async ({ data }) => {
        const id = `dev-new-${devices.size + 1}`;
        const row = { id, revokedAt: null, pushToken: null, ...data };
        devices.set(id, row);
        return row;
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const d of devices.values()) {
          if (d.userId === where.userId && (where.revokedAt === undefined || d.revokedAt === where.revokedAt)) {
            Object.assign(d, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    deviceSession: {
      create: async ({ data }) => {
        const id = `dev-new-${devices.size + 1}`;
        const row = { id, revokedAt: null, pushToken: null, ...data };
        devices.set(id, row);
        return row;
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const s of sessions.values()) {
          if (s.userId === where.userId && (where.revokedAt === undefined || s.revokedAt === where.revokedAt)) {
            Object.assign(s, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    prekey: {
      deleteMany: async ({ where }) => {
        const targetDeviceIds = new Set(
          [...devices.values()]
            .filter((d) => d.userId === where.device.userId)
            .map((d) => d.id)
        );
        const before = prekeys.length;
        prekeys = prekeys.filter((p) => !targetDeviceIds.has(p.deviceId));
        return { count: before - prekeys.length };
      },
    },
    inviteToken: {
      deleteMany: async ({ where }) => {
        const before = invites.length;
        invites = invites.filter((i) => i.inviterId !== where.inviterId);
        return { count: before - invites.length };
      },
    },
    encryptedMoodEnvelope: {
      deleteMany: async ({ where }) => {
        const before = moods.length;
        moods = moods.filter((m) => m.userId !== where.userId);
        return { count: before - moods.length };
      },
    },
    messageReceipt: {
      deleteMany: async ({ where }) => {
        const before = receipts.length;
        receipts = receipts.filter((r) => r.userId !== where.userId);
        return { count: before - receipts.length };
      },
    },
    consentRecord: {
      createMany: async ({ data }) => {
        consents.push(...data);
        return { count: data.length };
      },
      deleteMany: async ({ where }) => {
        const before = consents.length;
        consents = consents.filter((c) => c.userId !== where.userId);
        return { count: before - consents.length };
      },
    },
    blockedUser: {
      deleteMany: async ({ where }) => {
        const before = blocks.length;
        blocks = blocks.filter((b) => {
          if (Array.isArray(where.OR)) {
            return !where.OR.some(
              (cond) =>
                (cond.blockerId !== undefined && b.blockerId === cond.blockerId) ||
                (cond.blockedId !== undefined && b.blockedId === cond.blockedId)
            );
          }
          return true;
        });
        return { count: before - blocks.length };
      },
    },
    accountDeletionRequest: {
      create: async ({ data }) => {
        const row = {
          id: `delreq-${deletionRequests.length + 1}`,
          createdAt: new Date(),
          completedAt: null,
          ...data,
        };
        deletionRequests.push(row);
        return row;
      },
    },
  };

  const prisma = {
    ...dbOps,
    $transaction: async (fn) => fn(dbOps),
  };

  const gateway = {
    evictBlockedPair: async () => {},
    broadcastDeviceRevoked: () => {},
    disconnectDeviceSockets: () => {},
    disconnectUserSockets: (userId) => disconnectedUsers.push(userId),
  };

  const deviceService = new DeviceService(prisma);
  const rateLimitService = new RateLimitService(new InMemoryRateLimitStore());
  const sessionService = {
    authenticate: async () => {
      throw new UnauthorizedException("Invalid token");
    },
    revokeDeviceSessions: async () => {},
  };
  const reportService = new ReportService(prisma);
  const deletionService = new DeletionService(prisma, gateway, deviceService);
  const controller = new PrivacyController(
    prisma,
    gateway,
    sessionService,
    deviceService,
    rateLimitService,
    reportService,
    deletionService
  );

  return {
    prisma,
    gateway,
    deviceService,
    sessionService,
    deletionService,
    controller,
    getState: () => ({
      users,
      devices,
      sessions,
      prekeys,
      invites,
      moods,
      receipts,
      consents,
      blocks,
      abuseReports,
      deletionRequests,
      disconnectedUsers,
    }),
  };
}

test("unauthenticated DELETE /v1/account is denied with 401 by AuthGuard", async () => {
  const h = createDeletionHarness();
  const guard = new AuthGuard(new Reflector(), h.sessionService, h.deviceService);
  const mockContext = {
    getHandler: () => h.controller.deleteAccount,
    getClass: () => PrivacyController,
    switchToHttp: () => ({
      getRequest: () => ({ headers: {} }),
    }),
  };

  await assert.rejects(() => guard.canActivate(mockContext), UnauthorizedException);
  assert.equal(h.getState().users.get(UUID.alice).deletedAt, null);
});

test("DELETE /v1/account revokes devices/sessions, disconnects sockets, deletes personal rows, retains abuse report exception", async () => {
  const h = createDeletionHarness();
  const alicePrincipal = {
    userId: UUID.alice,
    deviceId: UUID.devAlice1,
    sessionId: UUID.sessAlice1,
  };

  const receipt = await h.controller.deleteAccount(alicePrincipal);

  assert.equal(receipt.status, "deleted");
  assert.equal(typeof receipt.deletedAt, "string");
  assert.ok(!Number.isNaN(Date.parse(receipt.deletedAt)));
  assert.ok(Array.isArray(receipt.retainedExceptions));
  assert.ok(receipt.retainedExceptions.length >= 1);

  const state = h.getState();
  // User marked deleted and identifiers scrubbed
  const deletedAlice = state.users.get(UUID.alice);
  assert.ok(deletedAlice.deletedAt instanceof Date);
  assert.equal(deletedAlice.handle, `deleted_${UUID.alice}`);
  assert.equal(deletedAlice.emailHash, `deleted:${UUID.alice}`);
  assert.equal(deletedAlice.identityProvider, null);
  assert.equal(deletedAlice.identitySubject, null);
  // Bob untouched
  assert.equal(state.users.get(UUID.bob).deletedAt, null);
  assert.equal(state.users.get(UUID.bob).handle, "bob");

  // All of Alice's devices revoked, push tokens cleared, identityKey wiped
  assert.ok(state.devices.get(UUID.devAlice1).revokedAt instanceof Date);
  assert.equal(state.devices.get(UUID.devAlice1).pushToken, null);
  assert.equal(state.devices.get(UUID.devAlice1).identityKey, "");
  assert.ok(state.devices.get(UUID.devAlice2).revokedAt instanceof Date);
  assert.equal(state.devices.get(UUID.devAlice2).pushToken, null);
  assert.equal(state.devices.get(UUID.devAlice2).identityKey, "");
  assert.equal(state.devices.get(UUID.devBob1).revokedAt, null);
  assert.equal(state.devices.get(UUID.devBob1).identityKey, "ik-bob-1");

  // All of Alice's sessions revoked
  assert.ok(state.sessions.get(UUID.sessAlice1).revokedAt instanceof Date);
  assert.ok(state.sessions.get(UUID.sessAlice2).revokedAt instanceof Date);

  // Personal rows purged (Bob's preserved)
  assert.deepEqual(
    state.prekeys.map((p) => p.id),
    ["pk-b"]
  );
  assert.deepEqual(
    state.invites.map((i) => i.id),
    ["inv-b"]
  );
  assert.deepEqual(
    state.moods.map((m) => m.id),
    ["mood-b"]
  );
  assert.deepEqual(
    state.receipts.map((r) => r.id),
    ["rcpt-b"]
  );
  assert.deepEqual(
    state.consents.map((c) => c.id),
    ["con-b"]
  );
  assert.equal(state.blocks.length, 0);

  // Retained abuse report exception preserved
  assert.equal(state.abuseReports.length, 1);

  // All user sockets disconnected
  assert.deepEqual(state.disconnectedUsers, [UUID.alice]);
});

test("repeat DELETE /v1/account call is idempotent and safe", async () => {
  const h = createDeletionHarness();
  const alicePrincipal = {
    userId: UUID.alice,
    deviceId: UUID.devAlice1,
    sessionId: UUID.sessAlice1,
  };

  const first = await h.controller.deleteAccount(alicePrincipal);
  const second = await h.controller.deleteAccount(alicePrincipal);

  assert.equal(second.status, "deleted");
  assert.equal(second.deletedAt, first.deletedAt);
  assert.deepEqual(second.retainedExceptions, first.retainedExceptions);
});

test("POST /v1/account/deletion-requests is public, validates strictly, creates pending hashed request, and never deletes account or leaks existence", async () => {
  const h = createDeletionHarness();
  const guard = new AuthGuard(new Reflector(), h.sessionService, h.deviceService);
  const publicContext = {
    getHandler: () => h.controller.requestAccountDeletion,
    getClass: () => PrivacyController,
    switchToHttp: () => ({
      getRequest: () => ({ headers: {} }),
    }),
  };

  // Must be reachable without auth token (@Public())
  assert.equal(await guard.canActivate(publicContext), true);

  // Rejects unknown fields or missing emailHash
  assert.throws(
    () => parseCreateDeletionRequestDTO({ handle: "alice" }),
    SchemaValidationError
  );
  assert.throws(
    () => parseCreateDeletionRequestDTO({ emailHash: ALICE_EMAIL_HASH, extra: "nope" }),
    SchemaValidationError
  );

  // DTO parser normalizes "@Alice" -> "alice"
  assert.deepEqual(
    parseCreateDeletionRequestDTO({ emailHash: ALICE_EMAIL_HASH, handle: "@Alice" }),
    { emailHash: ALICE_EMAIL_HASH, handle: "alice" }
  );

  // Existing account request (normalized handle)
  const resExisting = await h.controller.requestAccountDeletion(
    { emailHash: ALICE_EMAIL_HASH, handle: "alice" },
    { ip: "127.0.0.1" }
  );
  // Unknown account request
  const resUnknown = await h.controller.requestAccountDeletion(
    { emailHash: UNKNOWN_EMAIL_HASH, handle: "nonexistent_user" },
    { ip: "127.0.0.1" }
  );

  // Both return identical shape & message (no existence leak)
  assert.equal(resExisting.status, "pending_verification");
  assert.equal(resUnknown.status, "pending_verification");
  assert.equal(resExisting.message, resUnknown.message);

  const state = h.getState();
  assert.equal(state.deletionRequests.length, 2);
  assert.equal(state.deletionRequests[0].userId, UUID.alice);
  assert.equal(state.deletionRequests[1].userId, null);
  assert.equal(state.deletionRequests[0].status, "pending_verification");
  assert.equal(state.deletionRequests[0].tokenHash.length, 64); // SHA-256 hex
  assert.ok(state.deletionRequests[0].expiresAt.getTime() > Date.now());
  // Account MUST NOT be deleted without verification proof
  assert.equal(state.users.get(UUID.alice).deletedAt, null);
  assert.equal(state.devices.get(UUID.devAlice1).revokedAt, null);
  assert.equal(state.sessions.get(UUID.sessAlice1).revokedAt, null);
  assert.equal(state.disconnectedUsers.length, 0);
});

test("SessionRepository.upsertVerifiedAccountAndDevice rejects tombstoned deleted user", async () => {
  const h = createDeletionHarness();
  const alice = h.getState().users.get(UUID.alice);
  alice.deletedAt = new Date("2026-01-01T00:00:00.000Z");

  const repo = new SessionRepository(h.prisma);
  const devicesBefore = h.getState().devices.size;
  const consentsBefore = h.getState().consents.length;

  await assert.rejects(
    () =>
      repo.upsertVerifiedAccountAndDevice({
        provider: "apple",
        subject: "sub-alice-123",
        handle: "alice",
        platform: "ios",
        identityKey: "ik-new",
        termsVersion: "2026-01",
        privacyVersion: "2026-01",
      }),
    UnauthorizedException
  );

  assert.equal(h.getState().devices.size, devicesBefore);
  assert.equal(h.getState().consents.length, consentsBefore);
});

test("revoked device DELETE /v1/account is rejected for an active non-deleted user", async () => {
  const h = createDeletionHarness();
  h.getState().devices.get(UUID.devAlice1).revokedAt = new Date("2026-01-01T00:00:00.000Z");

  await assert.rejects(
    () =>
      h.controller.deleteAccount({
        userId: UUID.alice,
        deviceId: UUID.devAlice1,
        sessionId: UUID.sessAlice1,
      }),
    (err) => err?.status === 403
  );

  assert.equal(h.getState().users.get(UUID.alice).deletedAt, null);
  assert.equal(h.getState().disconnectedUsers.length, 0);
});
