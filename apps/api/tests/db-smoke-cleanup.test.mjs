import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { parseEnvelope } from "@aura/contracts";
import { cleanupSmokeFixtures, runSmokeWithClient } from "../../../scripts/e2e-smoke-runner.mjs";

function createEphemeralSmokePrisma() {
  const state = {
    users: [],
    devices: [],
    consentRecords: [],
    inviteTokens: [],
    conversations: [],
    conversationMembers: [],
    messageEnvelopes: [],
  };

  const removeMatching = (arr, pred) => {
    let count = 0;
    for (let i = arr.length - 1; i >= 0; i -= 1) {
      if (pred(arr[i])) {
        arr.splice(i, 1);
        count += 1;
      }
    }
    return { count };
  };

  const prisma = {
    state,
    user: {
      create: async ({ data }) => {
        const row = { id: `user-${state.users.length + 1}`, ...data };
        state.users.push(row);
        return row;
      },
      deleteMany: async ({ where }) =>
        removeMatching(state.users, (u) => where.id.in.includes(u.id)),
    },
    device: {
      deleteMany: async ({ where }) =>
        removeMatching(state.devices, (d) => where.userId.in.includes(d.userId)),
    },
    consentRecord: {
      deleteMany: async ({ where }) =>
        removeMatching(state.consentRecords, (c) => where.userId.in.includes(c.userId)),
    },
    inviteToken: {
      deleteMany: async ({ where }) =>
        removeMatching(state.inviteTokens, (t) => where.inviterId.in.includes(t.inviterId)),
    },
    messageEnvelope: {
      deleteMany: async ({ where }) =>
        removeMatching(
          state.messageEnvelopes,
          (m) =>
            where.OR.some(
              (cond) =>
                (cond.senderUserId?.in && cond.senderUserId.in.includes(m.senderUserId)) ||
                (cond.conversationId?.in && cond.conversationId.in.includes(m.conversationId))
            )
        ),
    },
    conversationMember: {
      deleteMany: async ({ where }) =>
        removeMatching(state.conversationMembers, (m) => where.userId.in.includes(m.userId)),
    },
    conversation: {
      deleteMany: async ({ where }) =>
        removeMatching(state.conversations, (c) => where.id.in.includes(c.id)),
    },
    $disconnect: async () => {},
  };

  return prisma;
}

test("fresh DB migrates and smoke fixtures are removed", async () => {
  // 1. Verify initial migration SQL exists and defines core tables
  const migrationPath = resolve(
    import.meta.dirname,
    "../prisma/migrations/20261219105750_init/migration.sql"
  );
  assert.equal(existsSync(migrationPath), true, "Initial Prisma migration SQL must exist");
  const migrationSql = readFileSync(migrationPath, "utf8");
  assert.match(migrationSql, /CREATE TABLE "User"/);
  assert.match(migrationSql, /CREATE TABLE "MessageEnvelope"/);

  // 2. Verify smoke fixtures are cleaned up in finally even if a step fails mid-flight
  const prisma = createEphemeralSmokePrisma();
  const failingFetch = async () => ({
    ok: false,
    status: 500,
    text: async () => "simulated failure",
    json: async () => ({}),
  });

  await assert.rejects(() =>
    runSmokeWithClient({
      prisma,
      fetchImpl: failingFetch,
      apiBase: "http://127.0.0.1:4000/v1",
      skipSocket: true,
    })
  );

  assert.equal(prisma.state.users.length, 0, "Synthetic smoke users must be removed in finally");
  assert.equal(prisma.state.conversations.length, 0, "Synthetic conversations must be removed");
  assert.equal(prisma.state.messageEnvelopes.length, 0, "Synthetic envelopes must be removed");

  // 3. Direct cleanup helper removes any orphaned fixtures
  prisma.state.users.push({ id: "smoke-u1" }, { id: "smoke-u2" });
  prisma.state.conversations.push({ id: "smoke-c1" });
  await cleanupSmokeFixtures(prisma, {
    userIds: ["smoke-u1", "smoke-u2"],
    conversationIds: ["smoke-c1"],
  });
  assert.equal(prisma.state.users.length, 0);
  assert.equal(prisma.state.conversations.length, 0);
});

test("runSmokeWithClient sends valid HS256 JWT assertions, avoids colliding user.create, and uses UUID senderDeviceId", async () => {
  const prisma = createEphemeralSmokePrisma();
  let userCreateCalls = 0;
  prisma.user.create = async () => {
    userCreateCalls += 1;
    throw new Error("prisma.user.create must not be called before POST /auth/session");
  };

  const convId = "11111111-1111-4111-8111-111111111111";
  const sentEnvelopes = [];
  const authAssertions = [];
  let sessionCount = 0;

  const mockFetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    if (url.endsWith("/health")) {
      return { ok: true, status: 200, json: async () => ({ status: "ok" }) };
    }
    if (url.endsWith("/auth/session") && method === "POST") {
      const body = JSON.parse(init.body);
      authAssertions.push(body.identityAssertion);
      sessionCount += 1;
      return {
        ok: true,
        status: 201,
        json: async () => ({
          userId: `smoke-session-user-${sessionCount}`,
          deviceId: "11111111-1111-4111-8111-111111111111",
          sessionId: `sess-${sessionCount}`,
          accessToken: `smoke_access_token_${sessionCount}_at_least_32_characters`,
          refreshToken: `smoke_refresh_token_${sessionCount}_at_least_32_characters`,
        }),
      };
    }
    if (url.endsWith("/invites") && method === "POST") {
      return {
        ok: true,
        status: 201,
        json: async () => ({ inviteUrl: "https://aura.example/invite/tok1234567890123456" }),
      };
    }
    if (url.includes("/redeem") && method === "POST") {
      return {
        ok: true,
        status: 201,
        json: async () => ({ conversationId: convId, peerUserId: "smoke-session-user-1" }),
      };
    }
    if (url.endsWith("/messages") && method === "POST") {
      const body = JSON.parse(init.body);
      if (!sentEnvelopes.some((e) => e.clientMsgId === body.clientMsgId)) {
        sentEnvelopes.push(body);
      }
      return {
        ok: true,
        status: 201,
        json: async () => ({ id: "msg-1", serverSeq: 1 }),
      };
    }
    if (url.includes("/messages/sync")) {
      return {
        ok: true,
        status: 200,
        json: async () => sentEnvelopes,
      };
    }
    if (url.endsWith("/account") && method === "DELETE") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ status: "deleted" }),
      };
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  };

  await runSmokeWithClient({
    prisma,
    fetchImpl: mockFetch,
    apiBase: "http://127.0.0.1:4000/v1",
    skipSocket: true,
  });

  assert.equal(userCreateCalls, 0, "Smoke runner must not pre-create colliding handles");
  assert.equal(authAssertions.length, 2);
  for (const assertion of authAssertions) {
    const parts = assertion.split(".");
    assert.equal(parts.length, 3, "identityAssertion must be a 3-segment JWT");
    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    assert.equal(header.alg, "HS256");
    assert.ok(payload.iss && payload.aud && payload.sub && payload.iat && payload.exp);
  }

  assert.equal(sentEnvelopes.length, 1);
  const parsed = parseEnvelope(sentEnvelopes[0]);
  assert.match(
    parsed.senderDeviceId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  );
});
