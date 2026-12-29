import assert from "node:assert/strict";
import { test } from "node:test";
import "reflect-metadata";
import { ForbiddenException } from "@nestjs/common";
import {
  parseRegisterPushTokenDTO,
  SchemaValidationError,
} from "@aura/contracts";
import { assertOpaqueWakeMetadata } from "@aura/crypto";
import { DeviceService } from "../dist/auth/device.service.js";
import {
  InMemoryRateLimitStore,
  RateLimitService,
} from "../dist/auth/rate-limit.service.js";
import { PushController } from "../dist/push/push.controller.js";
import {
  PushProviderError,
  PushService,
} from "../dist/push/push.service.js";
import { PushWorker } from "../dist/push/push-worker.js";

function createFakePrisma(initialDevices = []) {
  const devices = new Map(initialDevices.map((d) => [d.id, { ...d }]));

  return {
    devices,
    device: {
      findUnique: async ({ where }) => {
        const d = devices.get(where.id);
        if (!d) return null;
        return {
          ...d,
          user: { deletedAt: d.userDeletedAt ?? null },
        };
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const [id, d] of devices.entries()) {
          if (where.id && d.id !== where.id) continue;
          if (where.userId && d.userId !== where.userId) continue;
          if (where.revokedAt === null && d.revokedAt !== null) continue;
          if (where.pushToken !== undefined && d.pushToken !== where.pushToken) continue;
          devices.set(id, { ...d, ...data });
          count += 1;
        }
        return { count };
      },
    },
  };
}

test("parseRegisterPushTokenDTO enforces strict unknown keys and token length bounds", () => {
  const parsed = parseRegisterPushTokenDTO({
    token: "apns-device-token-0123456789abcdef",
    platform: "ios",
  });
  assert.equal(parsed.token, "apns-device-token-0123456789abcdef");
  assert.equal(parsed.platform, "ios");

  assert.throws(
    () =>
      parseRegisterPushTokenDTO({
        token: "apns-device-token-0123456789abcdef",
        extraField: "nope",
      }),
    SchemaValidationError
  );

  assert.throws(
    () => parseRegisterPushTokenDTO({ token: "too-short" }),
    SchemaValidationError
  );

  assert.throws(
    () => parseRegisterPushTokenDTO({ token: "a".repeat(513) }),
    SchemaValidationError
  );
});

test("PushController registers and removes token scoped strictly to authenticated active device", async () => {
  const prisma = createFakePrisma([
    { id: "dev-a", userId: "user-a", platform: "ios", pushToken: null, revokedAt: null },
    { id: "dev-b", userId: "user-b", platform: "android", pushToken: "existing-token-bbbbbbbbbbbb", revokedAt: null },
    { id: "dev-revoked", userId: "user-a", platform: "ios", pushToken: null, revokedAt: new Date() },
  ]);

  const devices = new DeviceService(prisma);
  const rateLimit = new RateLimitService(new InMemoryRateLimitStore());
  const push = new PushService(prisma);
  const controller = new PushController(devices, rateLimit, push);

  const principalA = { userId: "user-a", deviceId: "dev-a", sessionId: "s-1" };
  const token = "fcm-token-aaaaaaaaaaaaaaaaaaaaaaaa";

  const reg = await controller.registerToken(principalA, { token, platform: "ios" });
  assert.equal(reg.status, "registered");
  assert.equal(reg.deviceId, "dev-a");
  assert.equal(prisma.devices.get("dev-a").pushToken, token);
  // Other user's device untouched
  assert.equal(prisma.devices.get("dev-b").pushToken, "existing-token-bbbbbbbbbbbb");

  const rem = await controller.removeToken(principalA);
  assert.equal(rem.status, "removed");
  assert.equal(prisma.devices.get("dev-a").pushToken, null);
  assert.equal(prisma.devices.get("dev-b").pushToken, "existing-token-bbbbbbbbbbbb");

  // Revoked device rejected
  const revokedPrincipal = { userId: "user-a", deviceId: "dev-revoked", sessionId: "s-2" };
  await assert.rejects(
    () => controller.registerToken(revokedPrincipal, { token }),
    ForbiddenException
  );
  await assert.rejects(
    () => controller.removeToken(revokedPrincipal),
    ForbiddenException
  );
});

test("PushService.dispatchOpaqueWake sends zero plaintext/intent/mood/landmark fields", async () => {
  const prisma = createFakePrisma([
    { id: "dev-1", userId: "user-1", platform: "ios", pushToken: "push-token-1111111111111111", revokedAt: null },
  ]);

  const sent = [];
  const provider = {
    sendOpaqueWake: async (req) => {
      sent.push(req);
    },
  };

  const push = new PushService(prisma, provider);
  const result = await push.dispatchOpaqueWake("dev-1", "evt-123");

  assert.equal(result.status, "sent");
  assert.equal(result.tokenCleared, false);
  assert.equal(sent.length, 1);

  const metadata = sent[0].metadata;
  assert.doesNotThrow(() => assertOpaqueWakeMetadata(metadata));
  assert.deepEqual(Object.keys(metadata).sort(), ["eventId", "type"]);
  assert.equal(metadata.type, "aura.wake");
  assert.equal(metadata.eventId, "evt-123");
});

