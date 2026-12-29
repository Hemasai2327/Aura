import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";

const MOBILE_ROOT = resolve(import.meta.dirname, "..");

function transpileAndLoad(relPath, customImports = {}) {
  const fullPath = resolve(MOBILE_ROOT, relPath);
  const source = readFileSync(fullPath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });

  const mod = { exports: {} };
  const localRequire = createRequire(import.meta.url);
  const customRequire = (id) => {
    if (Object.prototype.hasOwnProperty.call(customImports, id)) {
      return customImports[id];
    }
    return localRequire(id);
  };

  const fn = new Function("exports", "require", "module", outputText);
  fn(mod.exports, customRequire, mod);
  return mod.exports;
}

function createFakeSecureStore({ available = true, failSet = false } = {}) {
  const data = new Map();
  return {
    data,
    module: {
      isAvailableAsync: async () => available,
      getItemAsync: async (key) => (data.has(key) ? data.get(key) : null),
      setItemAsync: async (key, value) => {
        if (failSet) {
          throw new Error("Simulated keystore write failure");
        }
        data.set(key, String(value));
      },
      deleteItemAsync: async (key) => {
        data.delete(key);
      },
    },
  };
}

function createFakeSqlite() {
  const databases = new Map();
  const deleted = [];

  function getOrCreateDb(name) {
    if (!databases.has(name)) {
      databases.set(name, {
        name,
        messages: new Map(),
        suppressions: new Map(),
        outbox: new Map(),
      });
    }
    return databases.get(name);
  }

  return {
    databases,
    deleted,
    module: {
      openDatabaseAsync: async (name) => {
        const state = getOrCreateDb(name);
        return {
          execAsync: async () => {},
          runAsync: async (sql, params = []) => {
            if (sql.includes("INSERT OR REPLACE INTO local_messages")) {
              const [id, conversation_id, sender, text, intent, created_at] = params;
              state.messages.set(id, { id, conversation_id, sender, text, intent, created_at });
            } else if (sql.includes("DELETE FROM local_messages")) {
              state.messages.clear();
            } else if (sql.includes("INSERT INTO assist_suppressions")) {
              const [contact_id, normalized_phrase] = params;
              const key = `${contact_id}::${normalized_phrase}`;
              const cur = state.suppressions.get(key) ?? 0;
              state.suppressions.set(key, cur + 1);
            } else if (sql.includes("DELETE FROM assist_suppressions")) {
              state.suppressions.clear();
            } else if (sql.includes("INSERT OR REPLACE INTO outbox_queue")) {
              const [client_msg_id, conversation_id, envelope_json, created_at] = params;
              state.outbox.set(client_msg_id, {
                client_msg_id,
                conversation_id,
                envelope_json,
                created_at,
              });
            } else if (sql.includes("DELETE FROM outbox_queue WHERE client_msg_id = ?")) {
              state.outbox.delete(params[0]);
            } else if (sql.includes("DELETE FROM outbox_queue")) {
              state.outbox.clear();
            }
          },
          getAllAsync: async (sql, params = []) => {
            if (sql.includes("FROM local_messages")) {
              const convId = params[0];
              return [...state.messages.values()]
                .filter((m) => m.conversation_id === convId)
                .sort((a, b) => a.created_at - b.created_at);
            }
            if (sql.includes("FROM assist_suppressions")) {
              return [...state.suppressions.entries()].map(([k, dismissals]) => {
                const [contact_id, normalized_phrase] = k.split("::");
                return { contact_id, normalized_phrase, dismissals };
              });
            }
            if (sql.includes("FROM outbox_queue")) {
              return [...state.outbox.values()].sort((a, b) => a.created_at - b.created_at);
            }
            return [];
          },
          closeAsync: async () => {},
        };
      },
      deleteDatabaseAsync: async (name) => {
        deleted.push(name);
        databases.delete(name);
      },
    },
  };
}

function createFakeLocalStorage() {
  const store = new Map();
  return {
    store,
    api: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => {
        store.set(k, String(v));
      },
      removeItem: (k) => {
        store.delete(k);
      },
      clear: () => store.clear(),
    },
  };
}

const ALICE_SESSION = {
  userId: "user-alice",
  deviceId: "dev-alice-1",
  sessionId: "sess-alice-1",
  handle: "alice",
  publicKeyB64: "alice-pub-b64",
};

