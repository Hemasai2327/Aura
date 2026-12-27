import assert from "node:assert/strict";
import { test } from "node:test";
import { DeviceService } from "../dist/auth/device.service.js";
import {
  InMemoryRateLimitStore,
  RateLimitExceededException,
  RateLimitService,
} from "../dist/auth/rate-limit.service.js";
import { MessageEventsService } from "../dist/messages/message-events.service.js";
import { MessagesController } from "../dist/messages/messages.controller.js";
import { MessagesService } from "../dist/messages/messages.service.js";

function createReceiptMockPrisma() {
  const devices = new Map([
    ["dev-a", { id: "dev-a", userId: "u-alice", revokedAt: null }],
    ["dev-b", { id: "dev-b", userId: "u-bob", revokedAt: null }],
    ["dev-b-revoked", { id: "dev-b-revoked", userId: "u-bob", revokedAt: new Date("2026-01-01T00:00:00.000Z") }],
    ["dev-c", { id: "dev-c", userId: "u-charlie", revokedAt: null }],
  ]);
  const members = [
    { conversationId: "conv-1", userId: "u-alice" },
    { conversationId: "conv-1", userId: "u-bob" },
  ];
  const blocks = [];
  const envelopes = [
    {
      id: "11111111-1111-4111-8111-111111111111",
      conversationId: "conv-1",
      clientMsgId: "22222222-2222-4222-8222-222222222222",
      serverSeq: 1,
      senderUserId: "u-alice",
      senderDeviceId: "dev-a",
      cipherVersion: "alpha-envelope-v1",
      ciphertextB64: "AQIDBA==",
      nonceB64: "BQYHCA==",
      authTagB64: "CQoaDA==",
      keyId: "k1",
      version: 1,
      deletedAt: null,
      createdAt: new Date("2026-01-01T10:00:00.000Z"),
    },
  ];
  const receipts = new Map();

  const prisma = {
    $transaction: async (fn) => fn(prisma),
    device: {
      findUnique: async ({ where }) => devices.get(where.id) ?? null,
    },
    conversationMember: {
      findMany: async ({ where }) => members.filter((m) => m.conversationId === where.conversationId),
      findUnique: async ({ where }) =>
        members.find(
          (m) =>
            m.conversationId === where.conversationId_userId.conversationId &&
            m.userId === where.conversationId_userId.userId
        ) ?? null,
    },
    blockedUser: {
      findFirst: async ({ where }) => {
        const orList = where.OR ?? [];
        const matchField = (val, cond) =>
          Array.isArray(cond?.in) ? cond.in.includes(val) : val === cond;
        return (
          blocks.find((b) =>
            orList.some(
              (cond) =>
                matchField(b.blockerId, cond.blockerId) &&
                matchField(b.blockedId, cond.blockedId)
            )
          ) ?? null
        );
      },
    },
    messageEnvelope: {
      findUnique: async ({ where }) => envelopes.find((e) => e.id === where.id) ?? null,
    },
    messageReceipt: {
      findUnique: async ({ where }) => {
        const key = `${where.messageId_userId.messageId}::${where.messageId_userId.userId}`;
        return receipts.get(key) ?? null;
      },
      upsert: async ({ where, create, update }) => {
        const key = `${where.messageId_userId.messageId}::${where.messageId_userId.userId}`;
        const existing = receipts.get(key);
        const now = update.updatedAt ?? new Date();
        if (existing) {
          const next = { ...existing, ...update, updatedAt: now };
          receipts.set(key, next);
          return next;
        }
        const created = { id: `rcpt-${receipts.size + 1}`, ...create, updatedAt: now };
        receipts.set(key, created);
        return created;
      },
      create: async ({ data }) => {
        const key = `${data.messageId}::${data.userId}`;
        if (receipts.has(key)) {
          const err = new Error("Unique constraint failed");
          err.code = "P2002";
          throw err;
        }
        const created = {
          id: `rcpt-${receipts.size + 1}`,
          ...data,
          updatedAt: data.updatedAt ?? new Date(),
        };
        receipts.set(key, created);
        return created;
      },
      updateMany: async ({ where, data }) => {
        const key = `${where.messageId}::${where.userId}`;
        const existing = receipts.get(key);
        if (!existing) return { count: 0 };
        if (where.status?.not !== undefined && existing.status === where.status.not) {
          return { count: 0 };
        }
        const next = { ...existing, ...data, updatedAt: data.updatedAt ?? new Date() };
        receipts.set(key, next);
        return { count: 1 };
      },
    },
  };

  return { prisma, blocks, receipts, envelopes };
}

function makeController(prisma, rateLimit) {
  const devices = new DeviceService(prisma);
  const messageEvents = new MessageEventsService(prisma);
  const service = new MessagesService(prisma, devices, messageEvents);
  const controller = new MessagesController(service, rateLimit);
  return { service, controller };
}

test("recordReceipt enforces monotonic delivered -> read transition and never downgrades", async () => {
  const { prisma, receipts, envelopes } = createReceiptMockPrisma();
  const rateLimit = new RateLimitService(new InMemoryRateLimitStore());
  const { controller } = makeController(prisma, rateLimit);
  const bob = { userId: "u-bob", deviceId: "dev-b", sessionId: "sess-b" };
  const messageId = envelopes[0].id;

  const delivered = await controller.receipt(bob, messageId, { status: "delivered" });
  assert.equal(delivered.messageId, messageId);
  assert.equal(delivered.status, "delivered");
  assert.equal(delivered.shared, true);
  assert.equal(receipts.get(`${messageId}::u-bob`).status, "delivered");

  const read = await controller.receipt(bob, messageId, { status: "read", shareReadReceipts: true });
  assert.equal(read.messageId, messageId);
  assert.equal(read.status, "read");
  assert.equal(read.shared, true);
  assert.equal(receipts.get(`${messageId}::u-bob`).status, "read");

  // Attempt to downgrade read -> delivered must remain read
  const attemptedDowngrade = await controller.receipt(bob, messageId, { status: "delivered" });
  assert.equal(attemptedDowngrade.messageId, messageId);
  assert.equal(attemptedDowngrade.status, "read");
  assert.equal(attemptedDowngrade.shared, true);
  assert.equal(receipts.get(`${messageId}::u-bob`).status, "read");
});

