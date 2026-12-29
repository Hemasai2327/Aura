import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import {
  MAX_MOOD_EXPIRY_MS,
  SchemaValidationError,
  parseEncryptedMoodUpdateDTO,
} from "@aura/contracts";
import { DeviceService } from "../dist/auth/device.service.js";
import {
  DEFAULT_RATE_LIMIT_POLICIES,
  InMemoryRateLimitStore,
  RateLimitService,
} from "../dist/auth/rate-limit.service.js";
import { MoodsController } from "../dist/moods/moods.controller.js";
import { PrivacyController } from "../dist/privacy/privacy.controller.js";
import { ReportService, UNVERIFIED_USER_REPORT } from "../dist/privacy/report.service.js";

const UUID = {
  alice: "11111111-1111-4111-8111-111111111111",
  bob: "22222222-2222-4222-8222-222222222222",
  carol: "33333333-3333-4333-8333-333333333333",
  stranger: "44444444-4444-4444-8444-444444444444",
  devAlice: "aaaa1111-1111-4111-8111-111111111111",
  devBob: "bbbb1111-1111-4111-8111-111111111111",
  devCarol: "cccc1111-1111-4111-8111-111111111111",
  devStranger: "dddd1111-1111-4111-8111-111111111111",
  convAliceBob: "e1111111-1111-4111-8111-111111111111",
  convBobCarol: "e2222222-2222-4222-8222-222222222222",
  msgFromBobInAliceBob: "f1111111-1111-4111-8111-111111111111",
  msgFromAliceInAliceBob: "f2222222-2222-4222-8222-222222222222",
  msgFromCarolInBobCarol: "f3333333-3333-4333-8333-333333333333",
  missingMsg: "f9999999-9999-4999-8999-999999999999",
  missingUser: "99999999-9999-4999-8999-999999999999",
  sessAlice: "55551111-1111-4111-8111-111111111111",
  sessBob: "55552222-2222-4222-8222-222222222222",
  sessCarol: "55553333-3333-4333-8333-333333333333",
  sessStranger: "55554444-4444-4444-8444-444444444444",
};

const PRINCIPALS = {
  alice: { userId: UUID.alice, deviceId: UUID.devAlice, sessionId: UUID.sessAlice },
  bob: { userId: UUID.bob, deviceId: UUID.devBob, sessionId: UUID.sessBob },
  carol: { userId: UUID.carol, deviceId: UUID.devCarol, sessionId: UUID.sessCarol },
  stranger: { userId: UUID.stranger, deviceId: UUID.devStranger, sessionId: UUID.sessStranger },
};

