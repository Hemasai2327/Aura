import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";

const MOBILE_ROOT = resolve(import.meta.dirname, "..");

function createModuleLoader() {
  const cache = new Map();
  const localRequire = createRequire(import.meta.url);

  function loadTs(relPath) {
    const fullPath = relPath.endsWith(".ts")
      ? resolve(MOBILE_ROOT, relPath)
      : resolve(MOBILE_ROOT, `${relPath}.ts`);
    if (cache.has(fullPath)) {
      return cache.get(fullPath);
    }

    const source = readFileSync(fullPath, "utf8");
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    });

    const mod = { exports: {} };
    cache.set(fullPath, mod.exports);

    const baseDir = resolve(fullPath, "..");
    const customRequire = (id) => {
      if (id.startsWith(".")) {
        const target = resolve(baseDir, id.endsWith(".ts") ? id : `${id}.ts`);
        const rel = target.slice(MOBILE_ROOT.length + 1);
        return loadTs(rel);
      }
      return localRequire(id);
    };

    const fn = new Function("exports", "require", "module", outputText);
    fn(mod.exports, customRequire, mod);
    cache.set(fullPath, mod.exports);
    return mod.exports;
  }

  return loadTs;
}

function loadChatModules() {
  const loadTs = createModuleLoader();
  const messageState = loadTs("src/features/chat/message-state.ts");
  const chatStore = loadTs("src/features/chat/chat-store.ts");
  const chatService = loadTs("src/features/chat/chat-service.ts");
  return { ...messageState, ...chatStore, ...chatService };
}

function createInMemoryAccountStore(userId = "user-1") {
  const outbox = new Map();
  const savedMessages = new Map();
  return {
    userId,
    outbox,
    savedMessages,
    async enqueueOutboxEnvelope(clientMsgId, conversationId, envelopeJson) {
      outbox.set(clientMsgId, { clientMsgId, conversationId, envelopeJson });
    },
    async listOutboxEnvelopes() {
      return [...outbox.values()].map(({ clientMsgId, envelopeJson }) => ({
        clientMsgId,
        envelopeJson,
      }));
    },
    async removeOutboxEnvelope(clientMsgId) {
      outbox.delete(clientMsgId);
    },
    async saveLocalMessage(msg) {
      savedMessages.set(msg.id, msg);
    },
  };
}

function makeEnvelope(input) {
  return {
    conversationId: input.conversationId,
    clientMsgId: input.clientMsgId,
    senderDeviceId: input.senderDeviceId,
    cipherVersion: "alpha-aes-gcm-v1",
    ciphertextB64: Buffer.from(input.payload.text).toString("base64"),
    nonceB64: "AAAAAAAAAAAAAAAA",
    authTagB64: "AAAAAAAAAAAAAAAAAAAAAA==",
    keyId: "key-1",
    createdAtClient: new Date().toISOString(),
  };
}

function makeEvent(overrides = {}) {
  return {
    eventId: overrides.eventId ?? "evt-1",
    conversationId: overrides.conversationId ?? "conv-1",
    messageId: overrides.messageId ?? "msg-srv-1",
    clientMsgId: overrides.clientMsgId ?? "client-1",
    eventSeq: overrides.eventSeq ?? 1,
    eventType: overrides.eventType ?? "create",
    version: overrides.version ?? 1,
    senderUserId: overrides.senderUserId ?? "user-1",
    senderDeviceId: overrides.senderDeviceId ?? "dev-1",
    cipherVersion: "alpha-aes-gcm-v1",
    ciphertextB64: overrides.ciphertextB64 ?? Buffer.from("hello").toString("base64"),
    nonceB64: "AAAAAAAAAAAAAAAA",
    authTagB64: "AAAAAAAAAAAAAAAAAAAAAA==",
    keyId: "key-1",
    deletedAt: overrides.deletedAt ?? null,
    createdAt: overrides.createdAt ?? "2026-12-27T00:00:00.000Z",
  };
}

