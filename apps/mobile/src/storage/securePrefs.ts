import * as SecureStore from "expo-secure-store";

const HIDE_LOCK_KEY = "aura.privacy.hide_lock_content";
const ANTI_SCREENSHOT_KEY = "aura.privacy.anti_screenshot";
const PRIVATE_KEY_STORE = "aura.crypto.device_private_key";
const SESSION_STORE = "aura.auth.session";

export interface StoredSession {
  userId: string;
  deviceId: string;
  handle: string;
  publicKeyB64: string;
  activeConversationId?: string;
  peerUserId?: string;
}

export async function getStoredSession(): Promise<StoredSession | null> {
  const raw = await SecureStore.getItemAsync(SESSION_STORE);
  return raw ? (JSON.parse(raw) as StoredSession) : null;
}

export async function getPrivateKeyB64(): Promise<string | null> {
  return SecureStore.getItemAsync(PRIVATE_KEY_STORE);
}

export async function saveDeviceIdentity(
  session: StoredSession,
  privateKeyB64: string
): Promise<void> {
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