function createHarness() {
  const users = new Map([
    [UUID.alice, { id: UUID.alice, deletedAt: null }],
    [UUID.bob, { id: UUID.bob, deletedAt: null }],
    [UUID.carol, { id: UUID.carol, deletedAt: null }],
    [UUID.stranger, { id: UUID.stranger, deletedAt: null }],
  ]);

  const devices = new Map([
    [UUID.devAlice, { id: UUID.devAlice, userId: UUID.alice, revokedAt: null }],
    [UUID.devBob, { id: UUID.devBob, userId: UUID.bob, revokedAt: null }],
    [UUID.devCarol, { id: UUID.devCarol, userId: UUID.carol, revokedAt: null }],
    [UUID.devStranger, { id: UUID.devStranger, userId: UUID.stranger, revokedAt: null }],
  ]);

  const memberships = [
    { conversationId: UUID.convAliceBob, userId: UUID.alice },
    { conversationId: UUID.convAliceBob, userId: UUID.bob },
    { conversationId: UUID.convBobCarol, userId: UUID.bob },
    { conversationId: UUID.convBobCarol, userId: UUID.carol },
  ];

  const messages = new Map([
    [
      UUID.msgFromBobInAliceBob,
      {
        id: UUID.msgFromBobInAliceBob,
        conversationId: UUID.convAliceBob,
        senderUserId: UUID.bob,
      },
    ],
    [
      UUID.msgFromAliceInAliceBob,
      {
        id: UUID.msgFromAliceInAliceBob,
        conversationId: UUID.convAliceBob,
        senderUserId: UUID.alice,
      },
    ],
    [
      UUID.msgFromCarolInBobCarol,
      {
        id: UUID.msgFromCarolInBobCarol,
        conversationId: UUID.convBobCarol,
        senderUserId: UUID.carol,
      },
    ],
  ]);

  const blocks = [];
  const moods = [];
  const reports = [];
  const events = [];

  const prisma = {
    user: {
      findUnique: async ({ where }) => users.get(where.id) ?? null,
      delete: async ({ where }) => {
        users.delete(where.id);
        return { id: where.id };
      },
    },
    device: {
      findUnique: async ({ where }) => devices.get(where.id) ?? null,
      updateMany: async () => ({ count: 1 }),
    },
    conversationMember: {
      findUnique: async ({ where }) => {
        const { conversationId, userId } = where.conversationId_userId;
        return (
          memberships.find(
            (m) => m.conversationId === conversationId && m.userId === userId
          ) ?? null
        );
      },
      findFirst: async ({ where }) => {
        const ownerId = where.userId;
        const peerId = where.conversation?.members?.some?.userId;
        if (!ownerId || !peerId) return null;
        const ownerConvs = new Set(
          memberships.filter((m) => m.userId === ownerId).map((m) => m.conversationId)
        );
        const shared = memberships.find(
          (m) => m.userId === peerId && ownerConvs.has(m.conversationId)
        );
        return shared ? { conversationId: shared.conversationId } : null;
      },
    },
    messageEnvelope: {
      findUnique: async ({ where }) => messages.get(where.id) ?? null,
    },
    blockedUser: {
      findFirst: async ({ where }) => {
        const orList = where.OR ?? [];
        return (
          blocks.find((b) =>
            orList.some(
              (cond) => b.blockerId === cond.blockerId && b.blockedId === cond.blockedId
            )
          ) ?? null
        );
      },
      upsert: async ({ create }) => {
        const existing = blocks.find(
          (b) => b.blockerId === create.blockerId && b.blockedId === create.blockedId
        );
        if (!existing) blocks.push(create);
        return create;
      },
      deleteMany: async ({ where }) => {
        let count = 0;
        for (let i = blocks.length - 1; i >= 0; i -= 1) {
          if (
            blocks[i].blockerId === where.blockerId &&
            blocks[i].blockedId === where.blockedId
          ) {
            blocks.splice(i, 1);
            count += 1;
          }
        }
        return { count };
      },
    },
    encryptedMoodEnvelope: {
      findFirst: async ({ where }) => {
        const rows = moods
          .filter((m) => m.userId === where.userId)
          .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
        return rows[0] ?? null;
      },
      deleteMany: async ({ where }) => {
        let count = 0;
        for (let i = moods.length - 1; i >= 0; i -= 1) {
          const row = moods[i];
          const matchUser = where.userId === undefined || row.userId === where.userId;
          const matchExp =
            where.expiresAt?.lte === undefined ||
            row.expiresAt.getTime() <= where.expiresAt.lte.getTime();
          if (matchUser && matchExp) {
            moods.splice(i, 1);
            count += 1;
          }
        }
        return { count };
      },
      create: async ({ data }) => {
        const row = {
          id: `mood-${moods.length + 1}`,
          ...data,
          allowedRecipientIds: data.allowedRecipientIds ?? [],
          updatedAt: new Date(),
        };
        moods.push(row);
        return row;
      },
    },
    abuseReport: {
      create: async ({ data }) => {
        const row = {
          id: `report-${reports.length + 1}`,
          ...data,
          createdAt: new Date(),
        };
        reports.push(row);
        return row;
      },
    },
    $transaction: async (fn) => fn({ encryptedMoodEnvelope: prisma.encryptedMoodEnvelope }),
  };

  const deviceService = new DeviceService(prisma);
  const rateLimitService = new RateLimitService(new InMemoryRateLimitStore());
  const sessionService = { revokeDeviceSessions: async () => {} };
  const gateway = {
    evictBlockedPair: async (a, b) => events.push(["evict", a, b]),
    broadcastDeviceRevoked: () => {},
    disconnectDeviceSockets: () => {},
    disconnectUserSockets: () => {},
  };
  const reportService = new ReportService(prisma);
  const moodsController = new MoodsController(prisma, deviceService, rateLimitService);
  const privacyController = new PrivacyController(
    prisma,
    gateway,
    sessionService,
    deviceService,
    rateLimitService,
    reportService,
    {
      deleteAccount: async (p) => {
        gateway.disconnectUserSockets(p.userId);
        return { status: "deleted", deletedAt: new Date().toISOString(), retainedExceptions: [] };
      },
      createExternalDeletionRequest: async () => ({}),
    }
  );

  return {
    prisma,
    moods,
    reports,
    blocks,
    events,
    reportService,
    moodsController,
    privacyController,
  };
}