test("message state machine enforces monotonic transitions and retry classification", () => {
  const { advanceMessageStatus, isRetryableSendError, computeBackoffMs } = loadChatModules();

  assert.equal(advanceMessageStatus("pending", "encrypting"), "encrypting");
  assert.equal(advanceMessageStatus("encrypting", "sending"), "sending");
  assert.equal(advanceMessageStatus("sending", "sent"), "sent");
  assert.equal(advanceMessageStatus("sent", "delivered"), "delivered");
  assert.equal(advanceMessageStatus("delivered", "read"), "read");

  // Never regress
  assert.equal(advanceMessageStatus("delivered", "sent"), "delivered");
  assert.equal(advanceMessageStatus("read", "delivered"), "read");
  assert.equal(advanceMessageStatus("read", "sent"), "read");
  assert.equal(advanceMessageStatus("sent", "failed"), "sent");
  assert.equal(advanceMessageStatus("delivered", "failed"), "delivered");

  // Failed can retry
  assert.equal(advanceMessageStatus("pending", "failed"), "failed");
  assert.equal(advanceMessageStatus("failed", "sending"), "sending");
  assert.equal(advanceMessageStatus("failed", "delivered"), "delivered");

  // Retry classification
  assert.equal(isRetryableSendError(new TypeError("fetch failed")), true);
  assert.equal(isRetryableSendError(new Error("Request timeout")), true);
  assert.equal(isRetryableSendError(new Error("AURA API 503: unavailable")), true);
  assert.equal(isRetryableSendError(new Error("AURA API 500: boom")), true);
  assert.equal(isRetryableSendError(new Error("AURA API 400: bad request")), false);
  assert.equal(isRetryableSendError(new Error("AURA API 401: unauthorized")), false);
  assert.equal(isRetryableSendError(new Error("AURA API 403: forbidden")), false);
  assert.equal(isRetryableSendError(new Error("AURA API 409: conflict")), false);

  // Backoff
  assert.equal(computeBackoffMs(1, { baseMs: 1000, maxMs: 30000 }), 1000);
  assert.equal(computeBackoffMs(2, { baseMs: 1000, maxMs: 30000 }), 2000);
  assert.equal(computeBackoffMs(3, { baseMs: 1000, maxMs: 30000 }), 4000);
  assert.equal(computeBackoffMs(20, { baseMs: 1000, maxMs: 30000 }), 30000);
});

test("airplane-mode send, restart, and reconnect delivers single message with stable clientMsgId", async () => {
  const { createChatStore, createChatService } = loadChatModules();
  const accountStore = createInMemoryAccountStore("user-1");
  let nowMs = 1000;
  let seq = 0;

  // Phase 1: airplane mode send
  const store1 = createChatStore();
  const sentClientMsgIds = [];
  const service1 = createChatService({
    accountStore,
    chatStore: store1,
    currentUserId: "user-1",
    currentDeviceId: "dev-1",
    getPeerKeyBundle: async () => "peer-key-b64",
    encryptMessage: async (input) => makeEnvelope(input),
    sendEnvelope: async () => {
      throw new TypeError("Network request failed");
    },
    syncEvents: async () => ({ events: [], latestEventSeq: 0, resyncRequired: false }),
    now: () => nowMs,
    randomUUID: () => `uuid-${++seq}`,
  });

  const draftMsg = await service1.sendDraft("conv-1", { text: "offline hello" });
  assert.equal(draftMsg.clientMsgId, "uuid-1");
  await service1.flushOutbox("conv-1");
  assert.equal(store1.getMessages("conv-1").length, 1);
  assert.equal(store1.getMessages("conv-1")[0].status, "pending");
  assert.equal(accountStore.outbox.has("uuid-1"), true);

  // Snapshot simulates persisted local DB across app restart
  const persistedSnapshot = JSON.parse(JSON.stringify(store1.snapshot()));

  // Phase 2: restart and reconnect (advance clock past backoff)
  nowMs += 5000;
  const store2 = createChatStore(persistedSnapshot);
  const service2 = createChatService({
    accountStore,
    chatStore: store2,
    currentUserId: "user-1",
    currentDeviceId: "dev-1",
    getPeerKeyBundle: async () => "peer-key-b64",
    encryptMessage: async (input) => makeEnvelope(input),
    sendEnvelope: async (envelope) => {
      sentClientMsgIds.push(envelope.clientMsgId);
      return {
        messageId: "srv-msg-1",
        clientMsgId: envelope.clientMsgId,
        eventSeq: 1,
        serverSeq: 1,
        acceptedAt: "2026-12-27T00:00:05.000Z",
      };
    },
    syncEvents: async () => ({ events: [], latestEventSeq: 1, resyncRequired: false }),
    now: () => nowMs,
    randomUUID: () => `uuid-restart-${++seq}`,
  });

  await service2.flushOutbox("conv-1");
  assert.deepEqual(sentClientMsgIds, ["uuid-1"]);
  assert.equal(accountStore.outbox.size, 0);

  await service2.reconcileEvents("conv-1", [
    makeEvent({
      eventId: "evt-1",
      messageId: "srv-msg-1",
      clientMsgId: "uuid-1",
      eventSeq: 1,
      senderUserId: "user-1",
    }),
  ]);

  const messages = store2.getMessages("conv-1");
  assert.equal(messages.length, 1);
  assert.equal(messages[0].clientMsgId, "uuid-1");
  assert.equal(messages[0].serverId, "srv-msg-1");
  assert.equal(messages[0].status, "delivered");
});