const ALICE_TOKENS = {
  accessToken: "alice-access-token-1234567890-abcdef",
  refreshToken: "alice-refresh-token-1234567890-abcdef",
  accessExpiresAt: "2030-01-01T00:00:00.000Z",
  refreshExpiresAt: "2030-02-01T00:00:00.000Z",
};

const BOB_SESSION = {
  userId: "user-bob",
  deviceId: "dev-bob-1",
  sessionId: "sess-bob-1",
  handle: "bob",
  publicKeyB64: "bob-pub-b64",
};

const BOB_TOKENS = {
  accessToken: "bob-access-token-1234567890-abcdef",
  refreshToken: "bob-refresh-token-1234567890-abcdef",
  accessExpiresAt: "2030-01-01T00:00:00.000Z",
  refreshExpiresAt: "2030-02-01T00:00:00.000Z",
};

function loadNativeHarness(secureStoreOpts = {}) {
  const accountScope = transpileAndLoad("src/storage/accountScope.ts");
  const fakeSecure = createFakeSecureStore(secureStoreOpts);
  const fakeSqlite = createFakeSqlite();

  const securePrefs = transpileAndLoad("src/storage/securePrefs.ts", {
    "expo-secure-store": fakeSecure.module,
    "./accountScope": accountScope,
  });
  const localDb = transpileAndLoad("src/storage/localDb.ts", {
    "expo-sqlite": fakeSqlite.module,
    "./accountScope": accountScope,
    "@aura/emotion-context": {
      normalizeDraft: (s) => s.trim().toLowerCase(),
    },
  });
  const sessionStoreMod = transpileAndLoad("src/features/auth/session-store.ts");

  return {
    accountScope,
    fakeSecure,
    fakeSqlite,
    securePrefs,
    localDb,
    createSessionStore: sessionStoreMod.createSessionStore,
  };
}

test("restart restores valid session for active account", async () => {
  const h = loadNativeHarness();
  const store1 = h.createSessionStore({ prefs: h.securePrefs, db: h.localDb });
  await store1.activateSession(ALICE_SESSION, ALICE_TOKENS, "alice-priv-b64");

  // Simulate app restart with a fresh session store instance backed by the same storage
  const store2 = h.createSessionStore({ prefs: h.securePrefs, db: h.localDb });
  const result = await store2.restoreSession();

  assert.equal(result.status, "restored");
  assert.equal(result.session.userId, ALICE_SESSION.userId);
  assert.equal(result.canSendWithLocalKeys, true);
  assert.equal(store2.canSendWithLocalKeys(), true);
  assert.ok(result.accountStore);
  assert.equal(result.accountStore.userId, ALICE_SESSION.userId);
});

test("logout deletes accessible private history, outbox, and tokens", async () => {
  const h = loadNativeHarness();
  const store = h.createSessionStore({ prefs: h.securePrefs, db: h.localDb });
  const aliceStore = await store.activateSession(ALICE_SESSION, ALICE_TOKENS, "alice-priv-b64");

  await aliceStore.saveLocalMessage({
    id: "m1",
    conversationId: "conv-1",
    sender: "me",
    text: "private secret note",
    createdAt: 1000,
  });
  await aliceStore.enqueueOutboxEnvelope("m2", "conv-1", '{"ciphertext":"xyz"}');
  await aliceStore.incrementLocalSuppression("bob", "fine");

  await store.logout();

  assert.equal(store.canSendWithLocalKeys(), false);
  assert.equal(await h.securePrefs.getStoredSession(), null);
  assert.equal(await h.securePrefs.getSessionTokens(), null);
  assert.equal(await h.securePrefs.getPrivateKeyB64(), null);

  const reopened = h.localDb.openAccountStore(ALICE_SESSION.userId);
  assert.deepEqual(await reopened.loadConversationMessages("conv-1"), []);
  assert.deepEqual(await reopened.listOutboxEnvelopes(), []);
  assert.deepEqual((await reopened.loadSuppressionState()).dismissals, {});
});

test("User B never sees User A's messages or outbox", async () => {
  const h = loadNativeHarness();
  const store = h.createSessionStore({ prefs: h.securePrefs, db: h.localDb });

  const aliceStore = await store.activateSession(ALICE_SESSION, ALICE_TOKENS, "alice-priv-b64");
  await aliceStore.saveLocalMessage({
    id: "a-msg-1",
    conversationId: "shared-conv",
    sender: "me",
    text: "Alice eyes only",
    createdAt: 1000,
  });
  await aliceStore.enqueueOutboxEnvelope("a-out-1", "shared-conv", '{"for":"alice"}');

  // Switch active account to Bob
  const bobStore = await store.activateSession(BOB_SESSION, BOB_TOKENS, "bob-priv-b64");

  assert.notEqual(aliceStore.dbName, bobStore.dbName);
  assert.deepEqual(await bobStore.loadConversationMessages("shared-conv"), []);
  assert.deepEqual(await bobStore.listOutboxEnvelopes(), []);

  // Top-level active helpers also reflect only Bob
  assert.deepEqual(await h.localDb.loadConversationMessages("shared-conv"), []);
  assert.deepEqual(await h.localDb.listOutboxEnvelopes(), []);
});

