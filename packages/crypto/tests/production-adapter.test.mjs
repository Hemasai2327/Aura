import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AlphaEnvelopeAdapter,
  ProductionCryptoAdapter,
  assertCipherVersionAllowed,
  assertZeroPlaintextPayload,
  buildEnvelopeAssociatedData,
} from "../dist/index.js";

function bytesToB64(bytes) {
  return Buffer.from(bytes).toString("base64");
}

function b64ToBytes(b64) {
  return new Uint8Array(Buffer.from(b64, "base64"));
}

async function importAesKey(keyBytes) {
  return globalThis.crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

function deterministicBytes(seed, length) {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) {
    out[i] = (seed + i * 31) & 0xff;
  }
  return out;
}

/**
 * Test-only harness driver implementing the ProductionProtocolDriver contract.
 * Uses WebCrypto AES-256-GCM with AAD strictly to test ProductionCryptoAdapter
 * boundary invariants (metadata auth, replay, wrong key, out-of-order, vectors).
 * NOT a production E2EE protocol or Double Ratchet.
 */
function createTestHarnessDriver({
  cipherVersion = "signal-dr-v1",
  driverName = "test-harness-driver",
  isAudited = true,
  keyMap,
  fixedNonceByMessageId,
} = {}) {
  let counter = 0;

  return {
    cipherVersion,
    driverName,
    isAudited,
    async encrypt(req) {
      const pairKey = `${req.recipient.userId}:${req.recipient.deviceId}:${req.recipient.identityKeyB64}`;
      const sharedKeyBytes = keyMap.get(pairKey);
      if (!sharedKeyBytes) {
        throw new Error(`No test key registered for ${pairKey}`);
      }
      counter += 1;
      const nonce = fixedNonceByMessageId?.get(`${req.messageId}:${req.recipient.deviceId}`)
        ? b64ToBytes(fixedNonceByMessageId.get(`${req.messageId}:${req.recipient.deviceId}`))
        : globalThis.crypto.getRandomValues(new Uint8Array(12));
      const key = await importAesKey(sharedKeyBytes);
      const encrypted = new Uint8Array(
        await globalThis.crypto.subtle.encrypt(
          {
            name: "AES-GCM",
            iv: nonce,
            additionalData: b64ToBytes(req.associatedDataB64),
          },
          key,
          req.plaintext
        )
      );
      const ciphertext = encrypted.slice(0, encrypted.length - 16);
      const authTag = encrypted.slice(encrypted.length - 16);

      return {
        ciphertextB64: bytesToB64(ciphertext),
        nonceB64: bytesToB64(nonce),
        authTagB64: bytesToB64(authTag),
        keyId: `test-sig:${req.recipient.deviceId}:${counter}`,
        messageCounter: counter,
      };
    },
    async decrypt(req) {
      const pairKey = `${req.localDevice.userId}:${req.localDevice.deviceId}:${req.localDevice.identityKeyB64}`;
      const sharedKeyBytes = keyMap.get(pairKey);
      if (!sharedKeyBytes) {
        throw new Error("Wrong recipient key or unknown device");
      }
      const key = await importAesKey(sharedKeyBytes);
      const ct = b64ToBytes(req.ciphertextB64);
      const tag = b64ToBytes(req.authTagB64);
      const combined = new Uint8Array(ct.length + tag.length);
      combined.set(ct, 0);
      combined.set(tag, ct.length);

      const plaintextBuf = await globalThis.crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: b64ToBytes(req.nonceB64),
          additionalData: b64ToBytes(req.associatedDataB64),
        },
        key,
        combined
      );
      return { plaintext: new Uint8Array(plaintextBuf) };
    },
  };
}

function samplePayload(messageId = "msg-101", text = "On my way.") {
  return {
    schemaVersion: 1,
    subtype: "text",
    messageId,
    text,
    intent: { label: "reassuring", source: "user_confirmed", iconKey: "check" },
  };
}

const sender = {
  userId: "user-alice",
  deviceId: "dev-alice-1",
  identityKeyB64: bytesToB64(deterministicBytes(1, 32)),
};

const bobPhone = {
  userId: "user-bob",
  deviceId: "dev-bob-phone",
  identityKeyB64: bytesToB64(deterministicBytes(2, 32)),
  prekeyId: "opk-1",
  prekeyPublicKeyB64: bytesToB64(deterministicBytes(3, 32)),
  revoked: false,
};