test("ACK lost retries with same clientMsgId and reconciles cleanly", async () => {
  const { createChatStore, createChatService } = loadChatModules();
  const accountStore = createInMemoryAccountStore("user-1");
  const chatStore = createChatStore();
  let nowMs = 1000;
  let attempts = 0;
  const seenClientMsgIds = [];

  const service = createChatService({
    accountStore,
    chatStore,
    currentUserId: "user-1",
    currentDeviceId: "dev-1",
    getPeerKeyBundle: async () => "peer-key-b64",
    encryptMessage: async (input) => makeEnvelope(input),
    sendEnvelope: async (envelope) => {
      attempts += 1;
      seenClientMsgIds.push(envelope.clientMsgId);
      if (attempts === 1) {
        throw new Error("AURA API 503: ACK lost");
      }
      return {
        messageId: "srv-msg-99",
        clientMsgId: envelope.clientMsgId,
        eventSeq: 1,
        serverSeq: 1,
        acceptedAt: "2026-12-27T00:00:02.000Z",
      };
    },
    syncEvents: async () => ({ events: [], latestEventSeq: 1, resyncRequired: false }),
    now: () => nowMs,
    randomUUID: () => "stable-client-id",
  });

  await service.sendDraft("conv-1", { text: "retry me" });
  await service.flushOutbox("conv-1");
  assert.equal(attempts, 1);
  assert.equal(accountStore.outbox.has("stable-client-id"), true);

  // Advance clock past backoff and retry
  nowMs += 5000;
  await service.flushOutbox("conv-1");
  assert.equal(attempts, 2);
  assert.deepEqual(seenClientMsgIds, ["stable-client-id", "stable-client-id"]);
  assert.equal(accountStore.outbox.size, 0);

  const msgs = chatStore.getMessages("conv-1");
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].clientMsgId, "stable-client-id");
  assert.equal(msgs[0].serverId, "srv-msg-99");
  assert.equal(msgs[0].status, "sent");
});

test("peer key unavailable leaves message in explicit pending waiting state and never drops it", async () => {
  const { createChatStore, createChatService } = loadChatModules();
  const accountStore = createInMemoryAccountStore("user-1");
  const chatStore = createChatStore();
  let sendCalls = 0;

  const service = createChatService({
    accountStore,
    chatStore,
    currentUserId: "user-1",
    currentDeviceId: "dev-1",
    getPeerKeyBundle: async () => null,
    encryptMessage: async (input) => makeEnvelope(input),
    sendEnvelope: async () => {
      sendCalls += 1;
      throw new Error("should not be called without key");
    },
    syncEvents: async () => ({ events: [], latestEventSeq: 0, resyncRequired: false }),
    randomUUID: () => "no-key-msg",
  });

  const msg = await service.sendDraft("conv-1", { text: "waiting for key" });
  assert.equal(msg.clientMsgId, "no-key-msg");
  assert.ok(msg.status === "pending" || msg.status === "failed");
  assert.match(msg.errorMessage ?? "", /key/i);
  assert.equal(chatStore.getMessages("conv-1").length, 1);
  assert.equal(chatStore.getOutbox("conv-1").length, 1);

  await service.flushOutbox("conv-1");
  assert.equal(sendCalls, 0);
  assert.equal(chatStore.getMessages("conv-1").length, 1);
});

