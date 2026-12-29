import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import "reflect-metadata";
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { InvitesController } from "../dist/invites/invites.controller.js";
import { DeviceService } from "../dist/auth/device.service.js";
import {
  InMemoryRateLimitStore,
  RateLimitService,
} from "../dist/auth/rate-limit.service.js";

function createInMemoryPrisma() {
  const users = new Map();
  const devices = new Map();
  const inviteTokens = new Map();
  const blockedUsers = new Map();
  const conversations = new Map();
  const conversationMembers = new Map();

  const matchesInviteWhere = (row, where) => {
    if (!where) return true;
    if (where.id !== undefined && row.id !== where.id) return false;
    if (where.tokenHash !== undefined && row.tokenHash !== where.tokenHash) return false;
    if (where.redeemedAt === null && row.redeemedAt !== null) return false;
    if (where.expiresAt?.gt && !(row.expiresAt > where.expiresAt.gt)) return false;
    return true;
  };

  const api = {
    users,
    devices,
    inviteTokens,
    blockedUsers,
    conversations,
    conversationMembers,

    user: {
      findMany: async ({ where, select }) => {
        const out = [];
        for (const u of users.values()) {
          if (where?.id?.in && !where.id.in.includes(u.id)) continue;
          if (where?.deletedAt === null && u.deletedAt !== null) continue;
          if (select) {
            const row = {};
            for (const k of Object.keys(select)) {
              if (select[k]) row[k] = u[k];
            }
            out.push(row);
          } else {
            out.push({ ...u });
          }
        }
        return out;
      },
      findUnique: async ({ where }) => {
        if (where?.id) return users.get(where.id) ?? null;
        return null;
      },
    },

    device: {
      findUnique: async ({ where }) => {
        if (where?.id) return devices.get(where.id) ?? null;
        return null;
      },
      findMany: async ({ where, select, orderBy }) => {
        let out = [...devices.values()].filter((d) => {
          if (where?.userId?.in && !where.userId.in.includes(d.userId)) return false;
          if (where?.userId && typeof where.userId === "string" && d.userId !== where.userId) return false;
          if (where?.revokedAt === null && d.revokedAt !== null) return false;
          if (where?.user?.deletedAt === null) {
            const owner = users.get(d.userId);
            if (!owner || owner.deletedAt !== null) return false;
          }
          return true;
        });
        if (orderBy?.createdAt === "desc") {
          out.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        }
        if (select) {
          return out.map((d) => {
            const row = {};
            for (const k of Object.keys(select)) {
              if (select[k]) row[k] = d[k];
            }
            return row;
          });
        }
        return out;
      },
    },

    inviteToken: {
      create: async ({ data }) => {
        const row = {
          id: randomUUID(),
          tokenHash: data.tokenHash,
          inviterId: data.inviterId,
          expiresAt: data.expiresAt,
          redeemedById: null,
          redeemedAt: null,
          createdAt: new Date(),
        };
        inviteTokens.set(row.id, row);
        return { ...row };
      },
      findUnique: async ({ where }) => {
        for (const row of inviteTokens.values()) {
          if (matchesInviteWhere(row, where)) return { ...row };
        }
        return null;
      },
      update: async ({ where, data }) => {
        const row = inviteTokens.get(where.id);
        if (!row) throw new Error("Not found");
        Object.assign(row, data);
        return { ...row };
      },
      updateMany: async ({ where, data }) => {
        // Yield once to maximize concurrency interleaving in race tests
        await Promise.resolve();
        let count = 0;
        for (const row of inviteTokens.values()) {
          if (matchesInviteWhere(row, where)) {
            Object.assign(row, data);
            count += 1;
          }
        }
        return { count };
      },
    },

    blockedUser: {
      findFirst: async ({ where }) => {
        const clauses = where?.OR ?? [where];
        for (const b of blockedUsers.values()) {
          for (const clause of clauses) {
            if (!clause) continue;
            const blockerOk =
              clause.blockerId === undefined ||
              (typeof clause.blockerId === "string"
                ? b.blockerId === clause.blockerId
                : clause.blockerId?.in?.includes(b.blockerId));
            const blockedOk =
              clause.blockedId === undefined ||
              (typeof clause.blockedId === "string"
                ? b.blockedId === clause.blockedId
                : clause.blockedId?.in?.includes(b.blockedId));
            if (blockerOk && blockedOk) return { ...b };
          }
        }
        return null;
      },
    },

    conversation: {
      create: async ({ data }) => {
        const conv = {
          id: randomUUID(),
          nextSeq: 1,
          createdAt: new Date(),
        };
        conversations.set(conv.id, conv);
        if (data?.members?.create) {
          for (const m of data.members.create) {
            const member = {
              id: randomUUID(),
              conversationId: conv.id,
              userId: m.userId,
              joinedAt: new Date(),
            };
            conversationMembers.set(`${conv.id}:${m.userId}`, member);
          }
        }
        return { ...conv };
      },
      findUnique: async ({ where, include }) => {
        const conv = conversations.get(where?.id);
        if (!conv) return null;
        return hydrateConversation(conv, include);
      },
      findMany: async ({ where, include, orderBy, cursor, skip, take }) => {
        let out = [...conversations.values()].filter((conv) => {
          const members = [...conversationMembers.values()].filter(
            (m) => m.conversationId === conv.id
          );
          if (where?.AND) {
            return where.AND.every((cond) => {
              if (cond?.members?.some?.userId) {
                return members.some((m) => m.userId === cond.members.some.userId);
              }
              return true;
            });
          }
          if (where?.members?.some?.userId) {
            return members.some((m) => m.userId === where.members.some.userId);
          }
          return true;
        });

        const orders = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
        if (orders.length > 0) {
          out.sort((a, b) => {
            for (const o of orders) {
              if (o.createdAt) {
                const diff = a.createdAt.getTime() - b.createdAt.getTime();
                if (diff !== 0) return o.createdAt === "desc" ? -diff : diff;
              }
              if (o.id) {
                const diff = a.id.localeCompare(b.id);
                if (diff !== 0) return o.id === "desc" ? -diff : diff;
              }
            }
            return 0;
          });
        }

        if (cursor?.id) {
          const idx = out.findIndex((c) => c.id === cursor.id);
          if (idx === -1) return [];
          out = out.slice(idx + (skip ?? 0));
        } else if (skip) {
          out = out.slice(skip);
        }

        if (take !== undefined) {
          out = out.slice(0, take);
        }

        return out.map((c) => hydrateConversation(c, include));
      },
    },

    conversationMember: {
      findMany: async ({ where }) => {
        return [...conversationMembers.values()].filter(
          (m) => m.conversationId === where?.conversationId
        );
      },
    },

    $transaction: async (fn) => {
      const txLocks = [];
      const txApi = {
        ...api,
        conversation: {
          ...api.conversation,
          findMany: async (args) => {
            await Promise.resolve();
            return api.conversation.findMany(args);
          },
        },
        $executeRaw: async (strings, ...values) => {
          const sql = strings.join("?");
          if (sql.includes("pg_advisory_xact_lock")) {
            const key = values.join(":");
            while (advisoryLocks.has(key)) {
              await advisoryLocks.get(key);
            }
            let release;
            const p = new Promise((res) => {
              release = res;
            });
            advisoryLocks.set(key, p);
            txLocks.push(() => {
              advisoryLocks.delete(key);
              release();
            });
          }
          return 0;
        },
      };
      try {
        return await fn(txApi);
      } finally {
        for (const release of txLocks) release();
      }
    },
  };

  const advisoryLocks = new Map();

  function hydrateConversation(conv, include) {
    const out = { ...conv };
    if (include?.members) {
      const members = [...conversationMembers.values()].filter(
        (m) => m.conversationId === conv.id
      );
      out.members = members.map((m) => {
        const memberOut = { ...m };
        if (include.members?.include?.user) {
          const u = users.get(m.userId);
          if (u) {
            const sel = include.members.include.user.select;
            if (sel) {
              const userOut = {};
              for (const k of Object.keys(sel)) {
                if (sel[k]) userOut[k] = u[k];
              }
              memberOut.user = userOut;
            } else {
              memberOut.user = { ...u };
            }
          }
        }
        return memberOut;
      });
    }
    return out;
  }

  return api;
}

