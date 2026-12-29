import assert from "node:assert/strict";
import { test } from "node:test";
import { MessageEventsService } from "../dist/messages/message-events.service.js";
import { MessagesService } from "../dist/messages/messages.service.js";
import { PrivacyController } from "../dist/privacy/privacy.controller.js";
import { ReportService } from "../dist/privacy/report.service.js";
import { AuthController } from "../dist/auth/auth.controller.js";
import { DeviceService } from "../dist/auth/device.service.js";
import { InMemoryRateLimitStore, RateLimitService } from "../dist/auth/rate-limit.service.js";

function createTestDeps(prisma) {
  const devices = new DeviceService(prisma);
  const rateLimit = new RateLimitService(new InMemoryRateLimitStore());
  const sessions = {
    revokeDeviceSessions: async () => {},
  };
  return { devices, rateLimit, sessions };
}

function createMockPrisma() {
  const members = [
    { conversationId: "conv-1", userId: "u-ananya" },
    { conversationId: "conv-1", userId: "u-hemasai" },
  ];
  const blocks = [];
  const envelopes = [];
  const messageEvents = [];
  const outboxEvents = [];
  let nextSeq = 1;
  let nextEventSeq = 1;

  const prisma = {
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
      upsert: async ({ create }) => {
        const existing = blocks.find(
          (b) => b.blockerId === create.blockerId && b.blockedId === create.blockedId
        );
        if (!existing) blocks.push(create);
        return create;
      },
    },
    messageEnvelope: {
      findUnique: async ({ where }) => {
        if (where.id) return envelopes.find((e) => e.id === where.id) ?? null;
        if (where.conversationId_clientMsgId) {
          const { conversationId, clientMsgId } = where.conversationId_clientMsgId;
          return (
            envelopes.find((e) => e.conversationId === conversationId && e.clientMsgId === clientMsgId) ??
            null
          );
        }
        return null;
      },
      findMany: async ({ where }) =>
        envelopes
          .filter((e) => e.conversationId === where.conversationId && e.serverSeq > where.serverSeq.gt)
          .sort((a, b) => a.serverSeq - b.serverSeq),
      update: async ({ where, data }) => {
        const row = envelopes.find((e) => e.id === where.id);
        Object.assign(row, data);
        return row;
      },
    },
    messageEvent: {
      findFirst: async ({ where }) =>
        messageEvents.find(
          (e) =>
            (!where.messageId || e.messageId === where.messageId) &&
            (!where.eventType || e.eventType === where.eventType)
        ) ?? null,
    },
    device: {
      updateMany: async () => ({ count: 1 }),
    },
    $transaction: async (fn) => {
      const tx = {
        conversation: {
          update: async ({ data }) => {
            if (data.nextSeq?.increment) nextSeq += data.nextSeq.increment;
            if (data.nextEventSeq?.increment) nextEventSeq += data.nextEventSeq.increment;
            return { nextSeq, nextEventSeq };
          },
        },
        messageEnvelope: {
          findUnique: async ({ where }) => {
            if (where.id) return envelopes.find((e) => e.id === where.id) ?? null;
            if (where.conversationId_clientMsgId) {
              const { conversationId, clientMsgId } = where.conversationId_clientMsgId;
              return (
                envelopes.find((e) => e.conversationId === conversationId && e.clientMsgId === clientMsgId) ??
                null
              );
            }
            return null;
          },
          create: async ({ data }) => {
            const row = {
              id: `msg-${envelopes.length + 1}`,
              ...data,
              createdAt: new Date(),
            };
            envelopes.push(row);
            return row;
          },
          update: async ({ where, data }) => {
            const row = envelopes.find((e) => e.id === where.id);
            Object.assign(row, data);
            return row;
          },
          updateMany: async ({ where, data }) => {
            let count = 0;
            for (const row of envelopes) {
              const matchId = where.id === undefined || row.id === where.id;
              const matchDeletedAt =
                where.deletedAt === undefined ||
                (where.deletedAt === null ? (row.deletedAt ?? null) === null : row.deletedAt === where.deletedAt);
              const matchVersion =
                where.version === undefined || (row.version ?? 1) === where.version;
              if (matchId && matchDeletedAt && matchVersion) {
                Object.assign(row, data);
                count += 1;
              }
            }
            return { count };
          },
        },
        messageEvent: {
          findFirst: async ({ where }) =>
            messageEvents.find(
              (e) =>
                (!where.messageId || e.messageId === where.messageId) &&
                (!where.eventType || e.eventType === where.eventType)
            ) ?? null,
          create: async ({ data }) => {
            const row = { id: `evt-${messageEvents.length + 1}`, ...data };
            messageEvents.push(row);
            return row;
          },
        },
        outboxEvent: {
          create: async ({ data }) => {
            const row = { id: `out-${outboxEvents.length + 1}`, ...data };
            outboxEvents.push(row);
            return row;
          },
        },
      };
      return fn(tx);
    },
  };

  return { prisma, blocks, envelopes };
}

