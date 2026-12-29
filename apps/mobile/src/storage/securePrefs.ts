import * as SecureStore from "expo-secure-store";
import { sanitizeAccountScope } from "./accountScope";

const HIDE_LOCK_KEY = "aura.privacy.hide_lock_content";
const ANTI_SCREENSHOT_KEY = "aura.privacy.anti_screenshot";
const SHARE_READ_RECEIPTS_KEY = "aura.privacy.share_read_receipts";
const ACTIVE_USER_ID_KEY = "aura.auth.active_user_id";

export type PrivacyPrefKey = "hideLockContent" | "antiScreenshot" | "shareReadReceipts";

const PRIVACY_PREF_KEYS: Record<PrivacyPrefKey, string> = {
  hideLockContent: HIDE_LOCK_KEY,
  antiScreenshot: ANTI_SCREENSHOT_KEY,
  shareReadReceipts: SHARE_READ_RECEIPTS_KEY,
};

// Legacy single-account keys kept in sync for backward compatibility and cleared on logout/wipe.
const PRIVATE_KEY_STORE = "aura.crypto.device_private_key";
const SESSION_STORE = "aura.auth.session";
const SESSION_TOKENS_STORE = "aura.auth.session_tokens";

export interface StoredSession {
  userId: string;
  deviceId: string;
  sessionId?: string;
  handle: string;
  publicKeyB64: string;
  activeConversationId?: string;
  peerUserId?: string;
}

export interface StoredSessionTokens {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: string;
  refreshExpiresAt: string;
}

function accountKey(userId: string, name: "session" | "tokens" | "private_key"): string {
  const scope = sanitizeAccountScope(userId);
  return `aura.account.${scope}.${name}`;
}

async function assertSecureStoreAvailable(): Promise<void> {
  if (typeof SecureStore.isAvailableAsync === "function") {
    const available = await SecureStore.isAvailableAsync();
    if (!available) {
      throw new Error(
        "Native secure storage is unavailable; refusing insecure plaintext token fallback."
      );
    }
  }
}

async function getActiveUserId(): Promise<string | null> {
  const raw = await SecureStore.getItemAsync(ACTIVE_USER_ID_KEY);
  return raw && raw.trim() ? raw.trim() : null;
}

export async function getStoredSessionForAccount(userId: string): Promise<StoredSession | null> {
  await assertSecureStoreAvailable();
  const raw = await SecureStore.getItemAsync(accountKey(userId, "session"));
  return raw ? (JSON.parse(raw) as StoredSession) : null;
}

export async function getSessionTokensForAccount(
  userId: string
): Promise<StoredSessionTokens | null> {
  await assertSecureStoreAvailable();
  const raw = await SecureStore.getItemAsync(accountKey(userId, "tokens"));
  return raw ? (JSON.parse(raw) as StoredSessionTokens) : null;
}

export async function getPrivateKeyB64ForAccount(userId: string): Promise<string | null> {
  await assertSecureStoreAvailable();
  return SecureStore.getItemAsync(accountKey(userId, "private_key"));
}

export async function getStoredSession(): Promise<StoredSession | null> {
  await assertSecureStoreAvailable();
  const activeUserId = await getActiveUserId();
  if (activeUserId) {
    const scoped = await SecureStore.getItemAsync(accountKey(activeUserId, "session"));
    return scoped ? (JSON.parse(scoped) as StoredSession) : null;
  }
  const raw = await SecureStore.getItemAsync(SESSION_STORE);
  return raw ? (JSON.parse(raw) as StoredSession) : null;
}

export async function getSessionTokens(): Promise<StoredSessionTokens | null> {
  await assertSecureStoreAvailable();
  const activeUserId = await getActiveUserId();
  if (activeUserId) {
    const scoped = await SecureStore.getItemAsync(accountKey(activeUserId, "tokens"));
    return scoped ? (JSON.parse(scoped) as StoredSessionTokens) : null;
  }
  const raw = await SecureStore.getItemAsync(SESSION_TOKENS_STORE);
  return raw ? (JSON.parse(raw) as StoredSessionTokens) : null;
}

export async function saveSessionTokens(
  tokens: StoredSessionTokens,
  userId?: string
): Promise<void> {
  await assertSecureStoreAvailable();
  const serialized = JSON.stringify(tokens);
  const targetUserId = userId?.trim() || (await getActiveUserId());

  if (targetUserId) {
    await SecureStore.setItemAsync(accountKey(targetUserId, "tokens"), serialized);
    const activeUserId = await getActiveUserId();
    if (!activeUserId || activeUserId === targetUserId) {
      await SecureStore.setItemAsync(SESSION_TOKENS_STORE, serialized);
    }
    return;
  }

  await SecureStore.setItemAsync(SESSION_TOKENS_STORE, serialized);
}

