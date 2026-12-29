import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { io } from "socket.io-client";
import {
  AlphaEnvelopeAdapter,
  formatLockScreenNotification,
  generateAlphaDeviceKeypair,
} from "../packages/crypto/dist/index.js";

async function apiRequest(fetchImpl, apiBase, path, accessToken, expectedStatus, options = {}) {
  const res = await fetchImpl(`${apiBase}${path}`, {
    ...options,
    headers: {
      "content-type": "application/json",
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      ...(options.headers ?? {}),
    },
  });
  assert.equal(
    res.status,
    expectedStatus,
    `Expected HTTP ${expectedStatus} on ${options.method ?? "GET"} ${path}, got ${res.status}`
  );
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} on ${path}: ${await res.text()}`);
  }
  return res.json();
}

export async function cleanupSmokeFixtures(prisma, { userIds = [], conversationIds = [] }) {
  const errors = [];
  const runCleanup = async (label, fn) => {
    try {
      await fn();
    } catch (err) {
      errors.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  if (userIds.length > 0 || conversationIds.length > 0) {
    await runCleanup("messageEnvelope", () =>
      prisma.messageEnvelope.deleteMany({
        where: {
          OR: [
            ...(userIds.length > 0 ? [{ senderUserId: { in: userIds } }] : []),
            ...(conversationIds.length > 0 ? [{ conversationId: { in: conversationIds } }] : []),
          ],
        },
      })
    );
  }
  if (userIds.length > 0) {
    await runCleanup("conversationMember", () =>
      prisma.conversationMember.deleteMany({ where: { userId: { in: userIds } } })
    );
    await runCleanup("inviteToken", () =>
      prisma.inviteToken.deleteMany({ where: { inviterId: { in: userIds } } })
    );
    await runCleanup("consentRecord", () =>
      prisma.consentRecord.deleteMany({ where: { userId: { in: userIds } } })
    );
    await runCleanup("device", () =>
      prisma.device.deleteMany({ where: { userId: { in: userIds } } })
    );
  }
  if (conversationIds.length > 0) {
    await runCleanup("conversation", () =>
      prisma.conversation.deleteMany({ where: { id: { in: conversationIds } } })
    );
  }
  if (userIds.length > 0) {
    await runCleanup("user", () =>
      prisma.user.deleteMany({ where: { id: { in: userIds } } })
    );
  }

  if (errors.length > 0) {
    throw new Error(`Smoke fixture cleanup errors: ${errors.join("; ")}`);
  }
}

async function verifySocketDelivery(wsUrl, accessToken, conversationId) {
  return new Promise((resolve, reject) => {
    const socket = io(wsUrl, {
      auth: { accessToken },
      transports: ["websocket"],
      timeout: 5000,
    });
    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error("Socket.IO join timed out"));
    }, 5000);

    socket.on("connect_error", (err) => {
      clearTimeout(timer);
      socket.disconnect();
      reject(err);
    });

    socket.on("connect", () => {
      socket.emit("conversation.join", { conversationId }, (ack) => {
        clearTimeout(timer);
        socket.disconnect();
        if (ack?.joined !== conversationId) {
          reject(new Error(`Unexpected socket join ack: ${JSON.stringify(ack)}`));
          return;
        }
        resolve(ack);
      });
    });
  });
}

function mintSmokeAssertion(subject, env = process.env) {
  const issuer = env.AURA_OIDC_ISSUER?.trim() || "https://local.aura.test";
  const audience = env.AURA_OIDC_AUDIENCE?.trim() || "aura-api";
  const secret =
    env.AURA_FAKE_IDENTITY_SECRET?.trim() ||
    env.JWT_ACCESS_SECRET?.trim() ||
    "local_test_only_identity_verifier_secret_32ch";
  const nowSec = Math.floor(Date.now() / 1000);
  const header = Buffer.from(
    JSON.stringify({ alg: "HS256", typ: "JWT", kid: "local-test" }),
    "utf8"
  ).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: issuer,
      aud: audience,
      sub: subject,
      iat: nowSec - 1,
      exp: nowSec + 300,
    }),
    "utf8"
  ).toString("base64url");
  const sig = createHmac("sha256", secret)
    .update(`${header}.${payload}`)
    .digest("base64url");
  return `${header}.${payload}.${sig}`;
}

export async function runSmokeWithClient({
  prisma,
  fetchImpl = fetch,
  apiBase = process.env.AURA_API_URL ?? "http://localhost:4000/v1",
  skipSocket = false,
}) {
  const suffix = randomUUID().slice(0, 8);
  const createdUserIds = [];
  const createdConversationIds = [];

  try {
    const health = await apiRequest(fetchImpl, apiBase, "/health", null, 200);
    assert.equal(health.status, "ok");

    const peerKeys = await generateAlphaDeviceKeypair();
    const smokeSessionA = await apiRequest(fetchImpl, apiBase, "/auth/session", null, 201, {
      method: "POST",
      body: JSON.stringify({
        identityAssertion: mintSmokeAssertion(`smoke-sub-a-${suffix}`),
        handle: `smoke_a_${suffix}`,
        platform: "android",
        identityKey: peerKeys.publicKeyB64,
        ageConfirmed18Plus: true,
        termsAccepted: true,
        privacyAccepted: true,
        termsVersion: "v1.0",
        privacyVersion: "v1.0",
      }),
    });
    if (smokeSessionA.userId) createdUserIds.push(smokeSessionA.userId);

    const smokeSessionB = await apiRequest(fetchImpl, apiBase, "/auth/session", null, 201, {
      method: "POST",
      body: JSON.stringify({
        identityAssertion: mintSmokeAssertion(`smoke-sub-b-${suffix}`),
        handle: `smoke_b_${suffix}`,
        platform: "android",
        identityKey: peerKeys.publicKeyB64,
        ageConfirmed18Plus: true,
        termsAccepted: true,
        privacyAccepted: true,
        termsVersion: "v1.0",
        privacyVersion: "v1.0",
      }),
    });
    if (smokeSessionB.userId) createdUserIds.push(smokeSessionB.userId);

    // 1. Invite flow
    const { inviteUrl } = await apiRequest(
      fetchImpl,
      apiBase,
      "/invites",
      smokeSessionA.accessToken,
      201,
      { method: "POST" }
    );
    const token = inviteUrl.split("/").pop();
    const { conversationId } = await apiRequest(
      fetchImpl,
      apiBase,
      `/invites/${token}/redeem`,
      smokeSessionB.accessToken,
      201,
      { method: "POST" }
    );
    createdConversationIds.push(conversationId);

    // 2. Socket join verification (if enabled)
    if (!skipSocket) {
      const wsUrl = apiBase.replace(/\/v1\/?$/, "");
      await verifySocketDelivery(wsUrl, smokeSessionA.accessToken, conversationId);
    }

    // 3. Client-side envelope encrypt + idempotent send
    const adapter = new AlphaEnvelopeAdapter();
    const clientMsgId = randomUUID();
    const senderDeviceId = smokeSessionB.deviceId ?? randomUUID();
    const envelope = await adapter.encryptMessageEnvelope(
      conversationId,
      clientMsgId,
      senderDeviceId,
      peerKeys.publicKeyB64,
      {
        schemaVersion: 1,
        subtype: "text",
        messageId: clientMsgId,
        text: "Synthetic smoke check.",
        intent: { label: "reassuring", source: "user_confirmed", iconKey: "pulse" },
      }
    );

    const sent1 = await apiRequest(fetchImpl, apiBase, "/messages", smokeSessionB.accessToken, 201, {
      method: "POST",
      body: JSON.stringify(envelope),
    });
    const sent2 = await apiRequest(fetchImpl, apiBase, "/messages", smokeSessionB.accessToken, 201, {
      method: "POST",
      body: JSON.stringify(envelope),
    });
    assert.equal(sent1.id, sent2.id);
    assert.equal(sent1.serverSeq, 1);

    // 4. Sync & decrypt on recipient
    const synced = await apiRequest(
      fetchImpl,
      apiBase,
      `/messages/sync?conversationId=${conversationId}&afterSeq=0`,
      smokeSessionA.accessToken,
      200
    );
    const syncedEvents = Array.isArray(synced) ? synced : synced.events;
    assert.equal(syncedEvents.length, 1);
    const decrypted = await adapter.decryptMessageEnvelope(syncedEvents[0], peerKeys.privateKeyB64);
    assert.equal(decrypted.text, "Synthetic smoke check.");
    assert.equal(decrypted.intent?.label, "reassuring");

    const lockDisplay = formatLockScreenNotification("SmokePeer", decrypted, false);
    assert.equal(lockDisplay.title, "SmokePeer • Reassuring");
    assert.equal(lockDisplay.body, "Synthetic smoke check.");

    // 5. Account deletion via API
    const delA = await apiRequest(fetchImpl, apiBase, "/account", smokeSessionA.accessToken, 200, {
      method: "DELETE",
    });
    const delB = await apiRequest(fetchImpl, apiBase, "/account", smokeSessionB.accessToken, 200, {
      method: "DELETE",
    });
    assert.equal(delA.status, "deleted");
    assert.equal(delB.status, "deleted");

    return {
      conversationId,
      serverSeq: sent1.serverSeq,
      lockTitle: lockDisplay.title,
    };
  } finally {
    await cleanupSmokeFixtures(prisma, {
      userIds: createdUserIds,
      conversationIds: createdConversationIds,
    });
    await prisma.$disconnect();
  }
}