test("own echoed event merges with local optimistic message without duplicating UI row", async () => {
  const { createChatStore, createChatService } = loadChatModules();
  const accountStore = createInMemoryAccountStore("user-1");
  const chatStore = createChatStore();

  const service = createChatService({
    accountStore,
    chatStore,
    currentUserId: "user-1",
    currentDeviceId: "dev-1",
    getPeerKeyBundle: async () => "peer-key-b64",
    encryptMessage: async (input) => makeEnvelope(input),
    sendEnvelope: async (envelope) => ({
      messageId: "srv-echo-1",
      clientMsgId: envelope.clientMsgId,
      eventSeq: 1,
      serverSeq: 1,
      acceptedAt: "2026-12-27T00:00:00.000Z",
    }),
    syncEvents: async () => ({ events: [], latestEventSeq: 1, resyncRequired: false }),
    randomUUID: () => "opt-1",
  });

  await service.sendDraft("conv-1", { text: "my optimistic text" });
  await service.flushOutbox("conv-1");

  const result = await service.reconcileEvents("conv-1", [
    makeEvent({
      eventId: "evt-echo-1",
      messageId: "srv-echo-1",
      clientMsgId: "opt-1",
      eventSeq: 1,
      senderUserId: "user-1",
    }),
    // Duplicate delivery of the exact same eventId
    makeEvent({
      eventId: "evt-echo-1",
      messageId: "srv-echo-1",
      clientMsgId: "opt-1",
      eventSeq: 1,
      senderUserId: "user-1",
    }),
  ]);

  assert.equal(result.appliedCount, 1);
  assert.equal(result.duplicateCount, 1);
  const msgs = chatStore.getMessages("conv-1");
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].clientMsgId, "opt-1");
  assert.equal(msgs[0].serverId, "srv-echo-1");
  assert.equal(msgs[0].text, "my optimistic text");
  assert.equal(msgs[0].status, "delivered");
});

test("stale edit event arriving after tombstone cannot revive the deleted message", async () => {
  const { createChatStore, createChatService } = loadChatModules();
  const accountStore = createInMemoryAccountStore("user-1");
  const chatStore = createChatStore();

  const service = createChatService({
    accountStore,
    chatStore,
    currentUserId: "user-1",
    currentDeviceId: "dev-1",
    getPeerKeyBundle: async () => "peer-key-b64",
    encryptMessage: async (input) => makeEnvelope(input),
    decryptEvent: async (ev) => ({
      text: Buffer.from(ev.ciphertextB64, "base64").toString("utf8"),
    }),
    sendEnvelope: async (envelope) => ({
      messageId: "srv-del-1",
      clientMsgId: envelope.clientMsgId,
      eventSeq: 1,
      serverSeq: 1,
      acceptedAt: "2026-12-27T00:00:00.000Z",
    }),
    syncEvents: async () => ({ events: [], latestEventSeq: 3, resyncRequired: false }),
  });

  await service.reconcileEvents("conv-1", [
    makeEvent({
      eventId: "evt-1",
      messageId: "srv-del-1",
      clientMsgId: "c-del-1",
      eventSeq: 1,
      eventType: "create",
      version: 1,
      senderUserId: "peer-1",
      ciphertextB64: Buffer.from("original").toString("base64"),
    }),
    makeEvent({
      eventId: "evt-2",
      messageId: "srv-del-1",
      clientMsgId: "c-del-1",
      eventSeq: 2,
      eventType: "tombstone",
      version: 2,
      senderUserId: "peer-1",
      deletedAt: "2026-12-27T00:01:00.000Z",
    }),
  ]);

  const result = await service.reconcileEvents("conv-1", [
    makeEvent({
      eventId: "evt-3",
      messageId: "srv-del-1",
      clientMsgId: "c-del-1",
      eventSeq: 3,
      eventType: "edit",
      version: 3,
      senderUserId: "peer-1",
      ciphertextB64: Buffer.from("zombie edit").toString("base64"),
    }),
  ]);

  assert.equal(result.ignoredTombstoneCount, 1);
  const msgs = chatStore.getMessages("conv-1");
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].tombstoned, true);
  assert.equal(msgs[0].text, "");
});