export async function clearAccountSecrets(userId: string): Promise<void> {
  await assertSecureStoreAvailable();
  const targetUserId = userId.trim();
  const activeUserId = await getActiveUserId();

  const deletes: Array<Promise<void>> = [
    SecureStore.deleteItemAsync(accountKey(targetUserId, "tokens")),
    SecureStore.deleteItemAsync(accountKey(targetUserId, "session")),
    SecureStore.deleteItemAsync(accountKey(targetUserId, "private_key")),
  ];

  if (!activeUserId || activeUserId === targetUserId) {
    deletes.push(
      SecureStore.deleteItemAsync(ACTIVE_USER_ID_KEY),
      SecureStore.deleteItemAsync(SESSION_TOKENS_STORE),
      SecureStore.deleteItemAsync(SESSION_STORE),
      SecureStore.deleteItemAsync(PRIVATE_KEY_STORE)
    );
  }

  await Promise.all(deletes);
}

export async function clearSession(userId?: string): Promise<void> {
  await assertSecureStoreAvailable();
  const targetUserId = userId?.trim() || (await getActiveUserId());
  if (targetUserId) {
    await clearAccountSecrets(targetUserId);
  }
  await Promise.all([
    SecureStore.deleteItemAsync(ACTIVE_USER_ID_KEY),
    SecureStore.deleteItemAsync(SESSION_TOKENS_STORE),
    SecureStore.deleteItemAsync(SESSION_STORE),
    SecureStore.deleteItemAsync(PRIVATE_KEY_STORE),
  ]);
}

export async function getPrivateKeyB64(): Promise<string | null> {
  await assertSecureStoreAvailable();
  const activeUserId = await getActiveUserId();
  if (activeUserId) {
    return SecureStore.getItemAsync(accountKey(activeUserId, "private_key"));
  }
  return SecureStore.getItemAsync(PRIVATE_KEY_STORE);
}

export async function saveDeviceIdentity(
  session: StoredSession,
  privateKeyB64: string
): Promise<void> {
  await assertSecureStoreAvailable();
  if (!session.userId?.trim()) {
    throw new Error("A non-empty userId is required to persist device identity.");
  }
  if (!privateKeyB64) {
    throw new Error("A non-empty private key is required to persist device identity.");
  }

  const serializedSession = JSON.stringify(session);
  const scopedPrivateKey = accountKey(session.userId, "private_key");
  const scopedSessionKey = accountKey(session.userId, "session");
  const keysToTouch = [
    scopedPrivateKey,
    scopedSessionKey,
    ACTIVE_USER_ID_KEY,
    PRIVATE_KEY_STORE,
    SESSION_STORE,
  ];

  // Snapshot previous values so any mid-write failure rolls back all touched keys cleanly.
  const previousValues = new Map<string, string | null>();
  await Promise.all(
    keysToTouch.map(async (key) => {
      previousValues.set(key, await SecureStore.getItemAsync(key));
    })
  );

  const restorePrevious = async () => {
    await Promise.allSettled(
      [...previousValues.entries()].map(([key, prev]) =>
        prev === null ? SecureStore.deleteItemAsync(key) : SecureStore.setItemAsync(key, prev)
      )
    );
  };

  try {
    // Persist account-scoped key & session before updating active pointer or legacy globals.
    await Promise.all([
      SecureStore.setItemAsync(scopedPrivateKey, privateKeyB64),
      SecureStore.setItemAsync(scopedSessionKey, serializedSession),
    ]);

    await SecureStore.setItemAsync(ACTIVE_USER_ID_KEY, session.userId);

    await Promise.all([
      SecureStore.setItemAsync(PRIVATE_KEY_STORE, privateKeyB64),
      SecureStore.setItemAsync(SESSION_STORE, serializedSession),
    ]);
  } catch (err) {
    await restorePrevious();
    throw err;
  }
}

export async function updateStoredSession(patch: Partial<StoredSession>): Promise<void> {
  await assertSecureStoreAvailable();
  const current = await getStoredSession();
  if (!current) return;
  const next = { ...current, ...patch };
  const serialized = JSON.stringify(next);
  await Promise.all([
    SecureStore.setItemAsync(accountKey(current.userId, "session"), serialized),
    SecureStore.setItemAsync(SESSION_STORE, serialized),
  ]);
}

export async function getPrivacyPref(key: PrivacyPrefKey): Promise<boolean> {
  const storeKey = PRIVACY_PREF_KEYS[key];
  const val = await SecureStore.getItemAsync(storeKey);
  if (key === "hideLockContent" || key === "shareReadReceipts") {
    return val !== "false";
  }
  return val === "true";
}

export async function setPrivacyPref(key: PrivacyPrefKey, enabled: boolean): Promise<void> {
  const storeKey = PRIVACY_PREF_KEYS[key];
  await SecureStore.setItemAsync(storeKey, enabled ? "true" : "false");
}