test("recordReceipt suppresses sharing when shareReadReceipts is false", async () => {
  const { prisma, receipts, envelopes } = createReceiptMockPrisma();
  const rateLimit = new RateLimitService(new InMemoryRateLimitStore());
  const { service } = makeController(prisma, rateLimit);
  const bob = { userId: "u-bob", deviceId: "dev-b", sessionId: "sess-b" };
  const messageId = envelopes[0].id;

  const res = await service.recordReceipt(bob, messageId, "read", false);
  assert.deepEqual(res, { messageId, status: "suppressed", shared: false });
  assert.equal(receipts.has(`${messageId}::u-bob`), false);
});

test("recordReceipt denies self-receipt", async () => {
  const { prisma, envelopes } = createReceiptMockPrisma();
  const rateLimit = new RateLimitService(new InMemoryRateLimitStore());
  const { service } = makeController(prisma, rateLimit);
  const alice = { userId: "u-alice", deviceId: "dev-a", sessionId: "sess-a" };

  await assert.rejects(
    () => service.recordReceipt(alice, envelopes[0].id, "delivered", true),
    (err) => err?.status === 403 || err?.status === 400
  );
});

test("recordReceipt denies non-member, blocked peer, and revoked device", async () => {
  const { prisma, blocks, envelopes } = createReceiptMockPrisma();
  const rateLimit = new RateLimitService(new InMemoryRateLimitStore());
  const { service } = makeController(prisma, rateLimit);
  const messageId = envelopes[0].id;

  // Non-member
  await assert.rejects(
    () =>
      service.recordReceipt(
        { userId: "u-charlie", deviceId: "dev-c", sessionId: "sess-c" },
        messageId,
        "delivered",
        true
      ),
    (err) => err?.status === 403
  );

  // Revoked device
  await assert.rejects(
    () =>
      service.recordReceipt(
        { userId: "u-bob", deviceId: "dev-b-revoked", sessionId: "sess-b2" },
        messageId,
        "delivered",
        true
      ),
    (err) => err?.status === 403
  );

  // Blocked peer
  blocks.push({ blockerId: "u-alice", blockedId: "u-bob" });
  await assert.rejects(
    () =>
      service.recordReceipt(
        { userId: "u-bob", deviceId: "dev-b", sessionId: "sess-b" },
        messageId,
        "delivered",
        true
      ),
    (err) => err?.status === 403
  );
});

test("recordReceipt concurrent delivered vs read race never downgrades read to delivered", async () => {
  const { prisma, receipts, envelopes } = createReceiptMockPrisma();
  const rateLimit = new RateLimitService(new InMemoryRateLimitStore());
  const { service } = makeController(prisma, rateLimit);
  const bob = { userId: "u-bob", deviceId: "dev-b", sessionId: "sess-b" };
  const messageId = envelopes[0].id;
  const key = `${messageId}::u-bob`;

  // Seed an initial delivered receipt
  await service.recordReceipt(bob, messageId, "delivered", true);

  // Intercept the first findUnique (from the concurrent delivered call) so it
  // observes status === "delivered" and pauses until the read call completes.
  const originalFindUnique = prisma.messageReceipt.findUnique;
  let releaseDelivered;
  const deliveredWait = new Promise((resolve) => {
    releaseDelivered = resolve;
  });
  let findCount = 0;
  let firstReadDone;
  const firstReadPromise = new Promise((resolve) => {
    firstReadDone = resolve;
  });

  prisma.messageReceipt.findUnique = async (args) => {
    const result = await originalFindUnique(args);
    findCount += 1;
    if (findCount === 1) {
      firstReadDone();
      await deliveredWait;
    }
    return result;
  };

  const deliveredPromise = service.recordReceipt(bob, messageId, "delivered", true);
  await firstReadPromise;

  // Read arrives and commits while delivered is paused after reading "delivered"
  const readResult = await service.recordReceipt(bob, messageId, "read", true);
  assert.equal(readResult.status, "read");
  assert.equal(receipts.get(key).status, "read");

  releaseDelivered();
  const deliveredResult = await deliveredPromise;

  assert.equal(deliveredResult.status, "read");
  assert.equal(receipts.get(key).status, "read");
});

test("RateLimitService enforces generic 30s messages.clarify cooldown without leaking text", async () => {
  const rateLimit = new RateLimitService(new InMemoryRateLimitStore());
  const subject = { userId: "u-bob", deviceId: "dev-b" };

  const first = await rateLimit.consume("messages.clarify", subject);
  assert.equal(first.remaining, 0);

  await assert.rejects(
    () => rateLimit.consume("messages.clarify", subject),
    (err) => {
      assert.ok(err instanceof RateLimitExceededException);
      assert.equal(err.getStatus(), 429);
      assert.ok(err.retryAfterSeconds > 0 && err.retryAfterSeconds <= 30);
      return true;
    }
  );
});