test("MessagesService enforces zero-plaintext, membership, idempotency, and monotonic serverSeq", async () => {
  const { prisma } = createMockPrisma();
  const { devices } = createTestDeps(prisma);
  const service = new MessagesService(prisma, devices, new MessageEventsService(prisma));

  const baseEnvelope = {
    conversationId: "conv-1",
    clientMsgId: "uuid-1",
    senderDeviceId: "dev-1",
    cipherVersion: "alpha-envelope-v1",
    ciphertextB64: "ct1",
    nonceB64: "n1",
    authTagB64: "t1",
    keyId: "alpha1:k1",
    createdAtClient: new Date().toISOString(),
  };

  // Reject plaintext leak
  await assert.rejects(() =>
    service.storeEncryptedEnvelope("u-ananya", { ...baseEnvelope, text: "oops" })
  );

  // Reject non-member
  await assert.rejects(() => service.storeEncryptedEnvelope("u-intruder", baseEnvelope));

  // Store & idempotent retry
  const first = await service.storeEncryptedEnvelope("u-ananya", baseEnvelope);
  const retry = await service.storeEncryptedEnvelope("u-ananya", baseEnvelope);
  assert.equal(first.serverSeq, 1);
  assert.equal(retry.id, first.id);
  assert.equal(retry.serverSeq, 1);

  // Next message gets seq 2
  const second = await service.storeEncryptedEnvelope("u-hemasai", {
    ...baseEnvelope,
    clientMsgId: "uuid-2",
    ciphertextB64: "ct2",
  });
  assert.equal(second.serverSeq, 2);

  // Sync requires membership
  await assert.rejects(() => service.syncSince("u-intruder", "conv-1", 0));
  const synced = await service.syncSince("u-hemasai", "conv-1", 1);
  assert.equal(synced.length, 1);
  assert.equal(synced[0].serverSeq, 2);

  // Edit & tombstone enforce sender ownership
  await assert.rejects(() =>
    service.editEncryptedEnvelope("u-hemasai", first.id, {
      ciphertextB64: "evil",
      nonceB64: "n2",
      authTagB64: "t2",
      keyId: "alpha1:k2",
    })
  );
  const edited = await service.editEncryptedEnvelope("u-ananya", first.id, {
    ciphertextB64: "ct1-edited",
    nonceB64: "n2",
    authTagB64: "t2",
    keyId: "alpha1:k2",
  });
  assert.equal(edited.ciphertextB64, "ct1-edited");
});

test("PrivacyController evicts blocked pair sockets and broadcasts device.revoked", async () => {
  const { prisma } = createMockPrisma();
  const { devices, rateLimit, sessions } = createTestDeps(prisma);
  const events = [];
  const mockGateway = {
    evictBlockedPair: async (a, b) => events.push(["evict", a, b]),
    broadcastDeviceRevoked: (u, d) => events.push(["revoked", u, d]),
    disconnectDeviceSockets: (u, d) => events.push(["disconnect-device", u, d]),
    disconnectUserSockets: (u) => events.push(["disconnect-user", u]),
  };
  prisma.device.findUnique = async ({ where }) => ({
    id: where.id,
    userId: "u-ananya",
    revokedAt: null,
  });

  const controller = new PrivacyController(
    prisma,
    mockGateway,
    sessions,
    devices,
    rateLimit,
    new ReportService(prisma),
    {
      deleteAccount: async (p) => {
        mockGateway.disconnectUserSockets(p.userId);
        return { status: "deleted", deletedAt: new Date().toISOString(), retainedExceptions: [] };
      },
      createExternalDeletionRequest: async () => ({}),
    }
  );
  const ananyaPrincipal = { userId: "u-ananya", deviceId: "dev-ananya", sessionId: "sess-ananya" };
  await controller.blockUser(ananyaPrincipal, "u-hemasai");
  await controller.revokeDevice(ananyaPrincipal, "dev-old");

  assert.deepEqual(events, [
    ["evict", "u-ananya", "u-hemasai"],
    ["revoked", "u-ananya", "dev-old"],
    ["disconnect-device", "u-ananya", "dev-old"],
  ]);

  // Blocked user cannot send
  const service = new MessagesService(prisma, devices, new MessageEventsService(prisma));
  await assert.rejects(() =>
    service.storeEncryptedEnvelope("u-hemasai", {
      conversationId: "conv-1",
      clientMsgId: "uuid-blocked",
      senderDeviceId: "dev-2",
      cipherVersion: "alpha-envelope-v1",
      ciphertextB64: "ct",
      nonceB64: "n",
      authTagB64: "t",
      keyId: "alpha1:k",
      createdAtClient: new Date().toISOString(),
    })
  );
});

test("AuthController enforces verified Principal on device lookup", async () => {
  const { prisma } = createMockPrisma();
  const { devices, rateLimit } = createTestDeps(prisma);
  prisma.device.findUnique = async ({ where }) => ({
    id: where.id,
    userId: "u-alice",
    revokedAt: null,
  });
  const auth = new AuthController(prisma, {}, devices, rateLimit);
  await assert.rejects(() =>
    auth.getActiveDevices(
      { userId: "u-alice", deviceId: "dev-a", sessionId: "sess-a" },
      "u-bob"
    )
  );
});