const bobTablet = {
  userId: "user-bob",
  deviceId: "dev-bob-tablet",
  identityKeyB64: bytesToB64(deterministicBytes(4, 32)),
  prekeyId: "opk-2",
  prekeyPublicKeyB64: bytesToB64(deterministicBytes(5, 32)),
  revoked: false,
};

test("ProductionCryptoAdapter fails closed when no audited native driver is registered", async () => {
  const adapter = new ProductionCryptoAdapter({ mode: "production" });

  await assert.rejects(
    () => adapter.encryptForDevices("conv-1", "msg-1", sender, [bobPhone], samplePayload("msg-1")),
    /no audited native protocol driver/i
  );

  await assert.rejects(
    () =>
      adapter.decryptForDevice(
        {
          conversationId: "conv-1",
          clientMsgId: "msg-1",
          senderUserId: sender.userId,
          senderDeviceId: sender.deviceId,
          senderIdentityKeyB64: sender.identityKeyB64,
          recipientUserId: bobPhone.userId,
          recipientDeviceId: bobPhone.deviceId,
          recipientIdentityKeyB64: bobPhone.identityKeyB64,
          cipherVersion: "signal-dr-v1",
          ciphertextB64: "AAAA",
          nonceB64: "BBBB",
          authTagB64: "CCCC",
          keyId: "k1",
          createdAtClient: new Date().toISOString(),
        },
        {
          userId: bobPhone.userId,
          deviceId: bobPhone.deviceId,
          identityKeyB64: bobPhone.identityKeyB64,
          privateKeyHandle: "keystore:bob-phone",
        }
      ),
    /no audited native protocol driver/i
  );
});

test("ProductionCryptoAdapter fails closed if registered driver is unaudited", async () => {
  const keyMap = new Map([
    [`${bobPhone.userId}:${bobPhone.deviceId}:${bobPhone.identityKeyB64}`, deterministicBytes(9, 32)],
  ]);
  const unauditedDriver = createTestHarnessDriver({ isAudited: false, keyMap });
  const adapter = new ProductionCryptoAdapter({ driver: unauditedDriver, mode: "production" });

  await assert.rejects(
    () => adapter.encryptForDevices("conv-1", "msg-1", sender, [bobPhone], samplePayload("msg-1")),
    /unaudited|not audited/i
  );
});

test("assertCipherVersionAllowed rejects alpha in staging/production and prevents downgrade", () => {
  assert.doesNotThrow(() => assertCipherVersionAllowed("alpha-envelope-v1", "development"));
  assert.doesNotThrow(() => assertCipherVersionAllowed("alpha-envelope-v1", "demo"));
  assert.doesNotThrow(() => assertCipherVersionAllowed("alpha-envelope-v1", "test"));
  assert.doesNotThrow(() => assertCipherVersionAllowed("signal-dr-v1", "production"));
  assert.doesNotThrow(() => assertCipherVersionAllowed("mls-v1", "staging"));

  // Alpha forbidden in staging and production
  assert.throws(
    () => assertCipherVersionAllowed("alpha-envelope-v1", "staging"),
    /alpha-envelope-v1.*forbidden|not allowed/i
  );
  assert.throws(
    () => assertCipherVersionAllowed("alpha-envelope-v1", "production"),
    /alpha-envelope-v1.*forbidden|not allowed/i
  );

  // Silent downgrade from production cipher to alpha forbidden in ALL modes
  assert.throws(
    () =>
      assertCipherVersionAllowed("alpha-envelope-v1", "development", {
        previousCipherVersion: "signal-dr-v1",
      }),
    /downgrade/i
  );
  assert.throws(
    () =>
      assertCipherVersionAllowed("alpha-envelope-v1", "test", {
        previousCipherVersion: "mls-v1",
      }),
    /downgrade/i
  );

  // Unknown cipher version rejected
  assert.throws(() => assertCipherVersionAllowed("unknown-v0", "development"), /unsupported|unknown/i);
});

test("AlphaEnvelopeAdapter remains intact and strictly scoped to alpha cipherVersion", () => {
  const alpha = new AlphaEnvelopeAdapter();
  assert.equal(alpha.cipherVersion, "alpha-envelope-v1");
});