function seedUser(prisma, handle, opts = {}) {
  const userId = randomUUID();
  const deviceId = randomUUID();
  const user = {
    id: userId,
    handle,
    emailHash: `hash-${userId}`,
    identityProvider: "apple",
    identitySubject: `sub-${userId}`,
    ageConfirmed18Plus: true,
    homeRegion: "ap-south-1",
    createdAt: new Date(),
    deletedAt: opts.deletedAt ?? null,
  };
  const device = {
    id: deviceId,
    userId,
    platform: opts.platform ?? "ios",
    identityKey: Buffer.from(`key-${deviceId}`).toString("base64"),
    pushToken: null,
    revokedAt: null,
    createdAt: new Date(),
  };
  prisma.users.set(userId, user);
  prisma.devices.set(deviceId, device);
  return {
    user,
    device,
    principal: { userId, deviceId, sessionId: randomUUID() },
  };
}

function extractToken(inviteUrl) {
  return inviteUrl.split("/").pop();
}

test("InvitesController uses configurable INVITE_BASE_URL, hashes token, and sets 7-day expiry", async () => {
  const prev = process.env.INVITE_BASE_URL;
  process.env.INVITE_BASE_URL = "https://join.aura.example/pair/";
  try {
    const prisma = createInMemoryPrisma();
    const alice = seedUser(prisma, "alice");
    const rateLimit = new RateLimitService(new InMemoryRateLimitStore());
    const devices = new DeviceService(prisma);
    const invites = new InvitesController(prisma, devices, rateLimit);

    const created = await invites.createInvite(alice.principal);
    assert.ok(
      created.inviteUrl.startsWith("https://join.aura.example/pair/"),
      `Expected configured base URL, got ${created.inviteUrl}`
    );

    const rawToken = extractToken(created.inviteUrl);
    const expectedHash = createHash("sha256").update(rawToken).digest("hex");
    const stored = [...prisma.inviteTokens.values()][0];
    assert.equal(stored.tokenHash, expectedHash);
    assert.notEqual(stored.tokenHash, rawToken);

    const ttlMs = new Date(created.expiresAt).getTime() - Date.now();
    assert.ok(ttlMs > 6.9 * 24 * 60 * 60 * 1000 && ttlMs <= 7.01 * 24 * 60 * 60 * 1000);
  } finally {
    if (prev === undefined) delete process.env.INVITE_BASE_URL;
    else process.env.INVITE_BASE_URL = prev;
  }
});

