import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSyncQuery, SchemaValidationError } from "@aura/contracts";
import { DeviceService } from "../dist/auth/device.service.js";
import { InMemoryRateLimitStore, RateLimitService } from "../dist/auth/rate-limit.service.js";
import { MessageEventsService } from "../dist/messages/message-events.service.js";
import { MessagesController } from "../dist/messages/messages.controller.js";
import { MessagesService } from "../dist/messages/messages.service.js";
import { ChatGateway } from "../dist/realtime/chat.gateway.js";
import { OutboxWorker } from "../dist/realtime/outbox-worker.js";

const UUID = {
  alice: "11111111-1111-4111-8111-111111111111",
  bob: "22222222-2222-4222-8222-222222222222",
  devAlice1: "aaaa1111-1111-4111-8111-111111111111",
  devBob1: "bbbb1111-1111-4111-8111-111111111111",
  conv1: "cccc1111-1111-4111-8111-111111111111",
};

const alicePrincipal = { userId: UUID.alice, deviceId: UUID.devAlice1, sessionId: "sess-a" };
const bobPrincipal = { userId: UUID.bob, deviceId: UUID.devBob1, sessionId: "sess-b" };

function makeEnvelope(overrides = {}) {
  return {
    conversationId: UUID.conv1,
    clientMsgId: overrides.clientMsgId ?? "dddd1111-1111-4111-8111-111111111111",
    senderDeviceId: UUID.devAlice1,
    cipherVersion: "alpha-envelope-v1",
    ciphertextB64: "Y3Qx",
    nonceB64: "bm9uY2Ux",
    authTagB64: "dGFnMQ==",
    keyId: "alpha1:k1",
    createdAtClient: new Date().toISOString(),
    ...overrides,
  };
}

