import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { getClientConfig } from "../src/config/env.ts";

const MOBILE_ROOT = resolve(import.meta.dirname, "..");

function loadAuraApiClient(options = {}) {
  const source = readFileSync(resolve(MOBILE_ROOT, "src/api/client.ts"), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });

  const mod = { exports: {} };
  const localRequire = createRequire(import.meta.url);
  const customRequire = (id) => {
    if (id === "../config/env") {
      return { getClientConfig };
    }
    if (id === "../storage/localDb") {
      return {
        enqueueOutboxEnvelope: async () => {},
        listOutboxEnvelopes: options.listOutboxEnvelopes ?? (async () => []),
        removeOutboxEnvelope: options.removeOutboxEnvelope ?? (async () => {}),
      };
    }
    if (id === "@aura/crypto") {
      return {
        AlphaEnvelopeAdapter:
          options.AlphaEnvelopeAdapter ?? class {},
      };
    }
    return localRequire(id);
  };

  const fn = new Function("exports", "require", "module", outputText);
  fn(mod.exports, customRequire, mod);
  return mod.exports.AuraApiClient;
}

test("AuraApiClient.createSession enforces demo-mode guard", async () => {
  const AuraApiClient = loadAuraApiClient();
  const prevDemo = process.env.EXPO_PUBLIC_DEMO_MODE;
  const payload = {
    identityAssertion: "fake.assertion.token",
    handle: "alice_18",
    platform: "ios",
    identityKey: "MTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTI=",
    ageConfirmed18Plus: true,
    termsAccepted: true,
    privacyAccepted: true,
    termsVersion: "v1.0",
    privacyVersion: "v1.0",
  };

  try {
    process.env.EXPO_PUBLIC_DEMO_MODE = "true";
    await assert.rejects(
      () => AuraApiClient.createSession("https://api.aura.example/v1", payload),
      /demo/i
    );

    process.env.EXPO_PUBLIC_DEMO_MODE = "false";
    await assert.rejects(
      () => AuraApiClient.createSession("offline://demo", payload),
      /demo/i
    );
  } finally {
    if (prevDemo === undefined) {
      delete process.env.EXPO_PUBLIC_DEMO_MODE;
    } else {
      process.env.EXPO_PUBLIC_DEMO_MODE = prevDemo;
    }
  }
});

