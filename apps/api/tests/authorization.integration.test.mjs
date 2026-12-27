import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { DeviceService } from "../dist/auth/device.service.js";
import {
  InMemoryRateLimitStore,
  RateLimitExceededException,
  RateLimitService,
} from "../dist/auth/rate-limit.service.js";
import { MessageEventsService } from "../dist/messages/message-events.service.js";
import { MessagesService } from "../dist/messages/messages.service.js";
import { MessagesController } from "../dist/messages/messages.controller.js";
import { PrivacyController } from "../dist/privacy/privacy.controller.js";
import { ReportService } from "../dist/privacy/report.service.js";
import { InvitesController } from "../dist/invites/invites.controller.js";
import { MoodsController } from "../dist/moods/moods.controller.js";
import { ChatGateway } from "../dist/realtime/chat.gateway.js";

const UUID = {
  alice: "11111111-1111-4111-8111-111111111111",
  bob: "22222222-2222-4222-8222-222222222222",
  eve: "33333333-3333-4333-8333-333333333333",
  devAlice1: "aaaa1111-1111-4111-8111-111111111111",
  devAlice2: "aaaa2222-2222-4222-8222-222222222222",
  devBob1: "bbbb1111-1111-4111-8111-111111111111",
  devEve1: "eeee1111-1111-4111-8111-111111111111",
  conv1: "cccc1111-1111-4111-8111-111111111111",
  msg1: "dddd1111-1111-4111-8111-111111111111",
  sessAlice: "55551111-1111-4111-8111-111111111111",
  sessBob: "55552222-2222-4222-8222-222222222222",
  sessEve: "55553333-3333-4333-8333-333333333333",
};

const VALID_TOKEN_ALICE = "a".repeat(40);
const VALID_TOKEN_BOB = "b".repeat(40);
const VALID_TOKEN_EVE = "e".repeat(40);
const REVOKED_TOKEN = "r".repeat(40);