function futureIso(msFromNow) {
  return new Date(Date.now() + msFromNow).toISOString();
}

function makeMoodDto(overrides = {}) {
  return {
    visibility: "only_me",
    visibilityKeyId: "vis-key-1",
    ciphertextB64: "Y3QtdGVzdA==",
    nonceB64: "bm9uY2UtMQ==",
    expiresAt: futureIso(60 * 60 * 1000),
    ...overrides,
  };
}

test("only_me mood is accessible to owner and never accessible to peers", async () => {
  const h = createHarness();
  await h.moodsController.updateMood(PRINCIPALS.alice, makeMoodDto({ visibility: "only_me" }));

  // Owner can read own mood
  const own = await h.moodsController.getMood(PRINCIPALS.alice, UUID.alice);
  assert.equal(own.userId, UUID.alice);
  assert.equal(own.visibility, "only_me");

  // Connected contact (Bob) and stranger are both denied with uniform 404 (no presence oracle)
  await assert.rejects(
    () => h.moodsController.getMood(PRINCIPALS.bob, UUID.alice),
    (err) => err instanceof NotFoundException && err.message === "Mood not available."
  );
  await assert.rejects(
    () => h.moodsController.getMood(PRINCIPALS.stranger, UUID.alice),
    (err) => err instanceof NotFoundException && err.message === "Mood not available."
  );

  // Contracts reject non-empty allowedRecipientIds when visibility is only_me
  assert.throws(
    () =>
      parseEncryptedMoodUpdateDTO(
        makeMoodDto({ visibility: "only_me", allowedRecipientIds: [UUID.bob] })
      ),
    SchemaValidationError
  );
});

test("expiry > 8h is rejected and expired mood is denied and purged on read", async () => {
  const h = createHarness();

  // Contract rejects > 8h expiry and past expiry
  assert.throws(
    () =>
      parseEncryptedMoodUpdateDTO(
        makeMoodDto({ expiresAt: futureIso(MAX_MOOD_EXPIRY_MS + 60_000) })
      ),
    SchemaValidationError
  );
  assert.throws(
    () => parseEncryptedMoodUpdateDTO(makeMoodDto({ expiresAt: futureIso(-60_000) })),
    SchemaValidationError
  );

  // Controller also rejects > 8h expiry even if called directly
  await assert.rejects(
    () =>
      h.moodsController.updateMood(
        PRINCIPALS.alice,
        makeMoodDto({ expiresAt: futureIso(MAX_MOOD_EXPIRY_MS + 60_000) })
      ),
    BadRequestException
  );

  // Seed an already-expired mood envelope
  h.moods.push({
    id: "mood-expired",
    userId: UUID.alice,
    visibility: "accepted_contacts",
    visibilityKeyId: "vis-expired",
    allowedRecipientIds: [],
    ciphertextB64: "Y3Q=",
    nonceB64: "bm9uY2U=",
    expiresAt: new Date(Date.now() - 10_000),
    updatedAt: new Date(Date.now() - 20_000),
  });

  // Reading expired mood denies access with uniform 404 and purges row
  await assert.rejects(
    () => h.moodsController.getMood(PRINCIPALS.bob, UUID.alice),
    (err) => err instanceof NotFoundException && err.message === "Mood not available."
  );
  assert.equal(h.moods.length, 0);
});