test("two simultaneous redeemers => exactly one succeeds (no double redemption / duplicate pair)", async () => {
  const prisma = createInMemoryPrisma();
  const alice = seedUser(prisma, "alice");
  const bob = seedUser(prisma, "bob");
  const carol = seedUser(prisma, "carol");
  const rateLimit = new RateLimitService(new InMemoryRateLimitStore());
  const devices = new DeviceService(prisma);
  const invites = new InvitesController(prisma, devices, rateLimit);

  const { inviteUrl } = await invites.createInvite(alice.principal);
  const token = extractToken(inviteUrl);

  const results = await Promise.allSettled([
    invites.redeemInvite(bob.principal, token),
    invites.redeemInvite(carol.principal, token),
  ]);

  const fulfilled = results.filter((r) => r.status === "fulfilled");
  const rejected = results.filter((r) => r.status === "rejected");
  assert.equal(fulfilled.length, 1, "Exactly one redeemer must succeed");
  assert.equal(rejected.length, 1, "Second redeemer must fail");
  assert.ok(rejected[0].reason instanceof BadRequestException);
  assert.equal(prisma.conversations.size, 1, "Only one conversation must be created");
});

test("expired, reused, self, blocked, and deleted-user invite redemption are denied", async () => {
  const prisma = createInMemoryPrisma();
  const alice = seedUser(prisma, "alice");
  const bob = seedUser(prisma, "bob");
  const deleted = seedUser(prisma, "ghost", { deletedAt: new Date() });
  const rateLimit = new RateLimitService(new InMemoryRateLimitStore());
  const devices = new DeviceService(prisma);
  const invites = new InvitesController(prisma, devices, rateLimit);

  // Self redeem
  const selfInvite = await invites.createInvite(alice.principal);
  await assert.rejects(
    () => invites.redeemInvite(alice.principal, extractToken(selfInvite.inviteUrl)),
    BadRequestException
  );

  // Expired
  const expiredInvite = await invites.createInvite(alice.principal);
  const expiredToken = extractToken(expiredInvite.inviteUrl);
  const expiredHash = createHash("sha256").update(expiredToken).digest("hex");
  const expiredRow = [...prisma.inviteTokens.values()].find((r) => r.tokenHash === expiredHash);
  expiredRow.expiresAt = new Date(Date.now() - 1000);
  await assert.rejects(
    () => invites.redeemInvite(bob.principal, expiredToken),
    BadRequestException
  );

  // Blocked (bidirectional)
  const blockedInvite = await invites.createInvite(alice.principal);
  prisma.blockedUsers.set("block-1", {
    id: "block-1",
    blockerId: bob.user.id,
    blockedId: alice.user.id,
    createdAt: new Date(),
  });
  await assert.rejects(
    () => invites.redeemInvite(bob.principal, extractToken(blockedInvite.inviteUrl)),
    ForbiddenException
  );
  prisma.blockedUsers.clear();

  // Deleted inviter
  const deletedInvite = await invites.createInvite(alice.principal);
  alice.user.deletedAt = new Date();
  await assert.rejects(
    () => invites.redeemInvite(bob.principal, extractToken(deletedInvite.inviteUrl)),
    ForbiddenException
  );
  alice.user.deletedAt = null;

  // Deleted redeemer
  const deletedRedeemerInvite = await invites.createInvite(alice.principal);
  await assert.rejects(
    () => invites.redeemInvite(deleted.principal, extractToken(deletedRedeemerInvite.inviteUrl)),
    ForbiddenException
  );

  // Reused
  const goodInvite = await invites.createInvite(alice.principal);
  const goodToken = extractToken(goodInvite.inviteUrl);
  await invites.redeemInvite(bob.principal, goodToken);
  await assert.rejects(
    () => invites.redeemInvite(bob.principal, goodToken),
    BadRequestException
  );
});