test("gap in eventSeq triggers gap repair via syncEvents", async () => {
  const { createChatStore, createChatService, detectEventGap } = loadChatModules();
  assert.equal(detectEventGap(0, 1), false);
  assert.equal(detectEventGap(1, 2), false);
  assert.equal(detectEventGap(1, 3), true);

  const accountStore = createInMemoryAccountStore("user-1");
  const chatStore = createChatStore();
  const syncCalls = [];

  const service = createChatService({
    accountStore,
    chatStore,
    currentUserId: "user-1",
    currentDeviceId: "dev-1",
    getPeerKeyBundle: async () => "peer-key-b64",
    encryptMessage: async (input) => makeEnvelope(input),
    decryptEvent: async (ev) => ({
      text: Buffer.from(ev.ciphertextB64, "base64").toString("utf8"),
    }),
    sendEnvelope: async () => {
      throw new Error("unused");
    },
    syncEvents: async (conversationId, afterSeq) => {
      syncCalls.push({ conversationId, afterSeq });
      return {
        events: [
          makeEvent({
            eventId: "evt-2",
            messageId: "m-2",
            clientMsgId: "c-2",
            eventSeq: 2,
            senderUserId: "peer-1",
            ciphertextB64: Buffer.from("missing two").toString("base64"),
          }),
          makeEvent({
            eventId: "evt-3",
            messageId: "m-3",
            clientMsgId: "c-3",
            eventSeq: 3,
            senderUserId: "peer-1",
            ciphertextB64: Buffer.from("three").toString("base64"),
          }),
        ],
        latestEventSeq: 3,
        resyncRequired: false,
      };
    },
  });

  await service.reconcileEvents("conv-1", [
    makeEvent({
      eventId: "evt-1",
      messageId: "m-1",
      clientMsgId: "c-1",
      eventSeq: 1,
      senderUserId: "peer-1",
      ciphertextB64: Buffer.from("one").toString("base64"),
    }),
  ]);

  const result = await service.reconcileEvents("conv-1", [
    makeEvent({
      eventId: "evt-3",
      messageId: "m-3",
      clientMsgId: "c-3",
      eventSeq: 3,
      senderUserId: "peer-1",
      ciphertextB64: Buffer.from("three").toString("base64"),
    }),
  ]);

  assert.deepEqual(syncCalls, [{ conversationId: "conv-1", afterSeq: 1 }]);
  assert.equal(result.gapDetected, true);
  assert.equal(result.gapRepaired, true);
  assert.equal(result.lastAppliedEventSeq, 3);
  assert.equal(chatStore.getMessages("conv-1").length, 3);
  assert.deepEqual(
    chatStore.getMessages("conv-1").map((m) => m.text),
    ["one", "missing two", "three"]
  );
});