test("encryptForDevices produces distinct per-device envelopes and rejects revoked devices", async () => {
  const keyMap = new Map([
    [`${bobPhone.userId}:${bobPhone.deviceId}:${bobPhone.identityKeyB64}`, deterministicBytes(10, 32)],
    [
      `${bobTablet.userId}:${bobTablet.deviceId}:${bobTablet.identityKeyB64}`,
      deterministicBytes(20, 32),
    ],
  ]);
  const driver = createTestHarnessDriver({ keyMap });
  const adapter = new ProductionCryptoAdapter({ driver, mode: "production" });

  const envelopes = await adapter.encryptForDevices(
    "conv-pair-1",
    "msg-200",
    sender,
    [bobPhone, bobTablet],
    samplePayload("msg-200", "Meet at 7?")
  );

  assert.equal(envelopes.length, 2);
  assert.notEqual(envelopes[0].recipientDeviceId, envelopes[1].recipientDeviceId);
  assert.notEqual(envelopes[0].ciphertextB64, envelopes[1].ciphertextB64);
  assert.notEqual(envelopes[0].nonceB64, envelopes[1].nonceB64);

  for (const env of envelopes) {
    assert.equal(env.cipherVersion, "signal-dr-v1");
    assert.doesNotThrow(() => assertZeroPlaintextPayload(env));
  }

  // Revoked device must be rejected
  const revokedDevice = { ...bobTablet, revoked: true, revokedAt: "2026-12-26T00:00:00.000Z" };
  await assert.rejects(
    () =>
      adapter.encryptForDevices(
        "conv-pair-1",
        "msg-201",
        sender,
        [bobPhone, revokedDevice],
        samplePayload("msg-201")
      ),
    /revoked/i
  );
});

test("decryptForDevice detects tampered envelope and mismatched authenticated metadata", async () => {
  const keyMap = new Map([
    [`${bobPhone.userId}:${bobPhone.deviceId}:${bobPhone.identityKeyB64}`, deterministicBytes(30, 32)],
  ]);
  const driver = createTestHarnessDriver({ keyMap });
  const adapter = new ProductionCryptoAdapter({ driver, mode: "production" });

  const [env] = await adapter.encryptForDevices(
    "conv-tamper",
    "msg-300",
    sender,
    [bobPhone],
    samplePayload("msg-300", "Trusted payload")
  );

  const bobCtx = {
    userId: bobPhone.userId,
    deviceId: bobPhone.deviceId,
    identityKeyB64: bobPhone.identityKeyB64,
    privateKeyHandle: "keystore:bob-phone",
    expectedSenderIdentityKeys: new Map([[`${sender.userId}:${sender.deviceId}`, sender.identityKeyB64]]),
  };

  // Tampered ciphertext
  const badCt = b64ToBytes(env.ciphertextB64);
  badCt[0] ^= 0xff;
  await assert.rejects(() =>
    adapter.decryptForDevice({ ...env, ciphertextB64: bytesToB64(badCt) }, bobCtx)
  );

  // Mismatched conversationId
  await assert.rejects(() =>
    adapter.decryptForDevice({ ...env, conversationId: "conv-other" }, bobCtx)
  );

  // Mismatched messageId / clientMsgId
  await assert.rejects(() =>
    adapter.decryptForDevice({ ...env, clientMsgId: "msg-spoofed" }, bobCtx)
  );

  // Mismatched senderUserId
  await assert.rejects(() =>
    adapter.decryptForDevice({ ...env, senderUserId: "user-eve" }, bobCtx)
  );

  // Mismatched senderDeviceId
  await assert.rejects(() =>
    adapter.decryptForDevice({ ...env, senderDeviceId: "dev-eve-1" }, bobCtx)
  );
});