test("removed recipient from selected_contacts cannot access future mood and atomic replace keeps only one row", async () => {
  const h = createHarness();

  // First share with Bob and Carol
  await h.moodsController.updateMood(
    PRINCIPALS.alice,
    makeMoodDto({
      visibility: "selected_contacts",
      visibilityKeyId: "vis-1",
      allowedRecipientIds: [UUID.bob, UUID.carol],
    })
  );
  assert.equal(h.moods.length, 1);
  assert.equal((await h.moodsController.getMood(PRINCIPALS.bob, UUID.alice)).visibilityKeyId, "vis-1");
  assert.equal((await h.moodsController.getMood(PRINCIPALS.carol, UUID.alice)).visibilityKeyId, "vis-1");
  await assert.rejects(
    () => h.moodsController.getMood(PRINCIPALS.stranger, UUID.alice),
    (err) => err instanceof NotFoundException && err.message === "Mood not available."
  );

  // Update removing Carol — only Bob remains, and previous row is replaced atomically
  await h.moodsController.updateMood(
    PRINCIPALS.alice,
    makeMoodDto({
      visibility: "selected_contacts",
      visibilityKeyId: "vis-2",
      allowedRecipientIds: [UUID.bob],
    })
  );
  assert.equal(h.moods.length, 1);
  assert.equal((await h.moodsController.getMood(PRINCIPALS.bob, UUID.alice)).visibilityKeyId, "vis-2");
  await assert.rejects(
    () => h.moodsController.getMood(PRINCIPALS.carol, UUID.alice),
    (err) => err instanceof NotFoundException && err.message === "Mood not available."
  );
});

test("accepted_contacts allows shared conversation peer only and blocks deny mood access both ways", async () => {
  const h = createHarness();

  await h.moodsController.updateMood(
    PRINCIPALS.alice,
    makeMoodDto({ visibility: "accepted_contacts", visibilityKeyId: "vis-shared" })
  );

  // Bob shares a conversation with Alice; stranger does not
  assert.equal((await h.moodsController.getMood(PRINCIPALS.bob, UUID.alice)).visibilityKeyId, "vis-shared");
  await assert.rejects(
    () => h.moodsController.getMood(PRINCIPALS.stranger, UUID.alice),
    (err) => err instanceof NotFoundException && err.message === "Mood not available."
  );

  // Once Alice blocks Bob, Bob is denied mood access
  await h.privacyController.blockUser(PRINCIPALS.alice, UUID.bob);
  await assert.rejects(
    () => h.moodsController.getMood(PRINCIPALS.bob, UUID.alice),
    (err) => err instanceof NotFoundException && err.message === "Mood not available."
  );
  assert.deepEqual(h.events, [["evict", UUID.alice, UUID.bob]]);

  // Reverse direction: Bob shares mood, Alice (who blocked Bob) is also denied
  await h.moodsController.updateMood(
    PRINCIPALS.bob,
    makeMoodDto({ visibility: "accepted_contacts", visibilityKeyId: "vis-bob" })
  );
  await assert.rejects(
    () => h.moodsController.getMood(PRINCIPALS.alice, UUID.bob),
    (err) => err instanceof NotFoundException && err.message === "Mood not available."
  );
});

