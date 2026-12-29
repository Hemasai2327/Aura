import { assertWebDemoMode, sanitizeAccountScope } from "./accountScope";
import type { PrivacyPrefKey, StoredSession, StoredSessionTokens } from "./securePrefs";

const HIDE_LOCK_KEY = "aura.privacy.hide_lock_content";
const ANTI_SCREENSHOT_KEY = "aura.privacy.anti_screenshot";
const SHARE_READ_RECEIPTS_KEY = "aura.privacy.share_read_receipts";

const PRIVACY_PREF_KEYS: Record<PrivacyPrefKey, string> = {
  hideLockContent: HIDE_LOCK_KEY,
  antiScreenshot: ANTI_SCREENSHOT_KEY,
  shareReadReceipts: SHARE_READ_RECEIPTS_KEY,
};

// Demo-mode ONLY ephemeral in-memory storage.
// Authenticated session tokens, device identity, and private keys are NEVER written
// to plaintext browser localStorage.
const demoSessions = new Map<string, StoredSession>();
const demoTokens = new Map<string, StoredSessionTokens>();
const demoPrivateKeys = new Map<string, string>();
let demoActiveUserId: string | null = null;

function scopedId(userId: string): string {
  return sanitizeAccountScope(userId);
}

export async function getStoredSessionForAccount(userId: string): Promise<StoredSession | null> {
  assertWebDemoMode();
  return demoSessions.get(scopedId(userId)) ?? null;
}

export async function getSessionTokensForAccount(
  userId: string
): Promise<StoredSessionTokens | null> {
  assertWebDemoMode();
  return demoTokens.get(scopedId(userId)) ?? null;
}

export async function getPrivateKeyB64ForAccount(userId: string): Promise<string | null> {
  assertWebDemoMode();
  return demoPrivateKeys.get(scopedId(userId)) ?? null;
}

export async function getStoredSession(): Promise<StoredSession | null> {
  assertWebDemoMode();
  if (!demoActiveUserId) return null;
  return demoSessions.get(scopedId(demoActiveUserId)) ?? null;
}

export async function getSessionTokens(): Promise<StoredSessionTokens | null> {
  assertWebDemoMode();
  if (!demoActiveUserId) return null;
  return demoTokens.get(scopedId(demoActiveUserId)) ?? null;
}

export async function saveSessionTokens(
  tokens: StoredSessionTokens,
  userId?: string
): Promise<void> {
  assertWebDemoMode();
  const target = userId?.trim() || demoActiveUserId;
  if (!target) {
    throw new Error("No active demo user for ephemeral session tokens.");
  }
  demoTokens.set(scopedId(target), tokens);
}

export async function clearAccountSecrets(userId: string): Promise<void> {
  assertWebDemoMode();
  const scope = scopedId(userId);
  demoTokens.delete(scope);
  demoSessions.delete(scope);
  demoPrivateKeys.delete(scope);
  if (demoActiveUserId && scopedId(demoActiveUserId) === scope) {
    demoActiveUserId = null;
  }
}

export async function clearSession(userId?: string): Promise<void> {
  assertWebDemoMode();
  const target = userId?.trim() || demoActiveUserId;
  if (target) {
    await clearAccountSecrets(target);
  } else {
    demoActiveUserId = null;
  }
}

export async function getPrivateKeyB64(): Promise<string | null> {
  assertWebDemoMode();
  if (!demoActiveUserId) return null;
  return demoPrivateKeys.get(scopedId(demoActiveUserId)) ?? null;
}

export async function saveDeviceIdentity(
  session: StoredSession,
  privateKeyB64: string
): Promise<void> {
  assertWebDemoMode();
  const scope = scopedId(session.userId);
  demoPrivateKeys.set(scope, privateKeyB64);
  demoSessions.set(scope, session);
  demoActiveUserId = session.userId;
}

export async function updateStoredSession(patch: Partial<StoredSession>): Promise<void> {
  assertWebDemoMode();
  const current = await getStoredSession();
  if (!current) return;
  demoSessions.set(scopedId(current.userId), { ...current, ...patch });
}

export async function getPrivacyPref(key: PrivacyPrefKey): Promise<boolean> {
  const storeKey = PRIVACY_PREF_KEYS[key];
  try {
    const val = globalThis.localStorage?.getItem(storeKey) ?? null;
    if (key === "hideLockContent" || key === "shareReadReceipts") {
      return val !== "false";
    }
    return val === "true";
  } catch {
    return key === "hideLockContent" || key === "shareReadReceipts";
  }
}

export async function setPrivacyPref(key: PrivacyPrefKey, enabled: boolean): Promise<void> {
  const storeKey = PRIVACY_PREF_KEYS[key];
  try {
    globalThis.localStorage?.setItem(storeKey, enabled ? "true" : "false");
  } catch {
    // Ignore in restricted browser contexts
  }
}

export type { PrivacyPrefKey, StoredSession, StoredSessionTokens };