function makeEnvelope(overrides = {}) {
  return {
    conversationId: UUID.conv1,
    clientMsgId: UUID.msg1,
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

function createAuthzHarness() {
  const devices = [
    { id: UUID.devAlice1, userId: UUID.alice, revokedAt: null },
    { id: UUID.devAlice2, userId: UUID.alice, revokedAt: null },
    { id: UUID.devBob1, userId: UUID.bob, revokedAt: null },
    { id: UUID.devEve1, userId: UUID.eve, revokedAt: null },
  ];
  const members = [
    { conversationId: UUID.conv1, userId: UUID.alice },
    { conversationId: UUID.conv1, userId: UUID.bob },
  ];
  const blocks = [];
  const envelopes = [];
  const messageEvents = [];
  const outboxEvents = [];
  const reports = [];
  const invites = [];
  const moods = [];
  const revokedSessions = [];
  let nextSeq = 1;
  let nextEventSeq = 1;

  const prisma = {
    device: {
      findUnique: async ({ where }) => devices.find((d) => d.id === where.id) ?? null,
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const d of devices) {
          if (d.id === where.id && d.userId === where.userId) {
            Object.assign(d, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    conversation: {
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
      deleteMany: async ({ where }) => {
        const before = blocks.length;
        for (let i = blocks.length - 1; i >= 0; i -= 1) {
          if (blocks[i].blockerId === where.blockerId && blocks[i].blockedId === where.blockedId) {
            blocks.splice(i, 1);
          }
        }
        return { count: before - blocks.length };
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
      update: async ({ where, data }) => {
        const row = envelopes.find((e) => e.id === where.id);
        Object.assign(row, data);
        return row;
      },
    },
    abuseReport: {
      create: async ({ data }) => {
        const r = { id: `rep-${reports.length + 1}`, ...data };
        reports.push(r);
        return r;
      },
    },
    inviteToken: {
      create: async ({ data }) => {
        const inv = { id: `inv-${invites.length + 1}`, ...data, redeemedAt: null };
        invites.push(inv);
        return inv;
      },
    },
    encryptedMoodEnvelope: {
      deleteMany: async () => ({ count: 0 }),
      create: async ({ data }) => {
        moods.push(data);
        return data;
      },
    },
    user: {
      findUnique: async ({ where }) => {
        if (where.id === UUID.alice || where.id === UUID.bob || where.id === UUID.eve) {
          return { id: where.id, deletedAt: null };
        }
        return null;
      },
      delete: async () => ({ id: UUID.alice }),
    },
    messageEvent: {
      findFirst: async ({ where }) =>
        messageEvents.find(
          (e) =>
            (!where.messageId || e.messageId === where.messageId) &&
            (!where.eventType || e.eventType === where.eventType)
        ) ?? null,
    },
    $transaction: async (fn) => {
      const tx = {
        encryptedMoodEnvelope: prisma.encryptedMoodEnvelope,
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
                envelopes.find(
                  (e) => e.conversationId === conversationId && e.clientMsgId === clientMsgId
                ) ?? null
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

  const tokenPrincipals = new Map([
    [VALID_TOKEN_ALICE, { userId: UUID.alice, deviceId: UUID.devAlice1, sessionId: UUID.sessAlice }],
    [VALID_TOKEN_BOB, { userId: UUID.bob, deviceId: UUID.devBob1, sessionId: UUID.sessBob }],
    [VALID_TOKEN_EVE, { userId: UUID.eve, deviceId: UUID.devEve1, sessionId: UUID.sessEve }],
  ]);

  const revokedSessionIds = new Set();
  const revocationListeners = [];

  const sessionService = {
    authenticate: async (token) => {
      const principal = tokenPrincipals.get(token);
      if (!principal || revokedSessionIds.has(principal.sessionId)) {
        throw new UnauthorizedException("Invalid or revoked session.");
      }
      return { ...principal };
    },
    assertSessionActive: async (sessionId) => {
      if (revokedSessionIds.has(sessionId)) {
        throw new UnauthorizedException("Session has been revoked.");
      }
    },
    registerRevocationListener: (listener) => {
      revocationListeners.push(listener);
    },
    revokeDeviceSessions: async (userId, deviceId) => {
      revokedSessions.push({ userId, deviceId });
      for (const listener of revocationListeners) {
        listener({ kind: "device", userId, deviceId });
      }
    },
  };

  const emitted = [];
  const disconnectedRooms = [];
  const leftRooms = [];

  const mockServer = {
    to: (room) => ({
      emit: (event, payload) => emitted.push({ room, event, payload }),
    }),
    in: (room) => ({
      socketsLeave: (target) => leftRooms.push({ room, target }),
      disconnectSockets: (close) => disconnectedRooms.push({ room, close }),
    }),
  };

  const deviceService = new DeviceService(prisma);
  const store = new InMemoryRateLimitStore();
  const rateLimitService = new RateLimitService(store);
  const messageEventsService = new MessageEventsService(prisma);
  const messagesService = new MessagesService(prisma, deviceService, messageEventsService);
  const gateway = new ChatGateway(
    messagesService,
    prisma,
    sessionService,
    deviceService,
    rateLimitService
  );
  gateway.server = mockServer;

  return {
    state: { devices, members, blocks, envelopes, reports, invites, moods, revokedSessions, revokedSessionIds, emitted, disconnectedRooms, leftRooms },
    prisma,
    sessionService,
    deviceService,
    store,
    rateLimitService,
    messagesService,
    gateway,
  };
}

function createMockSocket({ auth = {}, headers = {} } = {}) {
  const joined = [];
  const emitted = [];
  let disconnected = false;
  return {
    handshake: { auth, headers },
    data: {},
    joined,
    emitted,
    get disconnected() {
      return disconnected;
    },
    join: (room) => joined.push(room),
    emit: (event, payload) => emitted.push({ event, payload }),
    disconnect: () => {
      disconnected = true;
    },
  };
}

test("unauthorized sender and mismatched senderDeviceId are denied with no side effects", async () => {
  const h = createAuthzHarness();
  const alicePrincipal = { userId: UUID.alice, deviceId: UUID.devAlice1, sessionId: UUID.sessAlice };
  const evePrincipal = { userId: UUID.eve, deviceId: UUID.devEve1, sessionId: UUID.sessEve };

  // Mismatched senderDeviceId via MessagesService
  await assert.rejects(
    () =>
      h.messagesService.storeEncryptedEnvelope(
        alicePrincipal.userId,
        makeEnvelope({ senderDeviceId: UUID.devAlice2 }),
        alicePrincipal
      ),
    ForbiddenException
  );
  assert.equal(h.state.envelopes.length, 0);

  // Non-member Eve trying to send via MessagesService
  await assert.rejects(
    () =>
      h.messagesService.storeEncryptedEnvelope(
        evePrincipal.userId,
        makeEnvelope({ senderDeviceId: UUID.devEve1 }),
        evePrincipal
      ),
    ForbiddenException
  );
  assert.equal(h.state.envelopes.length, 0);

  // Mismatched senderDeviceId via Socket.IO message.send
  const aliceSocket = createMockSocket({ auth: { accessToken: VALID_TOKEN_ALICE } });
  await h.gateway.handleConnection(aliceSocket);
  const res = await h.gateway.handleSend(
    aliceSocket,
    makeEnvelope({ senderDeviceId: UUID.devBob1 })
  );
  assert.equal(res.error, "forbidden");
  assert.equal(h.state.envelopes.length, 0);
  assert.equal(h.state.emitted.length, 0);
});

test("spoofed typing.started and typing.stopped (non-member, unauthenticated, or mismatched userId) are denied with no broadcast", async () => {
  const h = createAuthzHarness();

  // Unauthenticated socket (even if it supplies handshake.auth.userId!)
  const unauthSocket = createMockSocket({ auth: { userId: UUID.alice } });
  await h.gateway.handleConnection(unauthSocket);
  assert.equal(unauthSocket.disconnected, true);
  assert.equal(unauthSocket.joined.length, 0);

  const unauthStart = await h.gateway.handleTypingStart(unauthSocket, {
    conversationId: UUID.conv1,
    userId: UUID.alice,
  });
  assert.equal(unauthStart.error, "unauthorized");
  const unauthStop = await h.gateway.handleTypingStop(unauthSocket, {
    conversationId: UUID.conv1,
    userId: UUID.alice,
  });
  assert.equal(unauthStop.error, "unauthorized");
  assert.equal(h.state.emitted.length, 0);

  // Non-member Eve trying to emit typing events
  const eveSocket = createMockSocket({ auth: { accessToken: VALID_TOKEN_EVE } });
  await h.gateway.handleConnection(eveSocket);
  const eveStart = await h.gateway.handleTypingStart(eveSocket, {
    conversationId: UUID.conv1,
    userId: UUID.eve,
  });
  assert.equal(eveStart.error, "forbidden");
  assert.equal(h.state.emitted.length, 0);

  // Alice trying to spoof Bob's userId in typing.started
  const aliceSocket = createMockSocket({ auth: { accessToken: VALID_TOKEN_ALICE } });
  await h.gateway.handleConnection(aliceSocket);
  const spoofStart = await h.gateway.handleTypingStart(aliceSocket, {
    conversationId: UUID.conv1,
    userId: UUID.bob,
  });
  assert.equal(spoofStart.error, "forbidden");
  assert.equal(h.state.emitted.length, 0);

  // Legitimate typing.started succeeds and broadcasts principal.userId
  const okStart = await h.gateway.handleTypingStart(aliceSocket, {
    conversationId: UUID.conv1,
    userId: UUID.alice,
  });
  assert.equal(okStart.ok, true);
  assert.equal(h.state.emitted.length, 1);
  assert.deepEqual(h.state.emitted[0], {
    room: `conv:${UUID.conv1}`,
    event: "typing.started",
    payload: { conversationId: UUID.conv1, userId: UUID.alice },
  });
});

test("non-member conversation.join is denied", async () => {
  const h = createAuthzHarness();
  const eveSocket = createMockSocket({ auth: { accessToken: VALID_TOKEN_EVE } });
  await h.gateway.handleConnection(eveSocket);
  assert.equal(eveSocket.disconnected, false);

  const joinRes = await h.gateway.handleJoin(eveSocket, { conversationId: UUID.conv1 });
  assert.equal(joinRes.error, "forbidden");
  assert.equal(eveSocket.joined.includes(`conv:${UUID.conv1}`), false);
});

test("blocked pair rejoin and send are denied", async () => {
  const h = createAuthzHarness();
  const alicePrincipal = { userId: UUID.alice, deviceId: UUID.devAlice1, sessionId: UUID.sessAlice };
  const bobPrincipal = { userId: UUID.bob, deviceId: UUID.devBob1, sessionId: UUID.sessBob };

  const privacy = new PrivacyController(
    h.prisma,
    h.gateway,
    h.sessionService,
    h.deviceService,
    h.rateLimitService,
    new ReportService(h.prisma),
    {
      deleteAccount: async (p) => {
        h.gateway.disconnectUserSockets(p.userId);
        return { status: "deleted", deletedAt: new Date().toISOString(), retainedExceptions: [] };
      },
      createExternalDeletionRequest: async () => ({}),
    }
  );
  await privacy.blockUser(alicePrincipal, UUID.bob);

  // Bob cannot rejoin conversation via socket
  const bobSocket = createMockSocket({ auth: { accessToken: VALID_TOKEN_BOB } });
  await h.gateway.handleConnection(bobSocket);
  const joinRes = await h.gateway.handleJoin(bobSocket, { conversationId: UUID.conv1 });
  assert.equal(joinRes.error, "forbidden");

  // Bob cannot send via socket or service
  const sendRes = await h.gateway.handleSend(
    bobSocket,
    makeEnvelope({ senderDeviceId: UUID.devBob1 })
  );
  assert.equal(sendRes.error, "forbidden");
  assert.equal(h.state.envelopes.length, 0);

  await assert.rejects(
    () =>
      h.messagesService.storeEncryptedEnvelope(
        bobPrincipal.userId,
        makeEnvelope({ senderDeviceId: UUID.devBob1 }),
        bobPrincipal
      ),
    ForbiddenException
  );
  assert.equal(h.state.envelopes.length, 0);
});

test("revoked session and revoked device sockets are rejected and disconnected", async () => {
  const h = createAuthzHarness();
  const alicePrincipal = { userId: UUID.alice, deviceId: UUID.devAlice1, sessionId: UUID.sessAlice };

  // Revoked session token rejected immediately on handshake
  const badSocket = createMockSocket({ auth: { accessToken: REVOKED_TOKEN } });
  await h.gateway.handleConnection(badSocket);
  assert.equal(badSocket.disconnected, true);
  assert.equal(badSocket.joined.length, 0);

  // Revoke device via PrivacyController: revokes sessions, broadcasts event, disconnects sockets
  const privacy = new PrivacyController(
    h.prisma,
    h.gateway,
    h.sessionService,
    h.deviceService,
    h.rateLimitService,
    new ReportService(h.prisma),
    {
      deleteAccount: async (p) => {
        h.gateway.disconnectUserSockets(p.userId);
        return { status: "deleted", deletedAt: new Date().toISOString(), retainedExceptions: [] };
      },
      createExternalDeletionRequest: async () => ({}),
    }
  );
  await privacy.revokeDevice(alicePrincipal, UUID.devAlice2);

  assert.deepEqual(h.state.revokedSessions, [{ userId: UUID.alice, deviceId: UUID.devAlice2 }]);
  assert.equal(
    h.state.disconnectedRooms.some(
      (d) => d.room === `device:${UUID.alice}:${UUID.devAlice2}` && d.close === true
    ),
    true
  );
  assert.equal(
    h.state.emitted.some(
      (e) =>
        e.room === `user:${UUID.alice}` &&
        e.event === "device.revoked" &&
        e.payload.deviceId === UUID.devAlice2
    ),
    true
  );

  // assertActiveDevice rejects revoked device
  await assert.rejects(
    () =>
      h.deviceService.assertActiveDevice({
        userId: UUID.alice,
        deviceId: UUID.devAlice2,
        sessionId: UUID.sessAlice,
      }),
    ForbiddenException
  );
});

test("over-limit requests are denied (429 / socket rate_limited) with no side effects", async () => {
  const h = createAuthzHarness();
  const strictRateLimit = new RateLimitService(new InMemoryRateLimitStore(), {
    "messages.send": { limit: 1, windowMs: 60_000, failClosed: true },
    "reports.create": { limit: 1, windowMs: 60_000, failClosed: true },
    "invites.create": { limit: 1, windowMs: 60_000, failClosed: true },
    typing: { limit: 1, windowMs: 60_000, failClosed: false },
  });
  const gateway = new ChatGateway(
    h.messagesService,
    h.prisma,
    h.sessionService,
    h.deviceService,
    strictRateLimit
  );
  gateway.server = h.gateway.server;

  const alicePrincipal = { userId: UUID.alice, deviceId: UUID.devAlice1, sessionId: UUID.sessAlice };
  const aliceSocket = createMockSocket({ auth: { accessToken: VALID_TOKEN_ALICE } });
  await gateway.handleConnection(aliceSocket);

  // First message succeeds, second is rate_limited with no extra envelope stored
  const first = await gateway.handleSend(aliceSocket, makeEnvelope());
  assert.equal(first.accepted, true);
  const second = await gateway.handleSend(
    aliceSocket,
    makeEnvelope({ clientMsgId: "dddd2222-2222-4222-8222-222222222222" })
  );
  assert.equal(second.error, "rate_limited");
  assert.equal(h.state.envelopes.length, 1);

  // REST report endpoint enforces 429
  const privacy = new PrivacyController(
    h.prisma,
    gateway,
    h.sessionService,
    h.deviceService,
    strictRateLimit,
    new ReportService(h.prisma),
    {
      deleteAccount: async (p) => {
        gateway.disconnectUserSockets(p.userId);
        return { status: "deleted", deletedAt: new Date().toISOString(), retainedExceptions: [] };
      },
      createExternalDeletionRequest: async () => ({}),
    }
  );
  await privacy.reportAbuse(alicePrincipal, { reportedUserId: UUID.bob, reason: "spam" });
  await assert.rejects(
    () => privacy.reportAbuse(alicePrincipal, { reportedUserId: UUID.bob, reason: "spam" }),
    RateLimitExceededException
  );
  assert.equal(h.state.reports.length, 1);

  // REST invite endpoint enforces 429
  const invites = new InvitesController(h.prisma, h.deviceService, strictRateLimit);
  await invites.createInvite(alicePrincipal);
  await assert.rejects(() => invites.createInvite(alicePrincipal), (err) => err.getStatus?.() === 429);
  assert.equal(h.state.invites.length, 1);

  // Socket typing enforces rate_limited
  const t1 = await gateway.handleTypingStart(aliceSocket, {
    conversationId: UUID.conv1,
    userId: UUID.alice,
  });
  assert.equal(t1.ok, true);
  const t2 = await gateway.handleTypingStart(aliceSocket, {
    conversationId: UUID.conv1,
    userId: UUID.alice,
  });
  assert.equal(t2.error, "rate_limited");
});

test("sensitive operation fails closed when rate-limit backend errors", async () => {
  const h = createAuthzHarness();
  const brokenStore = {
    increment: async () => {
      throw new Error("Redis connection refused");
    },
  };
  const failingRateLimit = new RateLimitService(brokenStore);
  const alicePrincipal = { userId: UUID.alice, deviceId: UUID.devAlice1, sessionId: UUID.sessAlice };

  const messagesController = new MessagesController(h.messagesService, failingRateLimit);
  await assert.rejects(
    () => messagesController.send(alicePrincipal, makeEnvelope()),
    ServiceUnavailableException
  );
  assert.equal(h.state.envelopes.length, 0);

  const privacy = new PrivacyController(
    h.prisma,
    h.gateway,
    h.sessionService,
    h.deviceService,
    failingRateLimit,
    new ReportService(h.prisma),
    {
      deleteAccount: async (p) => {
        h.gateway.disconnectUserSockets(p.userId);
        return { status: "deleted", deletedAt: new Date().toISOString(), retainedExceptions: [] };
      },
      createExternalDeletionRequest: async () => ({}),
    }
  );
  await assert.rejects(
    () => privacy.reportAbuse(alicePrincipal, { reportedUserId: UUID.bob, reason: "abuse" }),
    ServiceUnavailableException
  );
  assert.equal(h.state.reports.length, 0);

  await assert.rejects(
    () => privacy.deleteAccount(alicePrincipal),
    ServiceUnavailableException
  );

  // Non-sensitive mood update fails open when store errors
  const moods = new MoodsController(h.prisma, h.deviceService, failingRateLimit);
  const moodRes = await moods.updateMood(alicePrincipal, {
    visibility: "accepted_contacts",
    visibilityKeyId: "vis-1",
    ciphertextB64: "Y3Q=",
    nonceB64: "bm9uY2U=",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  assert.equal(moodRes.status, "updated");
});

test("cross-account revokeDevice returns 404 with zero side effects and deleteAccount disconnects user sockets", async () => {
  const h = createAuthzHarness();
  const alicePrincipal = { userId: UUID.alice, deviceId: UUID.devAlice1, sessionId: UUID.sessAlice };
  const privacy = new PrivacyController(
    h.prisma,
    h.gateway,
    h.sessionService,
    h.deviceService,
    h.rateLimitService,
    new ReportService(h.prisma),
    {
      deleteAccount: async (p) => {
        h.gateway.disconnectUserSockets(p.userId);
        return { status: "deleted", deletedAt: new Date().toISOString(), retainedExceptions: [] };
      },
      createExternalDeletionRequest: async () => ({}),
    }
  );

  // Alice tries to revoke Bob's device => 404, ZERO side effects
  await assert.rejects(() => privacy.revokeDevice(alicePrincipal, UUID.devBob1), NotFoundException);
  assert.equal(h.state.revokedSessions.length, 0);
  assert.equal(h.state.emitted.length, 0);
  assert.equal(h.state.disconnectedRooms.length, 0);
  assert.equal(
    h.state.devices.find((d) => d.id === UUID.devBob1).revokedAt,
    null,
    "Bob's device must remain active"
  );

  // Socket joins user, owner-scoped device, and session rooms
  const aliceSocket = createMockSocket({ auth: { accessToken: VALID_TOKEN_ALICE } });
  await h.gateway.handleConnection(aliceSocket);
  assert.ok(aliceSocket.joined.includes(`user:${UUID.alice}`));
  assert.ok(aliceSocket.joined.includes(`device:${UUID.alice}:${UUID.devAlice1}`));
  assert.ok(aliceSocket.joined.includes(`session:${UUID.sessAlice}`));

  // Revoking session disconnects socket on next action (join / send / typing)
  h.state.revokedSessionIds.add(UUID.sessAlice);
  const joinRes = await h.gateway.handleJoin(aliceSocket, { conversationId: UUID.conv1 });
  assert.equal(joinRes.error, "unauthorized");
  assert.equal(aliceSocket.disconnected, true);

  // Account deletion disconnects all user sockets
  await privacy.deleteAccount(alicePrincipal);
  assert.equal(
    h.state.disconnectedRooms.some((d) => d.room === `user:${UUID.alice}` && d.close === true),
    true
  );
});