test("failed key/storage write blocks sending and never reports delivered", async () => {
  const h = loadNativeHarness({ available: true, failSet: true });
  const store = h.createSessionStore({ prefs: h.securePrefs, db: h.localDb });

  await assert.rejects(
    () => store.activateSession(ALICE_SESSION, ALICE_TOKENS, "alice-priv-b64"),
    /Simulated keystore write failure/i
  );

  assert.equal(store.canSendWithLocalKeys(), false);
  assert.throws(() => store.assertCanSendWithLocalKeys(), /key|persist|send/i);

  // Confirm unavailable native SecureStore also fails closed
  const hUnavailable = loadNativeHarness({ available: false });
  await assert.rejects(
    () => hUnavailable.securePrefs.saveDeviceIdentity(ALICE_SESSION, "alice-priv-b64"),
    /secure storage is unavailable/i
  );
  await assert.rejects(
    () => hUnavailable.securePrefs.saveSessionTokens(ALICE_TOKENS),
    /secure storage is unavailable/i
  );
});

test("revocation wipes device state and blocks old session reuse", async () => {
  const h = loadNativeHarness();
  const store = h.createSessionStore({ prefs: h.securePrefs, db: h.localDb });
  const aliceStore = await store.activateSession(ALICE_SESSION, ALICE_TOKENS, "alice-priv-b64");
  await aliceStore.saveLocalMessage({
    id: "m-rev",
    conversationId: "conv-1",
    sender: "peer",
    text: "sensitive",
    createdAt: 1000,
  });

  await store.handleRevocation();

  assert.equal(store.canSendWithLocalKeys(), false);
  assert.equal(await h.securePrefs.getStoredSession(), null);
  assert.equal(await h.securePrefs.getSessionTokens(), null);
  assert.equal(await h.securePrefs.getPrivateKeyB64(), null);
  assert.deepEqual(
    await h.localDb.openAccountStore(ALICE_SESSION.userId).loadConversationMessages("conv-1"),
    []
  );

  // Attempting to reactivate the revoked session must fail closed
  await assert.rejects(
    () => store.activateSession(ALICE_SESSION, ALICE_TOKENS, "alice-priv-b64"),
    /revoked/i
  );
  assert.equal(store.canSendWithLocalKeys(), false);
});

test("web authenticated mode refuses plaintext localStorage fallback", async () => {
  const prevDemo = process.env.EXPO_PUBLIC_DEMO_MODE;
  const prevLocalStorage = globalThis.localStorage;
  const fakeLs = createFakeLocalStorage();
  globalThis.localStorage = fakeLs.api;

  try {
    const accountScope = transpileAndLoad("src/storage/accountScope.ts");
    const securePrefsWeb = transpileAndLoad("src/storage/securePrefs.web.ts", {
      "./accountScope": accountScope,
    });
    const localDbWeb = transpileAndLoad("src/storage/localDb.web.ts", {
      "./accountScope": accountScope,
      "@aura/emotion-context": {
        normalizeDraft: (s) => s.trim().toLowerCase(),
      },
    });

    process.env.EXPO_PUBLIC_DEMO_MODE = "false";

    await assert.rejects(
      () => securePrefsWeb.saveDeviceIdentity(ALICE_SESSION, "alice-priv-b64"),
      /localStorage|demo/i
    );
    await assert.rejects(
      () => securePrefsWeb.saveSessionTokens(ALICE_TOKENS),
      /localStorage|demo/i
    );
    await assert.rejects(() => securePrefsWeb.getStoredSession(), /localStorage|demo/i);
    await assert.rejects(() => securePrefsWeb.getPrivateKeyB64(), /localStorage|demo/i);
    assert.throws(() => localDbWeb.openAccountStore(ALICE_SESSION.userId), /localStorage|demo/i);
    await assert.rejects(
      () =>
        localDbWeb.saveLocalMessage({
          id: "m1",
          conversationId: "c1",
          sender: "me",
          text: "nope",
          createdAt: 1,
        }),
      /localStorage|demo/i
    );

    // Nothing sensitive was written to plaintext localStorage
    assert.equal(fakeLs.store.size, 0);

    // Demo mode remains functional offline and never writes private keys/tokens to localStorage
    process.env.EXPO_PUBLIC_DEMO_MODE = "true";
    await securePrefsWeb.saveDeviceIdentity(ALICE_SESSION, "demo-priv-b64");
    await securePrefsWeb.saveSessionTokens(ALICE_TOKENS);
    assert.equal(fakeLs.store.size, 0);

    const demoDb = localDbWeb.openAccountStore("demo");
    await demoDb.saveLocalMessage({
      id: "d1",
      conversationId: "conv-demo",
      sender: "me",
      text: "hello demo",
      createdAt: 1,
    });
    const msgs = await demoDb.loadConversationMessages("conv-demo");
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].text, "hello demo");
  } finally {
    if (prevDemo === undefined) delete process.env.EXPO_PUBLIC_DEMO_MODE;
    else process.env.EXPO_PUBLIC_DEMO_MODE = prevDemo;
    globalThis.localStorage = prevLocalStorage;
  }
});