test("ReportService rejects self-report, missing user, and false/mismatched franking proof; labels valid excerpt unverified_user_report", async () => {
  const h = createHarness();

  // Self-report rejected (400)
  await assert.rejects(
    () =>
      h.privacyController.reportAbuse(PRINCIPALS.alice, {
        reportedUserId: UUID.alice,
        reason: "spam",
      }),
    BadRequestException
  );

  // Non-existent reported user rejected (404)
  await assert.rejects(
    () =>
      h.privacyController.reportAbuse(PRINCIPALS.alice, {
        reportedUserId: UUID.missingUser,
        reason: "harassment",
      }),
    NotFoundException
  );

  // Non-existent messageId rejected (400)
  await assert.rejects(
    () =>
      h.privacyController.reportAbuse(PRINCIPALS.alice, {
        reportedUserId: UUID.bob,
        reason: "harassment",
        messageFrankingProof: {
          messageId: UUID.missingMsg,
          senderSignatureB64: "c2lnMQ==",
          userApprovedExcerpt: "excerpt",
          timestamp: new Date().toISOString(),
        },
      }),
    BadRequestException
  );

  // Wrong sender (Alice tries to blame Bob for Alice's own message) rejected (403)
  await assert.rejects(
    () =>
      h.privacyController.reportAbuse(PRINCIPALS.alice, {
        reportedUserId: UUID.bob,
        reason: "coercion",
        messageFrankingProof: {
          messageId: UUID.msgFromAliceInAliceBob,
          senderSignatureB64: "c2lnMQ==",
          userApprovedExcerpt: "excerpt",
          timestamp: new Date().toISOString(),
        },
      }),
    ForbiddenException
  );

  // Reporter not a member of referenced conversation rejected (403)
  await assert.rejects(
    () =>
      h.privacyController.reportAbuse(PRINCIPALS.alice, {
        reportedUserId: UUID.carol,
        reason: "harassment",
        messageFrankingProof: {
          messageId: UUID.msgFromCarolInBobCarol,
          senderSignatureB64: "c2lnMQ==",
          userApprovedExcerpt: "excerpt",
          timestamp: new Date().toISOString(),
        },
      }),
    ForbiddenException
  );

  assert.equal(h.reports.length, 0);

  // Valid report with excerpt is explicitly labeled unverified_user_report
  const res = await h.privacyController.reportAbuse(PRINCIPALS.alice, {
    reportedUserId: UUID.bob,
    reason: "harassment",
    messageFrankingProof: {
      messageId: UUID.msgFromBobInAliceBob,
      senderSignatureB64: "c2lnMQ==",
      userApprovedExcerpt: "user-approved excerpt",
      timestamp: new Date().toISOString(),
    },
  });
  assert.equal(res.status, "received");
  assert.equal(res.verificationStatus, UNVERIFIED_USER_REPORT);
  assert.equal(h.reports.length, 1);
  assert.equal(h.reports[0].conversationId, UUID.convAliceBob);
  assert.equal(h.reports[0].verificationStatus, "unverified_user_report");
});

test("GET /v1/moods/:ownerUserId enforces moods.read rate limit policy", async () => {
  assert.ok(DEFAULT_RATE_LIMIT_POLICIES["moods.read"]);

  const store = new InMemoryRateLimitStore();
  const calls = [];
  const trackingStore = {
    increment: async (key, windowMs) => {
      calls.push(key);
      return store.increment(key, windowMs);
    },
  };
  const h = createHarness();
  const rateLimit = new RateLimitService(trackingStore);
  const moodsController = new MoodsController(
    h.prisma,
    new DeviceService(h.prisma),
    rateLimit
  );

  await assert.rejects(
    () => moodsController.getMood(PRINCIPALS.stranger, UUID.alice),
    (err) => err instanceof NotFoundException && err.message === "Mood not available."
  );
  assert.ok(calls.some((k) => k.startsWith("aura:rl:moods.read:")));
});

test("zero raw biometric or plaintext fields accepted on mood endpoint", async () => {
  for (const extraField of [
    { text: "feeling sad" },
    { mood: "anxious" },
    { label: "stressed" },
    { heartRate: 92 },
    { biometric: "raw" },
    { landmarks: [1, 2, 3] },
    { rawFrame: "AAAA" },
  ]) {
    assert.throws(
      () => parseEncryptedMoodUpdateDTO(makeMoodDto(extraField)),
      SchemaValidationError,
      `Expected mood DTO parser to reject ${Object.keys(extraField)[0]}`
    );
  }
});
