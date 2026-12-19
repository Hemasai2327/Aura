import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "../apps/api/node_modules/@prisma/client/index.js";
import {
  AlphaEnvelopeAdapter,
  formatLockScreenNotification,
  generateAlphaDeviceKeypair,
} from "../packages/crypto/dist/index.js";

const API_BASE = process.env.AURA_API_URL ?? "http://localhost:4000/v1";

async function api(path, userId, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      "content-type": "application/json",
      "x-aura-user-id": userId,
      ...(options.headers ?? {}),
    },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} on ${path}: ${await res.text()}`);
  }
  return res.json();
}

async function main() {
  const prisma = new PrismaClient();
  const suffix = randomUUID().slice(0, 8);
  const ananya = await prisma.user.create({
    data: {
      handle: `ananya_${suffix}`,
      emailHash: `hash_a_${suffix}`,
      ageConfirmed18Plus: true,
    },
  });
  const hemasai = await prisma.user.create({
    data: {
      handle: `hemasai_${suffix}`,
      emailHash: `hash_h_${suffix}`,
      ageConfirmed18Plus: true,
    },
  });

  try {
    const health = await api("/health", ananya.id);
    assert.equal(health.status, "ok");

    // 1. Invite flow
    const { inviteUrl } = await api("/invites", ananya.id, { method: "POST" });
    const token = inviteUrl.split("/").pop();
    const { conversationId } = await api(`/invites/${token}/redeem`, hemasai.id, {
      method: "POST",
    });

    // 2. Client-side E2EE encrypt + idempotent send
    const ananyaKeys = await generateAlphaDeviceKeypair();
    const adapter = new AlphaEnvelopeAdapter();
    const clientMsgId = randomUUID();
    const envelope = await adapter.encryptMessageEnvelope(
      conversationId,
      clientMsgId,
      "dev-hemasai",
      ananyaKeys.publicKeyB64,
      {
        schemaVersion: 1,
        subtype: "text",
        messageId: clientMsgId,
        text: "A little busy.",
        intent: { label: "reassuring", source: "user_confirmed", iconKey: "pulse" },
      }
    );

    const sent1 = await api("/messages", hemasai.id, {
      method: "POST",
      body: JSON.stringify(envelope),
    });
    const sent2 = await api("/messages", hemasai.id, {
      method: "POST",
      body: JSON.stringify(envelope),
    });
    assert.equal(sent1.id, sent2.id);
    assert.equal(sent1.serverSeq, 1);

    // 3. Sync & decrypt on recipient
    const synced = await api(`/messages/sync?conversationId=${conversationId}&afterSeq=0`, ananya.id);
    assert.equal(synced.length, 1);
    const decrypted = await adapter.decryptMessageEnvelope(synced[0], ananyaKeys.privateKeyB64);
    assert.equal(decrypted.text, "A little busy.");
    assert.equal(decrypted.intent?.label, "reassuring");

    const lockDisplay = formatLockScreenNotification("Hemasai", decrypted, false);
    assert.equal(lockDisplay.title, "Hemasai • Reassuring");
    assert.equal(lockDisplay.body, "A little busy.");

    // 4. Account deletion cleanup
    const delA = await api("/account", ananya.id, { method: "DELETE" });
    const delH = await api("/account", hemasai.id, { method: "DELETE" });
    assert.equal(delA.status, "deleted");
    assert.equal(delH.status, "deleted");

    console.log("E2E smoke test passed:", {
      conversationId,
      serverSeq: sent1.serverSeq,
      lockTitle: lockDisplay.title,
      lockBody: lockDisplay.body,
    });
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