test("securePrefs does not fall back to legacy global keys when activeUserId is set", async () => {
  const h = loadNativeHarness();

  // Seed legacy global keys belonging to Alice
  await h.fakeSecure.module.setItemAsync("aura.auth.session", JSON.stringify(ALICE_SESSION));
  await h.fakeSecure.module.setItemAsync("aura.auth.session_tokens", JSON.stringify(ALICE_TOKENS));
  await h.fakeSecure.module.setItemAsync("aura.crypto.device_private_key", "alice-legacy-priv-b64");

  // Set activeUserId to Bob, whose account-scoped keys are absent
  await h.fakeSecure.module.setItemAsync("aura.auth.active_user_id", BOB_SESSION.userId);

  assert.equal(await h.securePrefs.getStoredSession(), null);
  assert.equal(await h.securePrefs.getSessionTokens(), null);
  assert.equal(await h.securePrefs.getPrivateKeyB64(), null);
});

test("activateSession rolls back device identity when saveSessionTokens fails", async () => {
  const h = loadNativeHarness();
  let clearCalls = [];
  const prefs = {
    ...h.securePrefs,
    saveSessionTokens: async () => {
      throw new Error("Token persistence failed");
    },
    clearAccountSecrets: async (userId) => {
      clearCalls.push(userId);
      return h.securePrefs.clearAccountSecrets(userId);
    },
  };

  const store = h.createSessionStore({ prefs, db: h.localDb });
  await assert.rejects(
    () => store.activateSession(ALICE_SESSION, ALICE_TOKENS, "alice-priv-b64"),
    /Token persistence failed/i
  );

  assert.deepEqual(clearCalls, [ALICE_SESSION.userId]);
  assert.equal(store.canSendWithLocalKeys(), false);

  const restored = await store.restoreSession();
  assert.equal(restored.status, "unauthenticated");
  assert.equal(restored.session, null);
  assert.equal(await h.securePrefs.getStoredSession(), null);
  assert.equal(await h.securePrefs.getPrivateKeyB64(), null);
});

test("saveDeviceIdentity rolls back all touched keys when ACTIVE_USER_ID_KEY write fails", async () => {
  const h = loadNativeHarness();
  const baseSet = h.fakeSecure.module.setItemAsync;
  h.fakeSecure.module.setItemAsync = async (key, value) => {
    if (key === "aura.auth.active_user_id") {
      throw new Error("Simulated active_user_id write failure");
    }
    return baseSet(key, value);
  };

  await assert.rejects(
    () => h.securePrefs.saveDeviceIdentity(ALICE_SESSION, "alice-priv-b64"),
    /Simulated active_user_id write failure/i
  );

  // No partial scoped or legacy global keys may remain.
  assert.equal(h.fakeSecure.data.size, 0);
  assert.equal(await h.securePrefs.getStoredSession(), null);
  assert.equal(await h.securePrefs.getPrivateKeyB64(), null);

  // Also verify rollback preserves a previously active user's keys.
  h.fakeSecure.module.setItemAsync = baseSet;
  await h.securePrefs.saveDeviceIdentity(ALICE_SESSION, "alice-priv-b64");
  const snapshotBefore = new Map(h.fakeSecure.data);

  h.fakeSecure.module.setItemAsync = async (key, value) => {
    if (key === "aura.auth.active_user_id") {
      throw new Error("Simulated active_user_id write failure for bob");
    }
    return baseSet(key, value);
  };

  await assert.rejects(
    () => h.securePrefs.saveDeviceIdentity(BOB_SESSION, "bob-priv-b64"),
    /Simulated active_user_id write failure for bob/i
  );

  assert.deepEqual([...h.fakeSecure.data.entries()].sort(), [...snapshotBefore.entries()].sort());
  assert.equal((await h.securePrefs.getStoredSession())?.userId, ALICE_SESSION.userId);
  assert.equal(await h.securePrefs.getPrivateKeyB64(), "alice-priv-b64");
});

