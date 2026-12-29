import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ConflictException,
  ForbiddenException,
} from "@nestjs/common";
import { DeviceService } from "../dist/auth/device.service.js";
import { MessageEventsService } from "../dist/messages/message-events.service.js";
import { MessagesService } from "../dist/messages/messages.service.js";

const UUID = {
  alice: "11111111-1111-4111-8111-111111111111",
  bob: "22222222-2222-4222-8222-222222222222",
  devAlice1: "aaaa1111-1111-4111-8111-111111111111",
  devBob1: "bbbb1111-1111-4111-8111-111111111111",
  devRevoked: "rrrr1111-1111-4111-8111-111111111111",
  conv1: "cccc1111-1111-4111-8111-111111111111",
  missingMsg: "99999999-9999-4999-8999-999999999999",
};

const alicePrincipal = { userId: UUID.alice, deviceId: UUID.devAlice1, sessionId: "sess-a" };
const bobPrincipal = { userId: UUID.bob, deviceId: UUID.devBob1, sessionId: "sess-b" };
const revokedPrincipal = { userId: UUID.alice, deviceId: UUID.devRevoked, sessionId: "sess-r" };

function makeEnvelope(overrides = {}) {
  return {
    conversationId: UUID.conv1,
    clientMsgId: "dddd1111-1111-4111-8111-111111111111",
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

function createTransactionalMockPrisma() {
  const devices = [
    { id: UUID.devAlice1, userId: UUID.alice, revokedAt: null },
    { id: UUID.devBob1, userId: UUID.bob, revokedAt: null },
    { id: UUID.devRevoked, userId: UUID.alice, revokedAt: new Date("2026-01-01T00:00:00.000Z") },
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

  let failOutboxOnNextInsert = false;
  let seqIdCounter = 0;

  // Serialize writes inside $transaction to mimic Postgres row-level locking
  let txChain = Promise.resolve();

  const prisma = {
    device: {
      findUnique: async ({ where }) => devices.find((d) => d.id === where.id) ?? null,
    },
    conversation: {
      findUnique: async ({ where }) =>
        where.id === conversationState.id ? { ...conversationState } : null,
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
      findMany: async ({ where }) =>
        envelopes
          .filter((e) => e.conversationId === where.conversationId && e.serverSeq > where.serverSeq.gt)
          .sort((a, b) => a.serverSeq - b.serverSeq),
    },
    messageEvent: {
      findFirst: async ({ where }) =>
        messageEvents.find(
          (e) =>
            (!where.messageId || e.messageId === where.messageId) &&
            (!where.eventType || e.eventType === where.eventType)
        ) ?? null,
      findMany: async ({ where, take }) => {
        const gt = where.eventSeq?.gt ?? -1;
        const rows = messageEvents
          .filter((e) => e.conversationId === where.conversationId && e.eventSeq > gt)
          .sort((a, b) => a.eventSeq - b.eventSeq);
        return typeof take === "number" ? rows.slice(0, take) : rows;
      },
    },
    $transaction: async (fn) => {
      const run = async () => {
        // Snapshot for atomic rollback simulation
        const prevConv = { ...conversationState };
        const prevEnvLen = envelopes.length;
        const prevEnvSnap = envelopes.map((e) => ({ ...e }));
        const prevEvtLen = messageEvents.length;
        const prevOutboxLen = outboxEvents.length;

        const tx = {
          conversation: {
            update: async ({ where, data }) => {
              if (where.id !== conversationState.id) {
                throw new Error("Conversation not found");
              }
              if (data.nextSeq?.increment) {
                conversationState.nextSeq += data.nextSeq.increment;
              }
              if (data.nextEventSeq?.increment) {
                conversationState.nextEventSeq += data.nextEventSeq.increment;
              }
              return { ...conversationState };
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
            create: async ({ data }) => {
              const dup = envelopes.find(
                (e) =>
                  e.conversationId === data.conversationId &&
                  e.clientMsgId === data.clientMsgId
              );
              if (dup) {
                const err = new Error("Unique constraint failed");
                err.code = "P2002";
                throw err;
              }
              seqIdCounter += 1;
              const row = {
                id: `msg-${seqIdCounter}`,
                ...data,
                createdAt: new Date(),
              };
              envelopes.push(row);
              return row;
            },
            update: async ({ where, data }) => {
              const row = envelopes.find((e) => e.id === where.id);
              if (!row) throw new Error("Message envelope not found");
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
              const dup = messageEvents.find(
                (e) =>
                  e.conversationId === data.conversationId &&
                  e.eventSeq === data.eventSeq
              );
              if (dup) {
                const err = new Error("Unique constraint failed on eventSeq");
                err.code = "P2002";
                throw err;
              }
              seqIdCounter += 1;
              const row = {
                id: `evt-${seqIdCounter}`,
                ...data,
                createdAt: data.createdAt ?? new Date(),
              };
              messageEvents.push(row);
              return row;
            },
          },
          outboxEvent: {
            create: async ({ data }) => {
              if (failOutboxOnNextInsert) {
                failOutboxOnNextInsert = false;
                throw new Error("Simulated outbox write failure");
              }
              const dup = outboxEvents.find((o) => o.eventId === data.eventId);
              if (dup) {
                const err = new Error("Unique constraint failed on outbox eventId");
                err.code = "P2002";
                throw err;
              }
              seqIdCounter += 1;
              const row = {
                id: `out-${seqIdCounter}`,
                ...data,
                createdAt: new Date(),
              };
              outboxEvents.push(row);
              return row;
            },
          },
        };

        try {
          return await fn(tx);
        } catch (err) {
          // Roll back snapshot
          Object.assign(conversationState, prevConv);
          envelopes.length = prevEnvLen;
          for (let i = 0; i < prevEnvLen; i += 1) {
            envelopes[i] = prevEnvSnap[i];
          }
          messageEvents.length = prevEvtLen;
          outboxEvents.length = prevOutboxLen;
          throw err;
        }
      };

      const next = txChain.then(run, run);
      txChain = next.then(
        () => undefined,
        () => undefined
      );
      return next;
    },
  };

  return {
    prisma,
    conversationState,
    envelopes,
    messageEvents,
    outboxEvents,
    failNextOutboxInsert: () => {
      failOutboxOnNextInsert = true;
    },
  };
}

function createServices() {
  const harness = createTransactionalMockPrisma();
  const devices = new DeviceService(harness.prisma);
  const events = new MessageEventsService(harness.prisma);
  const messages = new MessagesService(harness.prisma, devices, events);
  return { ...harness, devices, events, messages };
}

test("concurrent duplicate submitMessage returns same ACK and creates exactly one logical create + one outbox row", async () => {
  const h = createServices();
  const dto = makeEnvelope();

  const [ack1, ack2, ack3] = await Promise.all([
    h.messages.submitMessage(alicePrincipal, dto),
    h.messages.submitMessage(alicePrincipal, dto),
    h.messages.submitMessage(alicePrincipal, dto),
  ]);

  assert.deepEqual(ack2, ack1);
  assert.deepEqual(ack3, ack1);
  assert.equal(ack1.clientMsgId, dto.clientMsgId);
  assert.equal(ack1.serverSeq, 1);
  assert.equal(ack1.eventSeq, 1);
  assert.equal(h.envelopes.length, 1);
  assert.equal(h.messageEvents.length, 1);
  assert.equal(h.messageEvents[0].eventType, "create");
  assert.equal(h.outboxEvents.length, 1);
  assert.equal(h.outboxEvents[0].eventId, h.messageEvents[0].id);
  assert.equal(h.outboxEvents[0].status, "pending");
});

test("submitMessage with same clientMsgId and different body throws 409 Conflict", async () => {
  const h = createServices();
  const dto = makeEnvelope();

  await h.messages.submitMessage(alicePrincipal, dto);

  await assert.rejects(
    () =>
      h.messages.submitMessage(
        alicePrincipal,
        makeEnvelope({ ciphertextB64: "ZGlmZmVyZW50" })
      ),
    ConflictException
  );

  // Different sender reusing the same clientMsgId also conflicts (409)
  await assert.rejects(
    () =>
      h.messages.submitMessage(
        bobPrincipal,
        makeEnvelope({ senderDeviceId: UUID.devBob1 })
      ),
    ConflictException
  );

  assert.equal(h.envelopes.length, 1);
  assert.equal(h.messageEvents.length, 1);
  assert.equal(h.outboxEvents.length, 1);
});

test("failed insert rolls back MessageEvent, OutboxEvent, and sequence counters (no partial commit)", async () => {
  const h = createServices();
  h.failNextOutboxInsert();

  await assert.rejects(
    () => h.messages.submitMessage(alicePrincipal, makeEnvelope()),
    /Simulated outbox write failure/
  );

  assert.equal(h.envelopes.length, 0);
  assert.equal(h.messageEvents.length, 0);
  assert.equal(h.outboxEvents.length, 0);
  assert.equal(h.conversationState.nextSeq, 1);
  assert.equal(h.conversationState.nextEventSeq, 1);

  // Retry succeeds cleanly with seq 1
  const ack = await h.messages.submitMessage(alicePrincipal, makeEnvelope());
  assert.equal(ack.serverSeq, 1);
  assert.equal(ack.eventSeq, 1);
  assert.equal(h.envelopes.length, 1);
  assert.equal(h.messageEvents.length, 1);
  assert.equal(h.outboxEvents.length, 1);
});

test("parallel distinct sends receive unique monotonic eventSeq", async () => {
  const h = createServices();
  const count = 8;

  const acks = await Promise.all(
    Array.from({ length: count }, (_, i) =>
      h.messages.submitMessage(
        alicePrincipal,
        makeEnvelope({
          clientMsgId: `dddd1111-1111-4111-8111-11111111110${i}`,
          ciphertextB64: `Y3QtJHtpfQ==-${i}`,
        })
      )
    )
  );

  const eventSeqs = acks.map((a) => a.eventSeq).sort((a, b) => a - b);
  assert.deepEqual(
    eventSeqs,
    Array.from({ length: count }, (_, i) => i + 1)
  );
  assert.equal(h.envelopes.length, count);
  assert.equal(h.messageEvents.length, count);
  assert.equal(h.outboxEvents.length, count);
});

test("non-sender edit/delete denied (403) and revoked device denied (403) before revealing existence", async () => {
  const h = createServices();
  const ack = await h.messages.submitMessage(alicePrincipal, makeEnvelope());

  // Non-sender Bob cannot edit or delete
  await assert.rejects(
    () =>
      h.messages.editEncryptedEnvelope(
        bobPrincipal.userId,
        ack.messageId,
        {
          ciphertextB64: "ZXZpbA==",
          nonceB64: "bjI=",
          authTagB64: "dDI=",
          keyId: "alpha1:k2",
        },
        bobPrincipal
      ),
    ForbiddenException
  );

  await assert.rejects(
    () =>
      h.messages.tombstoneEncryptedEnvelope(
        bobPrincipal.userId,
        ack.messageId,
        undefined,
        bobPrincipal
      ),
    ForbiddenException
  );

  // Revoked device gets 403 even for a non-existent messageId (does not leak existence via 404)
  await assert.rejects(
    () =>
      h.messages.editEncryptedEnvelope(
        revokedPrincipal.userId,
        UUID.missingMsg,
        {
          ciphertextB64: "ZXZpbA==",
          nonceB64: "bjI=",
          authTagB64: "dDI=",
          keyId: "alpha1:k2",
        },
        revokedPrincipal
      ),
    ForbiddenException
  );

  await assert.rejects(
    () =>
      h.messages.tombstoneEncryptedEnvelope(
        revokedPrincipal.userId,
        UUID.missingMsg,
        undefined,
        revokedPrincipal
      ),
    ForbiddenException
  );

  assert.equal(h.messageEvents.length, 1);
  assert.equal(h.outboxEvents.length, 1);
});

test("edit after tombstone (resurrection attempt) is rejected (409) and versions increment monotonically", async () => {
  const h = createServices();
  const ack = await h.messages.submitMessage(alicePrincipal, makeEnvelope());

  // Valid edit increments version to 2 and appends edit event + outbox row
  const edited = await h.messages.editEncryptedEnvelope(
    alicePrincipal.userId,
    ack.messageId,
    {
      ciphertextB64: "ZWRpdGVk",
      nonceB64: "bjI=",
      authTagB64: "dDI=",
      keyId: "alpha1:k2",
    },
    alicePrincipal
  );
  assert.equal(edited.ciphertextB64, "ZWRpdGVk");
  assert.equal(h.envelopes[0].version, 2);

  // Tombstone increments version to 3, sets deletedAt, clears ciphertext, appends explicit tombstone event
  const tombstoned = await h.messages.tombstoneEncryptedEnvelope(
    alicePrincipal.userId,
    ack.messageId,
    undefined,
    alicePrincipal
  );
  assert.deepEqual(tombstoned, { id: ack.messageId, status: "tombstoned" });
  assert.equal(h.envelopes[0].version, 3);
  assert.ok(h.envelopes[0].deletedAt instanceof Date);
  assert.equal(h.envelopes[0].ciphertextB64, "");

  // Edit after tombstone rejected with 409 Conflict
  await assert.rejects(
    () =>
      h.messages.editEncryptedEnvelope(
        alicePrincipal.userId,
        ack.messageId,
        {
          ciphertextB64: "cmVzdXJyZWN0",
          nonceB64: "bjM=",
          authTagB64: "dDM=",
          keyId: "alpha1:k3",
        },
        alicePrincipal
      ),
    ConflictException
  );

  // Second tombstone rejected with 409 Conflict
  await assert.rejects(
    () =>
      h.messages.tombstoneEncryptedEnvelope(
        alicePrincipal.userId,
        ack.messageId,
        undefined,
        alicePrincipal
      ),
    ConflictException
  );

  const sync = await h.events.listEventsSince(UUID.conv1, 0, 50);
  assert.equal(sync.resyncRequired, false);
  assert.equal(sync.latestEventSeq, 3);
  assert.deepEqual(
    sync.events.map((e) => ({ seq: e.eventSeq, type: e.eventType, version: e.version })),
    [
      { seq: 1, type: "create", version: 1 },
      { seq: 2, type: "edit", version: 2 },
      { seq: 3, type: "tombstone", version: 3 },
    ]
  );
  assert.ok(sync.events[2].deletedAt !== null);
  assert.equal(h.outboxEvents.length, 3);
});

test("listEventsSince signals resyncRequired when cursor falls behind minRetainedEventSeq", async () => {
  const h = createServices();
  await h.messages.submitMessage(alicePrincipal, makeEnvelope());
  h.conversationState.minRetainedEventSeq = 5;

  const behind = await h.events.listEventsSince(UUID.conv1, 2, 50);
  assert.equal(behind.resyncRequired, true);

  const caughtUp = await h.events.listEventsSince(UUID.conv1, 4, 50);
  assert.equal(caughtUp.resyncRequired, false);
});

test("concurrent edits produce unique monotonic versions with no duplicate version", async () => {
  const h = createServices();
  const ack = await h.messages.submitMessage(alicePrincipal, makeEnvelope());

  const results = await Promise.allSettled([
    h.messages.editEncryptedEnvelope(
      alicePrincipal.userId,
      ack.messageId,
      {
        ciphertextB64: "ZWRpdC1h",
        nonceB64: "bmEtMQ==",
        authTagB64: "dGEtMQ==",
        keyId: "alpha1:k2",
      },
      alicePrincipal
    ),
    h.messages.editEncryptedEnvelope(
      alicePrincipal.userId,
      ack.messageId,
      {
        ciphertextB64: "ZWRpdC1i",
        nonceB64: "bmItMQ==",
        authTagB64: "dGItMQ==",
        keyId: "alpha1:k3",
      },
      alicePrincipal
    ),
  ]);

  const succeeded = results.filter((r) => r.status === "fulfilled");
  const rejected = results.filter((r) => r.status === "rejected");
  assert.ok(succeeded.length >= 1, "at least one edit must succeed");
  for (const r of rejected) {
    assert.ok(r.reason instanceof ConflictException);
  }

  const editEvents = h.messageEvents
    .filter((e) => e.eventType === "edit")
    .sort((a, b) => a.eventSeq - b.eventSeq);
  assert.equal(editEvents.length, succeeded.length);
  const versions = editEvents.map((e) => e.version);
  assert.equal(new Set(versions).size, versions.length, "versions must be unique");
  assert.deepEqual(
    versions,
    Array.from({ length: editEvents.length }, (_, i) => i + 2)
  );
  assert.equal(h.envelopes[0].version, editEvents.length + 1);
  assert.equal(h.outboxEvents.length, h.messageEvents.length);
});

test("concurrent edit and tombstone never emit an edit after tombstone or overwrite deleted ciphertext", async () => {
  const h = createServices();
  const ack = await h.messages.submitMessage(alicePrincipal, makeEnvelope());

  const [tombstoneRes, editRes] = await Promise.allSettled([
    h.messages.tombstoneEncryptedEnvelope(
      alicePrincipal.userId,
      ack.messageId,
      undefined,
      alicePrincipal
    ),
    h.messages.editEncryptedEnvelope(
      alicePrincipal.userId,
      ack.messageId,
      {
        ciphertextB64: "ZWRpdC1yYWNl",
        nonceB64: "bnItMQ==",
        authTagB64: "dHItMQ==",
        keyId: "alpha1:k2",
      },
      alicePrincipal
    ),
  ]);

  assert.equal(tombstoneRes.status, "fulfilled");
  if (editRes.status === "rejected") {
    assert.ok(editRes.reason instanceof ConflictException);
  }

  const ordered = [...h.messageEvents].sort((a, b) => a.eventSeq - b.eventSeq);
  const tombstoneIdx = ordered.findIndex((e) => e.eventType === "tombstone");
  assert.ok(tombstoneIdx >= 0, "tombstone event must exist");
  assert.equal(
    tombstoneIdx,
    ordered.length - 1,
    "no event may appear after tombstone"
  );
  assert.ok(h.envelopes[0].deletedAt instanceof Date);
  assert.equal(h.envelopes[0].ciphertextB64, "");
  assert.equal(h.outboxEvents.length, h.messageEvents.length);
});

test("concurrent double tombstone emits exactly one tombstone event", async () => {
  const h = createServices();
  const ack = await h.messages.submitMessage(alicePrincipal, makeEnvelope());

  const results = await Promise.allSettled([
    h.messages.tombstoneEncryptedEnvelope(
      alicePrincipal.userId,
      ack.messageId,
      undefined,
      alicePrincipal
    ),
    h.messages.tombstoneEncryptedEnvelope(
      alicePrincipal.userId,
      ack.messageId,
      undefined,
      alicePrincipal
    ),
  ]);

  const succeeded = results.filter((r) => r.status === "fulfilled");
  const rejected = results.filter((r) => r.status === "rejected");
  assert.equal(succeeded.length, 1);
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0].reason instanceof ConflictException);

  const tombstones = h.messageEvents.filter((e) => e.eventType === "tombstone");
  assert.equal(tombstones.length, 1);
  assert.equal(h.outboxEvents.length, 2); // create + single tombstone
});
