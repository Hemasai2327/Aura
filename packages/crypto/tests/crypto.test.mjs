import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AlphaEnvelopeAdapter,
  assertOpaquePushPayload,
  assertZeroPlaintextPayload,
  formatLockScreenNotification,
  generateAlphaDeviceKeypair,
  shouldRotateMoodSenderKey,
} from "../dist/index.js";

test("AlphaEnvelopeAdapter encrypts and decrypts a sender-confirmed intent payload", async () => {
  const adapter = new AlphaEnvelopeAdapter();
  const recipientKeys = await generateAlphaDeviceKeypair();

  const payload = {
    schemaVersion: 1,
    subtype: "text",
    messageId: "msg-1",
    text: "Okay.",
    intent: { label: "agreeing", source: "user_confirmed", iconKey: "check" },
  };

  const envelope = await adapter.encryptMessageEnvelope(
    "conv-1",
    "client-uuid-1",
    "device-1",
    recipientKeys.publicKeyB64,
    payload
  );

  // Server never sees plaintext
  assert.doesNotThrow(() => assertZeroPlaintextPayload(envelope));

  const decrypted = await adapter.decryptMessageEnvelope(envelope, recipientKeys.privateKeyB64);
  assert.equal(decrypted.text, "Okay.");
  assert.equal(decrypted.intent?.label, "agreeing");

  const lockNormal = formatLockScreenNotification("Ananya", decrypted, false);
  assert.equal(lockNormal.title, "Ananya • Agreeing");
  assert.equal(lockNormal.body, "Okay.");

  const lockFallback = formatLockScreenNotification("Ananya", decrypted, true);
  assert.equal(lockFallback.body, "New message from Ananya");
});

test("assertOpaquePushPayload rejects plaintext fields", () => {
  assert.throws(() =>
    assertOpaquePushPayload({
      type: "aura.message.wake",
      senderUserId: "u1",
      senderDisplayName: "Ananya",
      cipherVersion: "alpha-envelope-v1",
      ciphertextB64: "abc",
      nonceB64: "def",
      authTagB64: "ghi",
      keyId: "k1",
      text: "secret",
    })
  );
});

test("shouldRotateMoodSenderKey rotates only when a contact is removed", () => {
  assert.equal(shouldRotateMoodSenderKey(["u1", "u2"], ["u1", "u2", "u3"]), false);
  assert.equal(shouldRotateMoodSenderKey(["u1", "u2"], ["u1"]), true);
});

