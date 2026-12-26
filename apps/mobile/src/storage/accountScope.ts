/**
 * Deterministic, collision-resistant account scoping helper for local DB filenames
 * and SecureStore keys. Allows only [a-zA-Z0-9_-] to prevent path traversal or
 * invalid key characters, and appends a short FNV-1a hash so distinct IDs such as
 * "user.a" and "user_a" never collide.
 */
export function sanitizeAccountScope(userId: string): string {
  const trimmed = userId.trim();
  if (!trimmed) {
    throw new Error("A non-empty userId is required for account-scoped storage.");
  }

  const slug = trimmed
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);

  let hash = 0x811c9dc5;
  for (let i = 0; i < trimmed.length; i += 1) {
    hash ^= trimmed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const suffix = hash.toString(16).padStart(8, "0");

  return slug ? `${slug}_${suffix}` : `acct_${suffix}`;
}

export function isDemoMode(): boolean {
  return process.env.EXPO_PUBLIC_DEMO_MODE === "true";
}

export const WEB_AUTH_STORAGE_ERROR =
  "Authenticated session tokens, device identity, and private keys cannot be stored in plaintext browser localStorage. Use native secure storage or explicit demo mode (EXPO_PUBLIC_DEMO_MODE=true).";

export function assertWebDemoMode(): void {
  if (!isDemoMode()) {
    throw new Error(WEB_AUTH_STORAGE_ERROR);
  }
}