function createHarness({ publisher, now = () => new Date(), maxAttempts = 3, baseBackoffMs = 1000 } = {}) {
  const devices = [
    { id: UUID.devAlice1, userId: UUID.alice, revokedAt: null },
    { id: UUID.devBob1, userId: UUID.bob, revokedAt: null },
  ];
  const members = [
    { conversationId: UUID.conv1, userId: UUID.alice },
    { conversationId: UUID.conv1, userId: UUID.bob },
  ];
  const conversationState = {
    id: UUID.conv1,
    nextSeq: 1,
    nextEventSeq: 1,
    minRetainedEventSeq: 1,
  };
  const blocks = [];
  const envelopes = [];
  const messageEvents = [];
  const outboxEvents = [];
  const emitted = [];

  let seqIdCounter = 0;

  const prisma = {
    device: {
      findUnique: async ({ where }) => devices.find((d) => d.id === where.id) ?? null,
    },
    conversation: {
      findUnique: async ({ where }) =>
        where.id === conversationState.id ? { ...conversationState } : null,
      findMany: async () => [{ id: UUID.conv1 }],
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
        const orList = where?.OR ?? [];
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
      findUnique: async ({ where }) => {
        if (where.id) return envelopes.find((e) => e.id === where.id) ?? null;
        if (where.conversationId_clientMsgId) {
          const { conversationId, clientMsgId } = where.conversationId_clientMsgId;
          return (
            envelopes.find(
              (e) => e.conversationId === conversationId && e.clientMsgId === clientMsgId
            ) ?? null
          );
        }
        return null;
      },
      findMany: async ({ where, take }) =>
        envelopes
          .filter((e) => e.conversationId === where.conversationId && e.serverSeq > where.serverSeq.gt)
          .sort((a, b) => a.serverSeq - b.serverSeq)
          .slice(0, take),
    },
    messageEvent: {
      findFirst: async ({ where }) =>
        messageEvents.find(
          (e) =>
            (!where.messageId || e.messageId === where.messageId) &&
            (!where.eventType || e.eventType === where.eventType)
        ) ?? null,
      findMany: async ({ where, take }) => {
        const rows = messageEvents
          .filter(
            (e) =>
              e.conversationId === where.conversationId &&
              e.eventSeq > (where.eventSeq?.gt ?? 0)
          )
          .sort((a, b) => a.eventSeq - b.eventSeq);
        return typeof take === "number" ? rows.slice(0, take) : rows;
      },
    },
    outboxEvent: {
      findMany: async ({ where, take }) => {
        const rows = outboxEvents
          .filter((row) => {
            if (where.status && row.status !== where.status) return false;
            if (where.nextAttemptAt?.lte && row.nextAttemptAt > where.nextAttemptAt.lte) {
              return false;
            }
            return true;
          })
          .sort((a, b) => a.eventSeq - b.eventSeq);
        return typeof take === "number" ? rows.slice(0, take) : rows;
      },
      update: async ({ where, data }) => {
        const row = outboxEvents.find((o) => o.id === where.id);
        if (!row) throw new Error(`Outbox row not found: ${where.id}`);
        Object.assign(row, data);
        return row;
      },
    },
    $transaction: async (fn) => {
      const tx = {
        conversation: {
          update: async ({ data }) => {
            if (data.nextSeq?.increment) conversationState.nextSeq += data.nextSeq.increment;
            if (data.nextEventSeq?.increment) {
              conversationState.nextEventSeq += data.nextEventSeq.increment;
            }
            return {
              nextSeq: conversationState.nextSeq,
              nextEventSeq: conversationState.nextEventSeq,
            };
          },
        },
        messageEnvelope: {
          findUnique: async ({ where }) => {
            if (where.conversationId_clientMsgId) {
              const { conversationId, clientMsgId } = where.conversationId_clientMsgId;
              return (
                envelopes.find(
                  (e) => e.conversationId === conversationId && e.clientMsgId === clientMsgId
                ) ?? null
              );
            }
            return envelopes.find((e) => e.id === where.id) ?? null;
          },
          create: async ({ data }) => {
            const row = { id: `msg-${++seqIdCounter}`, ...data, createdAt: now() };
            envelopes.push(row);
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
          create: async ({ data }) => {
            const row = { id: `evt-${++seqIdCounter}`, ...data };
            messageEvents.push(row);
            return row;
          },
        },
        outboxEvent: {
          create: async ({ data }) => {
            const row = { id: `out-${++seqIdCounter}`, ...data, createdAt: now() };
            outboxEvents.push(row);
            return row;
          },
        },
      };
      return fn(tx);
    },
  };

  const deviceService = new DeviceService(prisma);
  const rateLimitService = new RateLimitService(new InMemoryRateLimitStore());
  const sessionService = {
    assertSessionActive: async () => true,
    registerRevocationListener: () => {},
  };
  const messageEventsService = new MessageEventsService(prisma);
  const messagesService = new MessagesService(prisma, deviceService, messageEventsService);
  const messagesController = new MessagesController(messagesService, rateLimitService);
  const outboxWorker = new OutboxWorker(prisma, publisher, {
    maxAttempts,
    baseBackoffMs,
    now,
  });

  const mockServer = {
    to: (room) => ({
      emit: (eventName, payload) => emitted.push({ room, eventName, payload }),
    }),
  };

  const gateway = new ChatGateway(
    messagesService,
    prisma,
    sessionService,
    deviceService,
    rateLimitService,
    outboxWorker
  );
  gateway.server = mockServer;

  return {
    state: { conversationState, blocks, envelopes, messageEvents, outboxEvents, emitted },
    prisma,
    messagesService,
    messagesController,
    outboxWorker,
    gateway,
  };
}

function createMockSocket(principal) {
  const clientEmits = [];
  return {
    data: { principal },
    emits: clientEmits,
    emit: (eventName, payload) => clientEmits.push({ eventName, payload }),
    disconnect: () => {},
  };
}

test("parseSyncQuery enforces strict digit-only afterSeq and optional limit capped at 100", () => {
  assert.deepEqual(parseSyncQuery({ conversationId: UUID.conv1 }), {
    conversationId: UUID.conv1,
    afterSeq: 0,
    limit: 50,
  });
  assert.deepEqual(parseSyncQuery({ conversationId: UUID.conv1, afterSeq: "12", limit: "25" }), {
    conversationId: UUID.conv1,
    afterSeq: 12,
    limit: 25,
  });

  for (const bad of ["", "  ", "0x10", "1e2", "-1", "1.5", "12abc"]) {
    assert.throws(
      () => parseSyncQuery({ conversationId: UUID.conv1, afterSeq: bad }),
      SchemaValidationError,
      `should reject afterSeq=${JSON.stringify(bad)}`
    );
  }
  for (const badLimit of ["0", "101", "-5", "abc", "1.5", ""]) {
    assert.throws(
      () => parseSyncQuery({ conversationId: UUID.conv1, afterSeq: "0", limit: badLimit }),
      SchemaValidationError,
      `should reject limit=${JSON.stringify(badLimit)}`
    );
  }
});

test("REST send is observed through recipient message.event via OutboxWorker.publishPendingEvents()", async () => {
  const h = createHarness();
  const sent = await h.messagesController.send(alicePrincipal, makeEnvelope());
  assert.equal(h.state.outboxEvents.length, 1);
  assert.equal(h.state.outboxEvents[0].status, "pending");

  const publishedCount = await h.outboxWorker.publishPendingEvents();
  assert.equal(publishedCount, 1);
  assert.equal(h.state.outboxEvents[0].status, "published");
  assert.ok(h.state.outboxEvents[0].publishedAt);

  const eventEmit = h.state.emitted.find((e) => e.eventName === "message.event");
  assert.ok(eventEmit, "expected message.event emission");
  assert.equal(eventEmit.room, `conv:${UUID.conv1}`);
  assert.equal(eventEmit.payload.messageId, sent.id);
  assert.equal(eventEmit.payload.eventType, "create");
  assert.equal(eventEmit.payload.eventSeq, 1);
  assert.ok(eventEmit.payload.eventId);
});

test("socket send emits message.accepted and is observed through REST GET /v1/messages/sync", async () => {
  const h = createHarness();
  const aliceSocket = createMockSocket(alicePrincipal);
  const res = await h.gateway.handleSend(aliceSocket, makeEnvelope());
  assert.equal(res.accepted, true);

  const accepted = aliceSocket.emits.find((e) => e.eventName === "message.accepted");
  assert.ok(accepted, "expected message.accepted emitted to sender socket");
  assert.equal(accepted.payload.clientMsgId, "dddd1111-1111-4111-8111-111111111111");
  assert.equal(accepted.payload.eventSeq, 1);
  assert.equal(accepted.payload.serverSeq, 1);
  assert.ok(accepted.payload.messageId);
  assert.ok(accepted.payload.acceptedAt);

  const syncRes = await h.messagesController.sync(bobPrincipal, {
    conversationId: UUID.conv1,
    afterSeq: 0,
    limit: 50,
  });
  assert.equal(syncRes.resyncRequired, false);
  assert.equal(syncRes.latestEventSeq, 1);
  assert.equal(syncRes.events.length, 1);
  assert.equal(syncRes.events[0].messageId, accepted.payload.messageId);
  assert.equal(syncRes.events[0].eventSeq, 1);
});

test("broker outage leaves event pending with exponential backoff and recovers on next publishPendingEvents()", async () => {
  let currentTime = new Date("2026-12-27T10:00:00.000Z");
  let failPublish = true;
  const delivered = [];
  const h = createHarness({
    now: () => currentTime,
    maxAttempts: 3,
    baseBackoffMs: 1000,
    publisher: {
      publish: async (conversationId, event) => {
        if (failPublish) throw new Error("broker unavailable");
        delivered.push({ conversationId, event });
      },
    },
  });

  await h.messagesController.send(alicePrincipal, makeEnvelope());

  // Attempt 1 fails -> pending with 1s backoff
  assert.equal(await h.outboxWorker.publishPendingEvents(), 0);
  const row = h.state.outboxEvents[0];
  assert.equal(row.status, "pending");
  assert.equal(row.attempts, 1);
  assert.equal(row.nextAttemptAt.getTime(), currentTime.getTime() + 1000);
  assert.match(row.lastError, /broker unavailable/);

  // Before backoff expires -> not retried
  currentTime = new Date(currentTime.getTime() + 500);
  assert.equal(await h.outboxWorker.publishPendingEvents(), 0);
  assert.equal(row.attempts, 1);

  // After backoff expires, broker recovers -> published
  currentTime = new Date(currentTime.getTime() + 600);
  failPublish = false;
  assert.equal(await h.outboxWorker.publishPendingEvents(), 1);
  assert.equal(row.status, "published");
  assert.equal(delivered.length, 1);

  // Exhausting maxAttempts transitions status to "failed"
  failPublish = true;
  await h.messagesController.send(
    alicePrincipal,
    makeEnvelope({ clientMsgId: "dddd2222-2222-4222-8222-222222222222" })
  );
  const failingRow = h.state.outboxEvents[1];
  assert.equal(await h.outboxWorker.publishPendingEvents(), 0); // attempt 1 (1s)
  currentTime = new Date(currentTime.getTime() + 1000);
  assert.equal(await h.outboxWorker.publishPendingEvents(), 0); // attempt 2 (2s)
  assert.equal(failingRow.status, "pending");
  assert.equal(failingRow.attempts, 2);
  currentTime = new Date(currentTime.getTime() + 2000);
  assert.equal(await h.outboxWorker.publishPendingEvents(), 0); // attempt 3 -> failed
  assert.equal(failingRow.status, "failed");
  assert.equal(failingRow.attempts, 3);
});

test("duplicate publish after crash carries same eventId and eventSeq for idempotent consumer dedup", async () => {
  const delivered = [];
  const h = createHarness({
    publisher: {
      publish: async (conversationId, event) => {
        delivered.push({ conversationId, event });
      },
    },
  });

  await h.messagesController.send(alicePrincipal, makeEnvelope());
  const originalUpdate = h.prisma.outboxEvent.update;

  // Simulate crash after broker publish succeeds but before DB marks row published
  h.prisma.outboxEvent.update = async () => {
    throw new Error("DB crash after publish");
  };
  await assert.rejects(() => h.outboxWorker.publishPendingEvents(), /DB crash after publish/);
  assert.equal(delivered.length, 1);
  assert.equal(h.state.outboxEvents[0].status, "pending");

  // Recovery run re-publishes same eventId/eventSeq
  h.prisma.outboxEvent.update = originalUpdate;
  assert.equal(await h.outboxWorker.publishPendingEvents(), 1);
  assert.equal(delivered.length, 2);
  assert.equal(delivered[0].event.eventId, delivered[1].event.eventId);
  assert.equal(delivered[0].event.eventSeq, delivered[1].event.eventSeq);

  // Consumer deduplication by eventId produces single event
  const seen = new Set();
  const deduped = delivered
    .map((d) => d.event)
    .filter((evt) => (seen.has(evt.eventId) ? false : (seen.add(evt.eventId), true)));
  assert.equal(deduped.length, 1);
});

test("disconnected recipient catches up via afterSeq cursor and limit is capped at 100", async () => {
  const h = createHarness();
  for (let i = 1; i <= 105; i += 1) {
    const suffix = String(i).padStart(12, "0");
    await h.messagesService.submitMessage(
      alicePrincipal,
      makeEnvelope({ clientMsgId: `dddd1111-1111-4111-8111-${suffix}` })
    );
  }

  const page1 = await h.messagesController.sync(bobPrincipal, {
    conversationId: UUID.conv1,
    afterSeq: 0,
    limit: 500, // even if caller bypasses controller pipe, service caps at 100
  });
  assert.equal(page1.resyncRequired, false);
  assert.equal(page1.latestEventSeq, 105);
  assert.equal(page1.events.length, 100);
  assert.equal(page1.events[0].eventSeq, 1);
  assert.equal(page1.events[99].eventSeq, 100);

  const page2 = await h.messagesController.sync(bobPrincipal, {
    conversationId: UUID.conv1,
    afterSeq: 100,
    limit: 50,
  });
  assert.equal(page2.resyncRequired, false);
  assert.equal(page2.events.length, 5);
  assert.equal(page2.events[0].eventSeq, 101);
  assert.equal(page2.events[4].eventSeq, 105);
});

test("expired cursor (afterSeq < minRetainedEventSeq - 1) signals resyncRequired: true", async () => {
  const h = createHarness();
  await h.messagesController.send(alicePrincipal, makeEnvelope());
  h.state.conversationState.minRetainedEventSeq = 50;

  const expired = await h.messagesController.sync(bobPrincipal, {
    conversationId: UUID.conv1,
    afterSeq: 48,
    limit: 50,
  });
  assert.equal(expired.resyncRequired, true);

  const boundary = await h.messagesController.sync(bobPrincipal, {
    conversationId: UUID.conv1,
    afterSeq: 49,
    limit: 50,
  });
  assert.equal(boundary.resyncRequired, false);
});

test("no post-block fan-out on pending outbox event", async () => {
  const delivered = [];
  const h = createHarness({
    publisher: {
      publish: async (conversationId, event) => {
        delivered.push({ conversationId, event });
      },
    },
  });

  await h.messagesController.send(alicePrincipal, makeEnvelope());
  // Block happens after commit, before outbox worker publishes
  h.state.blocks.push({ blockerId: UUID.bob, blockedId: UUID.alice });

  const publishedCount = await h.outboxWorker.publishPendingEvents();
  assert.equal(publishedCount, 0);
  assert.equal(delivered.length, 0);
  assert.equal(h.state.emitted.filter((e) => e.eventName === "message.event").length, 0);
  assert.equal(h.state.outboxEvents[0].status, "published");
  assert.match(h.state.outboxEvents[0].lastError ?? "", /blocked/);
});

test("ChatGateway.handleSend handles ConflictException cleanly with 409 response", async () => {
  const { ConflictException } = await import("@nestjs/common");
  const h = createHarness();
  const aliceSocket = createMockSocket(alicePrincipal);
  h.messagesService.submitMessage = async () => {
    throw new ConflictException("Duplicate clientMsgId with mismatched payload");
  };

  const res = await h.gateway.handleSend(aliceSocket, makeEnvelope());
  assert.deepEqual(res, {
    error: "conflict",
    statusCode: 409,
    message: "Duplicate clientMsgId with mismatched payload",
  });
});

test("OutboxWorker.publishPendingEvents marks malformed payloadJson as failed and continues batch", async () => {
  const h = createHarness();
  // Seed a malformed outbox row with lower eventSeq before a valid message
  h.state.outboxEvents.push({
    id: "out-bad",
    conversationId: UUID.conv1,
    eventId: "evt-bad",
    eventSeq: 0,
    payloadJson: "{not valid json",
    status: "pending",
    attempts: 0,
    nextAttemptAt: new Date(0),
    createdAt: new Date(),
  });
  await h.messagesController.send(alicePrincipal, makeEnvelope());

  const publishedCount = await h.outboxWorker.publishPendingEvents();
  assert.equal(publishedCount, 1);

  const badRow = h.state.outboxEvents.find((r) => r.id === "out-bad");
  assert.equal(badRow.status, "failed");
  assert.equal(badRow.lastError, "malformed_payload");

  const goodRow = h.state.outboxEvents.find((r) => r.id !== "out-bad");
  assert.equal(goodRow.status, "published");
});
