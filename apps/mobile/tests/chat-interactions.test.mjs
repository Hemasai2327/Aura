import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CLARIFY_COOLDOWN_MS,
  buildMessageDraft,
  canRequestClarification,
  declineClarificationSilently,
  recordClarificationRequest,
} from "../src/features/chat/interactions.ts";

test("CLARIFY_COOLDOWN_MS is 30 seconds and enforced per conversation", () => {
  assert.equal(CLARIFY_COOLDOWN_MS, 30_000);

  const initial = { lastRequestedAtByConversation: {} };
  assert.equal(canRequestClarification(initial, "conv-1", 1_000), true);
  assert.equal(canRequestClarification(initial, "conv-2", 1_000), true);

  const afterFirst = recordClarificationRequest(initial, "conv-1", 1_000);
  // Same conversation blocked inside 30s window
  assert.equal(canRequestClarification(afterFirst, "conv-1", 15_000), false);
  assert.equal(canRequestClarification(afterFirst, "conv-1", 30_999), false);
  // Different conversation is unaffected
  assert.equal(canRequestClarification(afterFirst, "conv-2", 15_000), true);
  // Allowed once cooldown elapses
  assert.equal(canRequestClarification(afterFirst, "conv-1", 31_000), true);
});

test("declineClarificationSilently updates local state and emits no outbound notification", () => {
  const initial = { dismissedIds: {} };
  const result = declineClarificationSilently(initial, "msg-42");

  assert.equal(result.outboundEvent, null);
  assert.equal(result.state.dismissedIds["msg-42"], true);
  // Original state is not mutated
  assert.equal(initial.dismissedIds["msg-42"], undefined);
});

test("buildMessageDraft sends plain text without forcing an intent label", () => {
  const plain = buildMessageDraft({
    messageId: "msg-1",
    text: "See you at 6",
  });

  assert.equal(plain.schemaVersion, 1);
  assert.equal(plain.subtype, "text");
  assert.equal(plain.messageId, "msg-1");
  assert.equal(plain.text, "See you at 6");
  assert.equal(plain.intent, undefined);
  assert.equal("intent" in plain, false);
});

test("buildMessageDraft includes optional user_confirmed intent and replyToMessageId when chosen", () => {
  const labeled = buildMessageDraft({
    messageId: "msg-2",
    text: "No worries at all",
    replyToMessageId: "msg-1",
    intent: "reassuring",
    iconKey: "reassuring",
  });

  assert.equal(labeled.replyToMessageId, "msg-1");
  assert.deepEqual(labeled.intent, {
    label: "reassuring",
    source: "user_confirmed",
    iconKey: "reassuring",
  });
});