test("AuraApiClient.syncAndDecrypt consumes MessageSyncResponse and skips tombstone events", async () => {
  const decryptedCalls = [];
  class FakeCrypto {
    async decryptMessageEnvelope(env) {
      decryptedCalls.push(env.clientMsgId);
      return {
        schemaVersion: 1,
        subtype: "text",
        messageId: env.clientMsgId,
        text: Buffer.from(env.ciphertextB64, "base64").toString("utf8"),
      };
    }
  }
  const AuraApiClient = loadAuraApiClient({ AlphaEnvelopeAdapter: FakeCrypto });
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.match(String(url), /\/messages\/sync\?conversationId=conv-1&afterSeq=2/);
    return new Response(
      JSON.stringify({
        events: [
          {
            eventId: "evt-3",
            conversationId: "conv-1",
            messageId: "msg-3",
            clientMsgId: "client-3",
            eventSeq: 3,
            eventType: "create",
            version: 1,
            senderUserId: "peer-1",
            senderDeviceId: "dev-2",
            cipherVersion: "alpha-envelope-v1",
            ciphertextB64: Buffer.from("hello").toString("base64"),
            nonceB64: "AAAAAAAAAAAAAAAA",
            authTagB64: "AAAAAAAAAAAAAAAAAAAAAA==",
            keyId: "key-1",
            deletedAt: null,
            createdAt: "2026-12-27T00:00:00.000Z",
          },
          {
            eventId: "evt-4",
            conversationId: "conv-1",
            messageId: "msg-3",
            clientMsgId: "client-3",
            eventSeq: 4,
            eventType: "tombstone",
            version: 2,
            senderUserId: "peer-1",
            senderDeviceId: "dev-2",
            cipherVersion: "alpha-envelope-v1",
            ciphertextB64: "",
            nonceB64: "",
            authTagB64: "",
            keyId: "key-1",
            deletedAt: "2026-12-27T00:01:00.000Z",
            createdAt: "2026-12-27T00:01:00.000Z",
          },
        ],
        latestEventSeq: 4,
        resyncRequired: false,
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };

  try {
    const client = new AuraApiClient(
      "dev-1",
      "a".repeat(40),
      "https://api.aura.example/v1"
    );
    const out = await client.syncAndDecrypt("conv-1", 2, "local-priv-key");
    assert.deepEqual(decryptedCalls, ["client-3"]);
    assert.equal(out.length, 1);
    assert.equal(out[0].envelope.id, "msg-3");
    assert.equal(out[0].envelope.serverSeq, 3);
    assert.equal(out[0].decrypted.text, "hello");
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("AuraApiClient.flushOutbox skips malformed or pendingDraft entries without transmitting plaintext", async () => {
  const postedBodies = [];
  const removed = [];
  const validEnvelope = {
    conversationId: "conv-1",
    clientMsgId: "enc-1",
    senderDeviceId: "dev-1",
    cipherVersion: "alpha-envelope-v1",
    ciphertextB64: "Y3Qx",
    nonceB64: "bm9uY2Ux",
    authTagB64: "dGFnMQ==",
    keyId: "key-1",
    createdAtClient: "2026-12-27T00:00:00.000Z",
  };
  const AuraApiClient = loadAuraApiClient({
    listOutboxEnvelopes: async () => [
      {
        clientMsgId: "draft-1",
        envelopeJson: JSON.stringify({
          pendingDraft: true,
          clientMsgId: "draft-1",
          conversationId: "conv-1",
          draft: { text: "plaintext secret" },
        }),
      },
      { clientMsgId: "bad-json", envelopeJson: "{not-json" },
      { clientMsgId: "enc-1", envelopeJson: JSON.stringify(validEnvelope) },
    ],
    removeOutboxEnvelope: async (id) => {
      removed.push(id);
    },
  });

  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    postedBodies.push(String(init?.body ?? ""));
    return new Response(JSON.stringify({ id: "srv-1", ...validEnvelope }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const client = new AuraApiClient(
      "dev-1",
      "a".repeat(40),
      "https://api.aura.example/v1"
    );
    const flushed = await client.flushOutbox();
    assert.equal(flushed, 1);
    assert.equal(postedBodies.length, 1);
    assert.equal(postedBodies[0].includes("plaintext secret"), false);
    assert.deepEqual(removed, ["enc-1"]);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("AuraApiClient.sendEnvelope maps ServerMessageEnvelope to MessageAck and forwards AbortSignal", async () => {
  const AuraApiClient = loadAuraApiClient();
  const prevFetch = globalThis.fetch;
  let capturedSignal;
  const controller = new AbortController();

  const envelope = {
    conversationId: "conv-1",
    clientMsgId: "cli-1",
    senderDeviceId: "dev-1",
    cipherVersion: "alpha-envelope-v1",
    ciphertextB64: "Y3Qx",
    nonceB64: "bm9uY2Ux",
    authTagB64: "dGFnMQ==",
    keyId: "key-1",
    createdAtClient: "2026-12-30T00:00:00.000Z",
  };

  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /\/messages$/);
    assert.equal(init?.method, "POST");
    capturedSignal = init?.signal;
    return new Response(
      JSON.stringify({
        id: "srv-9",
        conversationId: "conv-1",
        clientMsgId: "cli-1",
        serverSeq: 7,
        createdAt: "2026-12-30T00:00:01.000Z",
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };

  try {
    const client = new AuraApiClient(
      "dev-1",
      "a".repeat(40),
      "https://api.aura.example/v1"
    );
    const ack = await client.sendEnvelope(envelope, { signal: controller.signal });
    assert.equal(capturedSignal, controller.signal);
    assert.deepEqual(ack, {
      messageId: "srv-9",
      clientMsgId: "cli-1",
      eventSeq: 7,
      serverSeq: 7,
      acceptedAt: "2026-12-30T00:00:01.000Z",
    });

    globalThis.fetch = async () => new Response("rate limited", { status: 429 });
    await assert.rejects(() => client.sendEnvelope(envelope), /AURA API 429/);
  } finally {
    globalThis.fetch = prevFetch;
  }
});