test("duplicate pair redemption returns existing conversation (one-active-pair policy)", async () => {
  const prisma = createInMemoryPrisma();
  const alice = seedUser(prisma, "alice");
  const bob = seedUser(prisma, "bob");
  const rateLimit = new RateLimitService(new InMemoryRateLimitStore());
  const devices = new DeviceService(prisma);
  const invites = new InvitesController(prisma, devices, rateLimit);

  const first = await invites.createInvite(alice.principal);
  const res1 = await invites.redeemInvite(bob.principal, extractToken(first.inviteUrl));

  const second = await invites.createInvite(bob.principal);
  const res2 = await invites.redeemInvite(alice.principal, extractToken(second.inviteUrl));

  assert.equal(res1.conversationId, res2.conversationId);
  assert.equal(prisma.conversations.size, 1);
});

test("concurrent redemption of two different invites for the same pair creates one conversation", async () => {
  const prisma = createInMemoryPrisma();
  const alice = seedUser(prisma, "alice");
  const bob = seedUser(prisma, "bob");
  const rateLimit = new RateLimitService(new InMemoryRateLimitStore());
  const devices = new DeviceService(prisma);
  const invites = new InvitesController(prisma, devices, rateLimit);

  const inviteFromAlice = await invites.createInvite(alice.principal);
  const inviteFromBob = await invites.createInvite(bob.principal);

  const [res1, res2] = await Promise.all([
    invites.redeemInvite(bob.principal, extractToken(inviteFromAlice.inviteUrl)),
    invites.redeemInvite(alice.principal, extractToken(inviteFromBob.inviteUrl)),
  ]);

  assert.equal(res1.conversationId, res2.conversationId);
  assert.equal(prisma.conversations.size, 1);
});

