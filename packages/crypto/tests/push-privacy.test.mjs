import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertOpaqueWakeMetadata,
  formatLockScreenNotification,
} from "../dist/index.js";

test("assertOpaqueWakeMetadata accepts strictly opaque wake metadata", () => {
  assert.doesNotThrow(() =>
    assertOpaqueWakeMetadata({
      type: "aura.wake",
      eventId: "00000000-0000-4000-8000-000000000001",
    })
  );
  assert.doesNotThrow(() =>
    assertOpaqueWakeMetadata({
      type: "aura.wake",
      eventId: "evt-123",
      conversationId: "conv-123",
    })
  );
});

test("assertOpaqueWakeMetadata rejects plaintext, intent, mood, landmark, and preview fields", () => {
  const forbiddenPayloads = [
    { type: "aura.wake", eventId: "e1", text: "hi there" },
    { type: "aura.wake", eventId: "e1", intent: "reassuring" },
    { type: "aura.wake", eventId: "e1", mood: "calm" },
    { type: "aura.wake", eventId: "e1", moodLabel: "calm" },
    { type: "aura.wake", eventId: "e1", emotion: "happy" },
    { type: "aura.wake", eventId: "e1", landmarks: [0.1, 0.2] },
    { type: "aura.wake", eventId: "e1", rawLandmarks: [0.1, 0.2] },
    { type: "aura.wake", eventId: "e1", blendshapes: { smile: 0.9 } },
    { type: "aura.wake", eventId: "e1", body: "secret body" },
    { type: "aura.wake", eventId: "e1", preview: "secret preview" },
    { type: "aura.wake", eventId: "e1", title: "Alice" },
    { type: "aura.wake", eventId: "e1", message: "hello" },
    { type: "aura.wake", eventId: "e1", nested: { preview: "hidden" } },
  ];

  for (const payload of forbiddenPayloads) {
    assert.throws(
      () => assertOpaqueWakeMetadata(payload),
      /privacy invariant|forbidden/i,
      `Expected rejection for payload ${JSON.stringify(payload)}`
    );
  }
});

test("assertOpaqueWakeMetadata rejects non-object inputs", () => {
  assert.throws(() => assertOpaqueWakeMetadata(null));
  assert.throws(() => assertOpaqueWakeMetadata("aura.wake"));
  assert.throws(() => assertOpaqueWakeMetadata([]));
});

test("formatLockScreenNotification defaults to generic New message when hidden or key unavailable", () => {
  const decrypted = {
    schemaVersion: 1,
    subtype: "text",
    messageId: "msg-1",
    text: "Sensitive message",
    intent: { label: "serious", source: "user_confirmed", iconKey: "dot" },
  };

  // Omitted 3rd arg defaults to hidden
  const defaultDisplay = formatLockScreenNotification("", decrypted);
  assert.equal(defaultDisplay.title, "AURA");
  assert.equal(defaultDisplay.body, "New message");
  assert.equal(defaultDisplay.isFallback, true);

  // Explicit hidden with sender
  const hiddenDisplay = formatLockScreenNotification("Ananya", decrypted, true);
  assert.equal(hiddenDisplay.title, "AURA");
  assert.equal(hiddenDisplay.body, "New message from Ananya");
  assert.equal(hiddenDisplay.isFallback, true);

  // Key unavailable (null decrypted) even if hideContentAndIntent=false
  const keyUnavailable = formatLockScreenNotification("", null, false);
  assert.equal(keyUnavailable.title, "AURA");
  assert.equal(keyUnavailable.body, "New message");
  assert.equal(keyUnavailable.isFallback, true);

  const keyUnavailableWithSender = formatLockScreenNotification("Ananya", null, false);
  assert.equal(keyUnavailableWithSender.title, "AURA");
  assert.equal(keyUnavailableWithSender.body, "New message from Ananya");
  assert.equal(keyUnavailableWithSender.isFallback, true);
});