test("flushOutbox halts immediately on non-retryable 401/403/400/409 errors", async () => {
  const { createChatStore, createChatService } = loadChatModules();
  const accountStore = createInMemoryAccountStore("user-1");
  const chatStore = createChatStore();
  let seq = 0;
  let sentCount = 0;

  const service = createChatService({
    accountStore,
    chatStore,
    currentUserId: "user-1",
    currentDeviceId: "dev-1",
    getPeerKeyBundle: async () => "peer-key-b64",
    encryptMessage: async (input) => makeEnvelope(input),
    sendEnvelope: async () => {
      sentCount += 1;
      throw new Error("AURA API 401: Unauthorized");
    },
    syncEvents: async () => ({ events: [], latestEventSeq: 0, resyncRequired: false }),
    randomUUID: () => `auth-err-${++seq}`,
  });

  await service.sendDraft("conv-1", { text: "first" });
  await service.sendDraft("conv-1", { text: "second" });
  await service.flushOutbox("conv-1");

  assert.equal(sentCount, 1);
  assert.equal(chatStore.findMessage("conv-1", { clientMsgId: "auth-err-1" }).status, "failed");
  assert.equal(chatStore.findMessage("conv-1", { clientMsgId: "auth-err-2" }).status, "pending");
});

test("session change cancels old queue without leaking into the new session", async () => {
  const { createChatStore, createChatService } = loadChatModules();
  const oldAccountStore = createInMemoryAccountStore("user-old");
  const oldChatStore = createChatStore();
  const newAccountStore = createInMemoryAccountStore("user-new");
  const newChatStore = createChatStore();

  let resolveFirstSend;
  const oldSent = [];
  const newSent = [];
  let seq = 0;

  const oldService = createChatService({
    accountStore: oldAccountStore,
    chatStore: oldChatStore,
    currentUserId: "user-old",
    currentDeviceId: "dev-old",
    getPeerKeyBundle: async () => "peer-key-b64",
    encryptMessage: async (input) => makeEnvelope(input),
    sendEnvelope: async (envelope) => {
      oldSent.push(envelope.clientMsgId);
      if (envelope.clientMsgId === "old-1") {
        await new Promise((res) => {
          resolveFirstSend = res;
        });
      }
      return {
        messageId: `srv-${envelope.clientMsgId}`,
        clientMsgId: envelope.clientMsgId,
        eventSeq: 1,
        serverSeq: 1,
        acceptedAt: "2026-12-27T00:00:00.000Z",
      };
    },
    syncEvents: async () => ({ events: [], latestEventSeq: 0, resyncRequired: false }),
    randomUUID: () => `old-${++seq}`,
  });

  await oldService.sendDraft("conv-1", { text: "from old 1" });
  await oldService.sendDraft("conv-1", { text: "from old 2" });

  const flushPromise = oldService.flushOutbox("conv-1");
  await new Promise((res) => setTimeout(res, 10));
  assert.deepEqual(oldSent, ["old-1"]);

  // Session changes while old-1 is in flight
  oldService.cancelForSessionChange();
  resolveFirstSend();
  await flushPromise;

  // old-2 must never have been sent
  assert.deepEqual(oldSent, ["old-1"]);
  assert.equal(oldService.isCancelled(), true);

  // New session starts completely clean
  const newService = createChatService({
    accountStore: newAccountStore,
    chatStore: newChatStore,
    currentUserId: "user-new",
    currentDeviceId: "dev-new",
    getPeerKeyBundle: async () => "peer-key-b64",
    encryptMessage: async (input) => makeEnvelope(input),
    sendEnvelope: async (envelope) => {
      newSent.push(envelope.clientMsgId);
      return {
        messageId: "srv-new-1",
        clientMsgId: envelope.clientMsgId,
        eventSeq: 1,
        serverSeq: 1,
        acceptedAt: "2026-12-27T00:00:00.000Z",
      };
    },
    syncEvents: async () => ({ events: [], latestEventSeq: 1, resyncRequired: false }),
    randomUUID: () => "new-1",
  });

  await newService.sendDraft("conv-1", { text: "from new session" });
  await newService.flushOutbox("conv-1");

  assert.deepEqual(newSent, ["new-1"]);
  assert.equal(newChatStore.getMessages("conv-1").length, 1);
  assert.equal(newChatStore.getMessages("conv-1")[0].text, "from new session");
});