test("ConversationsController lists, fetches, authorizes, and returns peer public device keys without revoked devices", async () => {
  const { ConversationsController } = await import(
    "../dist/conversations/conversations.controller.js"
  );

  const prisma = createInMemoryPrisma();
  const alice = seedUser(prisma, "alice");
  const bob = seedUser(prisma, "bob");
  const eve = seedUser(prisma, "eve");

  // Add a second active device and a revoked device for Bob
  const bobLaptop = {
    id: randomUUID(),
    userId: bob.user.id,
    platform: "web",
    identityKey: Buffer.from("bob-laptop-key-0001").toString("base64"),
    pushToken: null,
    revokedAt: null,
    createdAt: new Date(Date.now() + 1000),
  };
  const bobRevoked = {
    id: randomUUID(),
    userId: bob.user.id,
    platform: "android",
    identityKey: Buffer.from("bob-revoked-key-0002").toString("base64"),
    pushToken: null,
    revokedAt: new Date(),
    createdAt: new Date(Date.now() + 2000),
  };
  prisma.devices.set(bobLaptop.id, bobLaptop);
  prisma.devices.set(bobRevoked.id, bobRevoked);

  const rateLimit = new RateLimitService(new InMemoryRateLimitStore());
  const devices = new DeviceService(prisma);
  const invites = new InvitesController(prisma, devices, rateLimit);
  const convs = new ConversationsController(prisma, devices, rateLimit);

  const { inviteUrl } = await invites.createInvite(alice.principal);
  const { conversationId } = await invites.redeemInvite(bob.principal, extractToken(inviteUrl));

  // Both inviter and invitee see the same conversation
  const aliceList = await convs.listConversations(alice.principal, { limit: 20 });
  const bobList = await convs.listConversations(bob.principal, { limit: 20 });
  assert.equal(aliceList.conversations.length, 1);
  assert.equal(bobList.conversations.length, 1);
  assert.equal(aliceList.conversations[0].id, conversationId);
  assert.equal(bobList.conversations[0].id, conversationId);
  assert.equal(aliceList.nextCursor, null);

  // Only allowed display fields are returned on participants
  for (const p of aliceList.conversations[0].participants) {
    assert.deepEqual(Object.keys(p).sort(), ["handle", "joinedAt", "userId"]);
  }

  // Non-member Eve gets 403 on detail and peer-keys
  await assert.rejects(
    () => convs.getConversation(eve.principal, conversationId),
    ForbiddenException
  );
  await assert.rejects(
    () => convs.getPeerKeys(eve.principal, conversationId),
    ForbiddenException
  );

  // Non-existent conversation gets 404
  await assert.rejects(
    () => convs.getConversation(alice.principal, randomUUID()),
    NotFoundException
  );

  // Active member Alice gets Bob's active devices only (revoked excluded)
  const peerKeys = await convs.getPeerKeys(alice.principal, conversationId);
  assert.equal(peerKeys.conversationId, conversationId);
  assert.equal(peerKeys.devices.length, 2);
  assert.ok(peerKeys.devices.every((d) => d.userId === bob.user.id));
  assert.ok(peerKeys.devices.every((d) => d.deviceId !== bobRevoked.id));
  assert.equal(peerKeys.devices[0].deviceId, bobLaptop.id);

  // Blocking prevents peer-keys access
  prisma.blockedUsers.set("block-2", {
    id: "block-2",
    blockerId: bob.user.id,
    blockedId: alice.user.id,
    createdAt: new Date(),
  });
  await assert.rejects(
    () => convs.getPeerKeys(alice.principal, conversationId),
    ForbiddenException
  );
});
