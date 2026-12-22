import * as SecureStore from "expo-secure-store";

const HIDE_LOCK_KEY = "aura.privacy.hide_lock_content";
const ANTI_SCREENSHOT_KEY = "aura.privacy.anti_screenshot";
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

export async function getStoredSession(): Promise<StoredSession | null> {
  const raw = await SecureStore.getItemAsync(SESSION_STORE);
  return raw ? (JSON.parse(raw) as StoredSession) : null;
}

export async function getSessionTokens(): Promise<StoredSessionTokens | null> {
  await assertSecureStoreAvailable();
  const raw = await SecureStore.getItemAsync(SESSION_TOKENS_STORE);
  return raw ? (JSON.parse(raw) as StoredSessionTokens) : null;
}

export async function saveSessionTokens(tokens: StoredSessionTokens): Promise<void> {
  await assertSecureStoreAvailable();
  await SecureStore.setItemAsync(SESSION_TOKENS_STORE, JSON.stringify(tokens));
}

export async function clearSession(): Promise<void> {
  await Promise.all([
    SecureStore.deleteItemAsync(SESSION_TOKENS_STORE),
    SecureStore.deleteItemAsync(SESSION_STORE),
  ]);
}

export async function getPrivateKeyB64(): Promise<string | null> {
  return SecureStore.getItemAsync(PRIVATE_KEY_STORE);
}

export async function saveDeviceIdentity(
  session: StoredSession,
  privateKeyB64: string
): Promise<void> {
  await assertSecureStoreAvailable();
  await Promise.all([
    SecureStore.setItemAsync(PRIVATE_KEY_STORE, privateKeyB64),
    SecureStore.setItemAsync(SESSION_STORE, JSON.stringify(session)),
  ]);
}

export async function updateStoredSession(patch: Partial<StoredSession>): Promise<void> {
  const current = await getStoredSession();
  if (!current) return;
  await SecureStore.setItemAsync(SESSION_STORE, JSON.stringify({ ...current, ...patch }));
}

export async function getPrivacyPref(key: "hideLockContent" | "antiScreenshot"): Promise<boolean> {
  const storeKey = key === "hideLockContent" ? HIDE_LOCK_KEY : ANTI_SCREENSHOT_KEY;
  const val = await SecureStore.getItemAsync(storeKey);
  return val === "true";
}

export async function setPrivacyPref(
  key: "hideLockContent" | "antiScreenshot",
  enabled: boolean
): Promise<void> {
  const storeKey = key === "hideLockContent" ? HIDE_LOCK_KEY : ANTI_SCREENSHOT_KEY;
  await SecureStore.setItemAsync(storeKey, enabled ? "true" : "false");
}