test("PushService.dispatchOpaqueWake skips revoked, deleted, missing, and tokenless devices", async () => {
  const prisma = createFakePrisma([
    { id: "dev-revoked", userId: "u1", platform: "ios", pushToken: "tok-1111111111111111", revokedAt: new Date() },
    { id: "dev-deleted", userId: "u2", platform: "ios", pushToken: "tok-2222222222222222", revokedAt: null, userDeletedAt: new Date() },
    { id: "dev-no-token", userId: "u3", platform: "android", pushToken: null, revokedAt: null },
  ]);

  let calls = 0;
  const provider = {
    sendOpaqueWake: async () => {
      calls += 1;
    },
  };
  const push = new PushService(prisma, provider);

  const r1 = await push.dispatchOpaqueWake("dev-revoked", "e1");
  const r2 = await push.dispatchOpaqueWake("dev-deleted", "e2");
  const r3 = await push.dispatchOpaqueWake("dev-no-token", "e3");
  const r4 = await push.dispatchOpaqueWake("dev-missing", "e4");

  assert.equal(r1.status, "skipped_revoked");
  assert.equal(r2.status, "skipped_revoked");
  assert.equal(r3.status, "skipped_no_token");
  assert.equal(r4.status, "skipped_not_found");
  assert.equal(calls, 0);
});

test("PushService clears token automatically on InvalidToken or Unregistered error", async () => {
  const prisma = createFakePrisma([
    { id: "dev-invalid", userId: "u1", platform: "ios", pushToken: "tok-invalid-1111111111", revokedAt: null },
    { id: "dev-unreg", userId: "u2", platform: "android", pushToken: "tok-unreg-222222222222", revokedAt: null },
  ]);

  const provider = {
    sendOpaqueWake: async (req) => {
      if (req.token.startsWith("tok-invalid")) {
        throw new PushProviderError("InvalidToken", "BadDeviceToken");
      }
      throw new PushProviderError("Unregistered", "Device token unregistered");
    },
  };

  const push = new PushService(prisma, provider);
  const r1 = await push.dispatchOpaqueWake("dev-invalid", "e1");
  const r2 = await push.dispatchOpaqueWake("dev-unreg", "e2");

  assert.equal(r1.status, "token_cleared");
  assert.equal(r1.tokenCleared, true);
  assert.equal(prisma.devices.get("dev-invalid").pushToken, null);

  assert.equal(r2.status, "token_cleared");
  assert.equal(r2.tokenCleared, true);
  assert.equal(prisma.devices.get("dev-unreg").pushToken, null);
});

test("PushService does NOT clear freshly rotated token T2 when stale token T1 fails", async () => {
  const prisma = createFakePrisma([
    { id: "dev-race", userId: "u1", platform: "ios", pushToken: "tok-T1-111111111111111", revokedAt: null },
  ]);

  const provider = {
    sendOpaqueWake: async (req) => {
      assert.equal(req.token, "tok-T1-111111111111111");
      // Simulate concurrent token rotation T1 -> T2 while push send for T1 is in flight.
      const device = prisma.devices.get("dev-race");
      prisma.devices.set("dev-race", { ...device, pushToken: "tok-T2-222222222222222" });
      throw new PushProviderError("InvalidToken", "BadDeviceToken");
    },
  };

  const push = new PushService(prisma, provider);
  const res = await push.dispatchOpaqueWake("dev-race", "e-race");

  assert.equal(res.status, "token_cleared");
  assert.equal(prisma.devices.get("dev-race").pushToken, "tok-T2-222222222222222");

  // Direct clearTokenForDevice call with stale token must also preserve T2.
  await push.clearTokenForDevice("dev-race", "tok-T1-111111111111111");
  assert.equal(prisma.devices.get("dev-race").pushToken, "tok-T2-222222222222222");

  // Direct clearTokenForDevice call with matching token clears T2.
  await push.clearTokenForDevice("dev-race", "tok-T2-222222222222222");
  assert.equal(prisma.devices.get("dev-race").pushToken, null);
});

test("PushWorker retries transient failures with backoff and stops on InvalidToken", async () => {
  const prisma = createFakePrisma([
    { id: "dev-transient", userId: "u1", platform: "ios", pushToken: "tok-trans-111111111111", revokedAt: null },
    { id: "dev-perm", userId: "u2", platform: "ios", pushToken: "tok-perm-2222222222222", revokedAt: null },
  ]);

  let transientCalls = 0;
  let permCalls = 0;
  const sleeps = [];

  const provider = {
    sendOpaqueWake: async (req) => {
      if (req.token.startsWith("tok-trans")) {
        transientCalls += 1;
        if (transientCalls < 3) {
          throw new PushProviderError("Transient", "Temporary outage");
        }
        return;
      }
      permCalls += 1;
      throw new PushProviderError("Unregistered", "Unregistered token");
    },
  };

  const push = new PushService(prisma, provider);
  const worker = new PushWorker(push, {
    maxAttempts: 4,
    baseBackoffMs: 100,
    maxBackoffMs: 1000,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });

  const transientResult = await worker.dispatchWithRetry("dev-transient", "evt-ok");
  assert.equal(transientResult.status, "sent");
  assert.equal(transientResult.attempts, 3);
  assert.deepEqual(sleeps, [100, 200]);

  const permResult = await worker.dispatchWithRetry("dev-perm", "evt-perm");
  assert.equal(permResult.status, "token_cleared");
  assert.equal(permResult.attempts, 1);
  assert.equal(permCalls, 1);
  assert.equal(prisma.devices.get("dev-perm").pushToken, null);
});