test("handleRevocation for another user does not poison the active user's session", async () => {
  const h = loadNativeHarness();
  const store = h.createSessionStore({ prefs: h.securePrefs, db: h.localDb });

  await store.activateSession(ALICE_SESSION, ALICE_TOKENS, "alice-priv-b64");
  const bobStore = await store.activateSession(BOB_SESSION, BOB_TOKENS, "bob-priv-b64");
  await bobStore.saveLocalMessage({
    id: "bob-msg-1",
    conversationId: "conv-bob",
    sender: "me",
    text: "Bob stays signed in",
    createdAt: 1000,
  });

  // Revoking Alice while Bob is active must not revoke Bob's session/tokens or block sending.
  await store.handleRevocation(ALICE_SESSION.userId);

  assert.equal(store.getActiveSession()?.userId, BOB_SESSION.userId);
  assert.equal(store.canSendWithLocalKeys(), true);
  assert.doesNotThrow(() => store.assertCanSendWithLocalKeys());
  assert.equal(store.getKeyPersistenceError(), null);

  // Restart/restore must still succeed cleanly for Bob.
  const restored = await store.restoreSession();
  assert.equal(restored.status, "restored");
  assert.equal(restored.session.userId, BOB_SESSION.userId);
  assert.equal(restored.canSendWithLocalKeys, true);
});

test("getPrivacyPref defaults hideLockContent and shareReadReceipts to true when unset and antiScreenshot to false", async () => {
  const h = loadNativeHarness();
  assert.equal(await h.securePrefs.getPrivacyPref("hideLockContent"), true);
  assert.equal(await h.securePrefs.getPrivacyPref("antiScreenshot"), false);
  assert.equal(await h.securePrefs.getPrivacyPref("shareReadReceipts"), true);

  await h.securePrefs.setPrivacyPref("hideLockContent", false);
  assert.equal(await h.securePrefs.getPrivacyPref("hideLockContent"), false);

  await h.securePrefs.setPrivacyPref("hideLockContent", true);
  assert.equal(await h.securePrefs.getPrivacyPref("hideLockContent"), true);

  await h.securePrefs.setPrivacyPref("antiScreenshot", true);
  assert.equal(await h.securePrefs.getPrivacyPref("antiScreenshot"), true);

  await h.securePrefs.setPrivacyPref("shareReadReceipts", false);
  assert.equal(await h.securePrefs.getPrivacyPref("shareReadReceipts"), false);

  await h.securePrefs.setPrivacyPref("shareReadReceipts", true);
  assert.equal(await h.securePrefs.getPrivacyPref("shareReadReceipts"), true);

  // Verify web implementation matches default-on lock screen privacy and read receipt semantics.
  const prevLocalStorage = globalThis.localStorage;
  const fakeLs = createFakeLocalStorage();
  globalThis.localStorage = fakeLs.api;
  try {
    const accountScope = transpileAndLoad("src/storage/accountScope.ts");
    const securePrefsWeb = transpileAndLoad("src/storage/securePrefs.web.ts", {
      "./accountScope": accountScope,
    });
    assert.equal(await securePrefsWeb.getPrivacyPref("hideLockContent"), true);
    assert.equal(await securePrefsWeb.getPrivacyPref("antiScreenshot"), false);
    assert.equal(await securePrefsWeb.getPrivacyPref("shareReadReceipts"), true);

    await securePrefsWeb.setPrivacyPref("hideLockContent", false);
    assert.equal(await securePrefsWeb.getPrivacyPref("hideLockContent"), false);

    await securePrefsWeb.setPrivacyPref("shareReadReceipts", false);
    assert.equal(await securePrefsWeb.getPrivacyPref("shareReadReceipts"), false);
  } finally {
    globalThis.localStorage = prevLocalStorage;
  }
});
