import type { StoredSession } from "./securePrefs";

const HIDE_LOCK_KEY = "aura.privacy.hide_lock_content";
const ANTI_SCREENSHOT_KEY = "aura.privacy.anti_screenshot";
const PRIVATE_KEY_STORE = "aura.crypto.device_private_key";
const SESSION_STORE = "aura.auth.session";

export async function getStoredSession(): Promise<StoredSession | null> {
  try {
    const raw = globalThis.localStorage?.getItem(SESSION_STORE);
    return raw ? (JSON.parse(raw) as StoredSession) : null;
  } catch {
    return null;
  }
}

export async function getPrivateKeyB64(): Promise<string | null> {
  try {
    return globalThis.localStorage?.getItem(PRIVATE_KEY_STORE) ?? null;
  } catch {
    return null;
  }
}

export async function saveDeviceIdentity(
  session: StoredSession,
  privateKeyB64: string
): Promise<void> {
  try {
    globalThis.localStorage?.setItem(PRIVATE_KEY_STORE, privateKeyB64);
    globalThis.localStorage?.setItem(SESSION_STORE, JSON.stringify(session));
  } catch {
    // Ignore in restricted browser contexts
  }
}

export async function updateStoredSession(patch: Partial<StoredSession>): Promise<void> {
  const current = await getStoredSession();
  if (!current) return;
  try {
    globalThis.localStorage?.setItem(SESSION_STORE, JSON.stringify({ ...current, ...patch }));
  } catch {
    // Ignore in restricted browser contexts
  }
}

export async function getPrivacyPref(key: "hideLockContent" | "antiScreenshot"): Promise<boolean> {
  const storeKey = key === "hideLockContent" ? HIDE_LOCK_KEY : ANTI_SCREENSHOT_KEY;
  try {
    return globalThis.localStorage?.getItem(storeKey) === "true";
  } catch {
    return false;
  }
}

export async function setPrivacyPref(
  key: "hideLockContent" | "antiScreenshot",
  enabled: boolean
): Promise<void> {
  const storeKey = key === "hideLockContent" ? HIDE_LOCK_KEY : ANTI_SCREENSHOT_KEY;
  try {
    globalThis.localStorage?.setItem(storeKey, enabled ? "true" : "false");
  } catch {
    // Ignore in restricted browser contexts
  }
}

export type { StoredSession };