test("decryptForDevice rejects wrong key, replayed envelope, and changed identity key", async () => {
  const keyMap = new Map([
    [`${bobPhone.userId}:${bobPhone.deviceId}:${bobPhone.identityKeyB64}`, deterministicBytes(40, 32)],
  ]);
  const driver = createTestHarnessDriver({ keyMap });
  const adapter = new ProductionCryptoAdapter({ driver, mode: "production" });

  const [env] = await adapter.encryptForDevices(
    "conv-sec",
    "msg-400",
    sender,
    [bobPhone],
    samplePayload("msg-400", "Secret check")
  );

  const bobCtx = {
    userId: bobPhone.userId,
    deviceId: bobPhone.deviceId,
    identityKeyB64: bobPhone.identityKeyB64,
    privateKeyHandle: "keystore:bob-phone",
    expectedSenderIdentityKeys: new Map([[`${sender.userId}:${sender.deviceId}`, sender.identityKeyB64]]),
  };

  // Wrong local identity key
  await assert.rejects(
    () =>
      adapter.decryptForDevice(env, {
        ...bobCtx,
        identityKeyB64: bytesToB64(deterministicBytes(99, 32)),
      }),
    /identity key|recipient/i
  );

  // Valid decryption succeeds once
  const decrypted = await adapter.decryptForDevice(env, bobCtx);
  assert.equal(decrypted.text, "Secret check");

  // Replayed envelope is rejected
  await assert.rejects(() => adapter.decryptForDevice(env, bobCtx), /replay/i);

  // Changed recipient identity key rejected on encrypt
  const pinnedAdapter = new ProductionCryptoAdapter({
    driver,
    mode: "production",
    pinnedRecipientIdentityKeys: new Map([
      [`${bobPhone.userId}:${bobPhone.deviceId}`, bytesToB64(deterministicBytes(77, 32))],
    ]),
  });
  await assert.rejects(
    () =>
      pinnedAdapter.encryptForDevices(
        "conv-sec",
        "msg-401",
        sender,
        [bobPhone],
        samplePayload("msg-401")
      ),
    /identity key.*changed/i
  );

  // Changed sender identity key rejected on decrypt
  const [env2] = await adapter.encryptForDevices(
    "conv-sec",
    "msg-402",
    sender,
    [bobPhone],
    samplePayload("msg-402", "Second")
  );
  await assert.rejects(
    () =>
      adapter.decryptForDevice(env2, {
        ...bobCtx,
        expectedSenderIdentityKeys: new Map([
          [`${sender.userId}:${sender.deviceId}`, bytesToB64(deterministicBytes(88, 32))],
        ]),
      }),
    /identity key.*changed/i
  );
});

test("decryptForDevice supports out-of-order delivery across distinct envelopes", async () => {
  const keyMap = new Map([
    [`${bobPhone.userId}:${bobPhone.deviceId}:${bobPhone.identityKeyB64}`, deterministicBytes(50, 32)],
  ]);
  const driver = createTestHarnessDriver({ keyMap });
  const adapter = new ProductionCryptoAdapter({ driver, mode: "production" });

  const [env1] = await adapter.encryptForDevices(
    "conv-ooo",
    "msg-501",
    sender,
    [bobPhone],
    samplePayload("msg-501", "First message")
  );
  const [env2] = await adapter.encryptForDevices(
    "conv-ooo",
    "msg-502",
    sender,
    [bobPhone],
    samplePayload("msg-502", "Second message")
  );

  const bobCtx = {
    userId: bobPhone.userId,
    deviceId: bobPhone.deviceId,
    identityKeyB64: bobPhone.identityKeyB64,
    privateKeyHandle: "keystore:bob-phone",
  };

  // Deliver second envelope before first
  const dec2 = await adapter.decryptForDevice(env2, bobCtx);
  const dec1 = await adapter.decryptForDevice(env1, bobCtx);

  assert.equal(dec2.text, "Second message");
  assert.equal(dec1.text, "First message");
});

test("known-vector verification passes through the injected driver boundary", async () => {
  const fixedKey = deterministicBytes(60, 32);
  const fixedNonceB64 = bytesToB64(deterministicBytes(61, 12));
  const keyMap = new Map([
    [`${bobPhone.userId}:${bobPhone.deviceId}:${bobPhone.identityKeyB64}`, fixedKey],
  ]);
  const fixedNonceByMessageId = new Map([[`msg-vec-1:${bobPhone.deviceId}`, fixedNonceB64]]);

  const driver = createTestHarnessDriver({ keyMap, fixedNonceByMessageId });
  const adapter = new ProductionCryptoAdapter({ driver, mode: "production" });
  const payload = samplePayload("msg-vec-1", "Known vector plaintext");

  const [env] = await adapter.encryptForDevices("conv-vec", "msg-vec-1", sender, [bobPhone], payload);

  // Independently compute expected WebCrypto AES-256-GCM vector using canonical AAD
  const expectedAadB64 = buildEnvelopeAssociatedData({
    conversationId: "conv-vec",
    clientMsgId: "msg-vec-1",
    senderUserId: sender.userId,
    senderDeviceId: sender.deviceId,
    senderIdentityKeyB64: sender.identityKeyB64,
    recipientUserId: bobPhone.userId,
    recipientDeviceId: bobPhone.deviceId,
    recipientIdentityKeyB64: bobPhone.identityKeyB64,
    cipherVersion: "signal-dr-v1",
  });
  const aesKey = await importAesKey(fixedKey);
  const plaintextBytes = new TextEncoder().encode(JSON.stringify(payload));
  const expectedCombined = new Uint8Array(
    await globalThis.crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: b64ToBytes(fixedNonceB64),
        additionalData: b64ToBytes(expectedAadB64),
      },
      aesKey,
      plaintextBytes
    )
  );
  assert.equal(env.nonceB64, fixedNonceB64);
  assert.equal(env.ciphertextB64, bytesToB64(expectedCombined.slice(0, expectedCombined.length - 16)));
  assert.equal(env.authTagB64, bytesToB64(expectedCombined.slice(expectedCombined.length - 16)));

  const decrypted = await adapter.decryptForDevice(env, {
    userId: bobPhone.userId,
    deviceId: bobPhone.deviceId,
    identityKeyB64: bobPhone.identityKeyB64,
    privateKeyHandle: "keystore:bob-phone",
  });
  assert.deepEqual(decrypted, payload);
});