test("partial or empty gap repair does not skip missing sequence numbers or mark gapRepaired", async () => {
  const { createChatStore, createChatService } = loadChatModules();
  const accountStore = createInMemoryAccountStore("user-1");
  const chatStore = createChatStore();
  let syncAttempts = 0;

  const service = createChatService({
    accountStore,
    chatStore,
    currentUserId: "user-1",
    currentDeviceId: "dev-1",
    getPeerKeyBundle: async () => "peer-key-b64",
    encryptMessage: async (input) => makeEnvelope(input),
    decryptEvent: async (ev) => ({
      text: Buffer.from(ev.ciphertextB64, "base64").toString("utf8"),
    }),
    sendEnvelope: async () => {
      throw new Error("unused");
    },
    syncEvents: async () => {
      syncAttempts += 1;
      // Only returns event 2 on first call, missing event 3 before incoming event 4
      if (syncAttempts === 1) {
        return {
          events: [
            makeEvent({
              eventId: "evt-2",
              messageId: "m-2",
              clientMsgId: "c-2",
              eventSeq: 2,
              senderUserId: "peer-1",
              ciphertextB64: Buffer.from("two").toString("base64"),
            }),
          ],
          latestEventSeq: 4,
          resyncRequired: false,
        };
      }
      return { events: [], latestEventSeq: 4, resyncRequired: false };
    },
  });

  await service.reconcileEvents("conv-1", [
    makeEvent({
      eventId: "evt-1",
      messageId: "m-1",
      clientMsgId: "c-1",
      eventSeq: 1,
      senderUserId: "peer-1",
      ciphertextB64: Buffer.from("one").toString("base64"),
    }),
  ]);

  const result = await service.reconcileEvents("conv-1", [
    makeEvent({
      eventId: "evt-4",
      messageId: "m-4",
      clientMsgId: "c-4",
      eventSeq: 4,
      senderUserId: "peer-1",
      ciphertextB64: Buffer.from("four").toString("base64"),
    }),
  ]);

  assert.equal(syncAttempts, 2);
  assert.equal(result.gapDetected, true);
  assert.equal(result.gapRepaired, false);
  assert.equal(result.resyncRequired, true);
  assert.equal(result.lastAppliedEventSeq, 2);
  assert.equal(chatStore.hasAppliedEvent("conv-1", "evt-4"), false);
  assert.deepEqual(
    chatStore.getMessages("conv-1").map((m) => m.text),
    ["one", "two"]
  );
});

test("sendDraft never writes plaintext pendingDraft sentinel to accountStore.enqueueOutboxEnvelope", async () => {
  const { createChatStore, createChatService } = loadChatModules();
  const enqueued = [];
  const accountStore = {
    ...createInMemoryAccountStore("user-1"),
    async enqueueOutboxEnvelope(clientMsgId, conversationId, envelopeJson) {
      enqueued.push({ clientMsgId, conversationId, envelopeJson });
    },
  };
  const chatStore = createChatStore();

  const service = createChatService({
    accountStore,
    chatStore,
    currentUserId: "user-1",
    currentDeviceId: "dev-1",
    getPeerKeyBundle: async () => null,
    encryptMessage: async (input) => makeEnvelope(input),
    sendEnvelope: async () => {
      throw new Error("should not be called");
    },
    syncEvents: async () => ({ events: [], latestEventSeq: 0, resyncRequired: false }),
    randomUUID: () => "draft-secret-1",
  });

  await service.sendDraft("conv-1", { text: "super secret plaintext" });
  assert.equal(enqueued.length, 0);
  assert.equal(accountStore.savedMessages.get("draft-secret-1")?.text, "super secret plaintext");
});

test("extractHttpStatus ignores bare 3-digit numbers without an explicit status prefix", () => {
  const { extractHttpStatus, isRetryableSendError } = loadChatModules();

  assert.equal(extractHttpStatus(new Error("payload exceeded 400 bytes")), undefined);
  assert.equal(extractHttpStatus(new Error("retry window 500 ms")), undefined);
  assert.equal(isRetryableSendError(new Error("payload exceeded 400 bytes")), true);

  assert.equal(extractHttpStatus(new Error("AURA API 409: conflict")), 409);
  assert.equal(extractHttpStatus(new Error("AURA Auth 401: denied")), 401);
  assert.equal(extractHttpStatus(new Error("AURA Refresh 503: down")), 503);
  assert.equal(extractHttpStatus(new Error("HTTP 429: too many requests")), 429);
  assert.equal(extractHttpStatus(new Error("status code: 403")), 403);
  assert.equal(extractHttpStatus(new Error("status=502")), 502);
});

