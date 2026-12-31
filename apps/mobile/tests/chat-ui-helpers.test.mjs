import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";

const MOBILE_ROOT = resolve(import.meta.dirname, "..");

function loadChatUiHelpers() {
  const source = readFileSync(
    resolve(MOBILE_ROOT, "src/features/chat/chat-ui-helpers.ts"),
    "utf8"
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const mod = { exports: {} };
  const fn = new Function("exports", "require", "module", outputText);
  fn(mod.exports, () => ({}), mod);
  return mod.exports;
}

test("formatMessageStatusLabel renders readable labels and receipt ticks", () => {
  const { formatMessageStatusLabel } = loadChatUiHelpers();
  assert.equal(formatMessageStatusLabel("pending"), "Queued");
  assert.equal(formatMessageStatusLabel("encrypting"), "Encrypting…");
  assert.equal(formatMessageStatusLabel("sending"), "Sending…");
  assert.equal(formatMessageStatusLabel("sent"), "✓ Sent");
  assert.equal(formatMessageStatusLabel("delivered"), "✓✓ Delivered");
  assert.equal(formatMessageStatusLabel("read"), "✓✓ Read");
  assert.equal(formatMessageStatusLabel("failed"), "Failed");
});

test("localMessageToUi maps tombstones, edits, replies, and sender status correctly", () => {
  const { localMessageToUi } = loadChatUiHelpers();

  const own = localMessageToUi({
    clientMsgId: "c-1",
    serverId: "s-1",
    conversationId: "conv-1",
    sender: "me",
    text: "Updated hello",
    intent: "calm",
    replyToMessageId: "s-0",
    status: "read",
    version: 2,
    tombstoned: false,
    retryCount: 0,
    createdAt: 1000,
    updatedAt: 2000,
  });
  assert.equal(own.id, "s-1");
  assert.equal(own.clientMsgId, "c-1");
  assert.equal(own.edited, true);
  assert.equal(own.status, "read");
  assert.equal(own.replyToMessageId, "s-0");
  assert.equal(own.intent, "calm");

  const deleted = localMessageToUi({
    clientMsgId: "c-2",
    serverId: "s-2",
    conversationId: "conv-1",
    sender: "peer",
    text: "secret",
    intent: "joking",
    status: "delivered",
    version: 3,
    tombstoned: true,
    retryCount: 0,
    createdAt: 1000,
    updatedAt: 3000,
  });
  assert.equal(deleted.text, "Message deleted");
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.intent, undefined);
  assert.equal(deleted.edited, undefined);
  assert.equal(deleted.status, undefined);
});

test("countPendingOrFailedMessages counts only active own queued/failed messages", () => {
  const { canRetryMessageStatus, countPendingOrFailedMessages } = loadChatUiHelpers();
  assert.equal(canRetryMessageStatus("pending"), true);
  assert.equal(canRetryMessageStatus("failed"), true);
  assert.equal(canRetryMessageStatus("sent"), false);
  assert.equal(canRetryMessageStatus("read"), false);

  const count = countPendingOrFailedMessages([
    { sender: "me", status: "pending", tombstoned: false },
    { sender: "me", status: "failed", tombstoned: false },
    { sender: "me", status: "failed", tombstoned: true },
    { sender: "me", status: "sent", tombstoned: false },
    { sender: "peer", status: "pending", tombstoned: false },
  ]);
  assert.equal(count, 2);
});