test("encryptForDevices pre-validates all recipients before calling driver.encrypt or pinning keys", async () => {
  let encryptCalls = 0;
  const keyMap = new Map([
    [`${bobPhone.userId}:${bobPhone.deviceId}:${bobPhone.identityKeyB64}`, deterministicBytes(11, 32)],
    [`${bobTablet.userId}:${bobTablet.deviceId}:${bobTablet.identityKeyB64}`, deterministicBytes(12, 32)],
  ]);
  const baseDriver = createTestHarnessDriver({ keyMap });
  const countingDriver = {
    ...baseDriver,
    async encrypt(req) {
      encryptCalls += 1;
      return baseDriver.encrypt(req);
    },
  };

  // Case 1: [validRecipient, revokedRecipient]
  const adapter1 = new ProductionCryptoAdapter({ driver: countingDriver, mode: "production" });
  const revokedTablet = { ...bobTablet, revoked: true, revokedAt: "2026-12-26T00:00:00.000Z" };
  await assert.rejects(
    () =>
      adapter1.encryptForDevices(
        "conv-preval-1",
        "msg-preval-1",
        sender,
        [bobPhone, revokedTablet],
        samplePayload("msg-preval-1")
      ),
    /revoked/i
  );
  assert.equal(encryptCalls, 0, "driver.encrypt must not be called when any recipient is revoked");

  // bobPhone must NOT have been pinned by the rejected call: a different key for bobPhone should succeed now.
  const rotatedBobPhone = {
    ...bobPhone,
    identityKeyB64: bytesToB64(deterministicBytes(91, 32)),
  };
  keyMap.set(
    `${rotatedBobPhone.userId}:${rotatedBobPhone.deviceId}:${rotatedBobPhone.identityKeyB64}`,
    deterministicBytes(92, 32)
  );
  const okAfterReject1 = await adapter1.encryptForDevices(
    "conv-preval-1",
    "msg-preval-1b",
    sender,
    [rotatedBobPhone],
    samplePayload("msg-preval-1b")
  );
  assert.equal(okAfterReject1.length, 1);

  // Case 2: [validRecipient, changedKeyRecipient]
  encryptCalls = 0;
  const adapter2 = new ProductionCryptoAdapter({
    driver: countingDriver,
    mode: "production",
    pinnedRecipientIdentityKeys: new Map([
      [`${bobTablet.userId}:${bobTablet.deviceId}`, bytesToB64(deterministicBytes(77, 32))],
    ]),
  });
  await assert.rejects(
    () =>
      adapter2.encryptForDevices(
        "conv-preval-2",
        "msg-preval-2",
        sender,
        [bobPhone, bobTablet],
        samplePayload("msg-preval-2")
      ),
    /identity key.*changed/i
  );
  assert.equal(encryptCalls, 0, "driver.encrypt must not be called when any recipient key changed");

  // bobPhone must NOT have been pinned by the rejected call.
  const okAfterReject2 = await adapter2.encryptForDevices(
    "conv-preval-2",
    "msg-preval-2b",
    sender,
    [rotatedBobPhone],
    samplePayload("msg-preval-2b")
  );
  assert.equal(okAfterReject2.length, 1);

  // Case 3: duplicate (userId, deviceId) with conflicting identity keys
  encryptCalls = 0;
  const adapter3 = new ProductionCryptoAdapter({ driver: countingDriver, mode: "production" });
  await assert.rejects(
    () =>
      adapter3.encryptForDevices(
        "conv-preval-3",
        "msg-preval-3",
        sender,
        [bobPhone, rotatedBobPhone],
        samplePayload("msg-preval-3")
      ),
    /identity key|conflict|duplicate/i
  );
  assert.equal(encryptCalls, 0, "driver.encrypt must not be called on conflicting duplicate recipient keys");
});