test("encryption failure is not retried on subsequent flushOutbox, missing peer key preserves failed status, and tombstone clears intent", async () => {
  const { createChatStore, createChatService } = loadChatModules();
  const accountStore = createInMemoryAccountStore("user-1");
  const chatStore = createChatStore();
  let encryptCalls = 0;

  const service = createChatService({
    accountStore,
    chatStore,
    currentUserId: "user-1",
    currentDeviceId: "dev-1",
    getPeerKeyBundle: async () => "peer-key-b64",
    encryptMessage: async () => {
      encryptCalls += 1;
      throw new Error("invalid key material");
    },
    sendEnvelope: async () => {
      throw new Error("unused");
    },
    syncEvents: async () => ({ events: [], latestEventSeq: 0, resyncRequired: false }),
    randomUUID: () => "enc-fail-1",
  });

  await service.sendDraft("conv-1", { text: "cannot encrypt", intent: "care" });
  assert.equal(encryptCalls, 1);
  assert.equal(chatStore.findMessage("conv-1", { clientMsgId: "enc-fail-1" }).status, "failed");

  // Subsequent flush must skip the non-retryable encryption failure
  await service.flushOutbox("conv-1");
  assert.equal(encryptCalls, 1);

  // Missing peer key must preserve existing "failed" status
  const store2 = createChatStore();
  const accountStore2 = createInMemoryAccountStore("user-1");
  const svc2 = createChatService({
    accountStore: accountStore2,
    chatStore: store2,
    currentUserId: "user-1",
    currentDeviceId: "dev-1",
    getPeerKeyBundle: async () => null,
    encryptMessage: async (input) => makeEnvelope(input),
    sendEnvelope: async () => {
      throw new Error("unused");
    },
    syncEvents: async () => ({ events: [], latestEventSeq: 0, resyncRequired: false }),
    randomUUID: () => "failed-no-key",
  });
  store2.upsertMessage({
    clientMsgId: "failed-no-key",
    conversationId: "conv-1",
    sender: "me",
    text: "hi",
    intent: "care",
    status: "failed",
    version: 1,
    tombstoned: false,
    retryCount: 1,
    createdAt: 1,
    updatedAt: 1,
  });
  store2.upsertOutboxEntry({
    clientMsgId: "failed-no-key",
    conversationId: "conv-1",
    draft: { text: "hi", clientMsgId: "failed-no-key", intent: "care" },
    status: "pending",
    retryCount: 1,
    createdAt: 1,
    updatedAt: 1,
  });
  await svc2.flushOutbox("conv-1");
  assert.equal(store2.findMessage("conv-1", { clientMsgId: "failed-no-key" }).status, "failed");

  // Tombstone clears intent both in reconcileEvents and chatStore.upsertMessage
  await svc2.reconcileEvents("conv-1", [
    makeEvent({
      eventId: "evt-tomb-1",
      messageId: "srv-tomb-1",
      clientMsgId: "failed-no-key",
      eventSeq: 1,
      eventType: "tombstone",
      version: 2,
      senderUserId: "user-1",
      deletedAt: "2026-12-27T00:01:00.000Z",
    }),
  ]);
  const tombstoned = store2.findMessage("conv-1", { clientMsgId: "failed-no-key" });
  assert.equal(tombstoned.tombstoned, true);
  assert.equal(tombstoned.text, "");
  assert.equal(tombstoned.intent, undefined);

  // Re-upserting with an intent cannot restore intent on a tombstoned message
  store2.upsertMessage({
    ...tombstoned,
    intent: "care",
    text: "should stay empty",
  });
  assert.equal(store2.findMessage("conv-1", { clientMsgId: "failed-no-key" }).intent, undefined);
});
