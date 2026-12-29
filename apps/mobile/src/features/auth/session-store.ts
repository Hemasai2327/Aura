import type { AccountStore } from "../../storage/localDb";
import type { StoredSession, StoredSessionTokens } from "../../storage/securePrefs";

export interface SecurePrefsAdapter {
  getStoredSession(): Promise<StoredSession | null>;
  getSessionTokens(): Promise<StoredSessionTokens | null>;
  getPrivateKeyB64(): Promise<string | null>;
  saveDeviceIdentity(session: StoredSession, privateKeyB64: string): Promise<void>;
  saveSessionTokens(tokens: StoredSessionTokens, userId?: string): Promise<void>;
  clearAccountSecrets(userId: string): Promise<void>;
  clearSession?(userId?: string): Promise<void>;
}

export interface LocalDbAdapter {
  openAccountStore(userId: string): AccountStore;
  clearAccountData(userId: string): Promise<void>;
  setActiveAccount(userId: string | null): void;
}

export interface SessionStoreDeps {
  prefs: SecurePrefsAdapter;
  db: LocalDbAdapter;
}

export type SessionRestoreResult =
  | {
      status: "restored";
      session: StoredSession;
      accountStore: AccountStore;
      canSendWithLocalKeys: true;
    }
  | {
      status: "unauthenticated" | "revoked";
      session: null;
      accountStore: null;
      canSendWithLocalKeys: false;
      reason: string;
    };

export interface SessionStore {
  restoreSession(): Promise<SessionRestoreResult>;
  activateSession(
    session: StoredSession,
    tokens: StoredSessionTokens,
    privateKeyB64: string
  ): Promise<AccountStore>;
  getActiveSession(): StoredSession | null;
  getActiveAccountStore(): AccountStore | null;
  canSendWithLocalKeys(): boolean;
  assertCanSendWithLocalKeys(): void;
  getKeyPersistenceError(): string | null;
  logout(userId?: string): Promise<void>;
  handleRevocation(userId?: string): Promise<void>;
  deleteAccountData(userId?: string): Promise<void>;
}

/**
 * Coordinates session restore, per-account storage isolation, logout/revocation/deletion
 * cleanup, and fail-closed key-persistence guards without importing native modules directly.
 */
export function createSessionStore(deps: SessionStoreDeps): SessionStore {
  let activeSession: StoredSession | null = null;
  let activeStore: AccountStore | null = null;
  let keysPersisted = false;
  let keyPersistenceError: string | null = null;

  const revokedSessionIds = new Set<string>();
  const revokedTokens = new Set<string>();

  function resetInMemoryState(): void {
    activeSession = null;
    activeStore = null;
    keysPersisted = false;
    deps.db.setActiveAccount(null);
  }

  function isRevoked(session: StoredSession | null, tokens: StoredSessionTokens | null): boolean {
    if (session?.sessionId && revokedSessionIds.has(session.sessionId)) {
      return true;
    }
    if (tokens?.accessToken && revokedTokens.has(tokens.accessToken)) {
      return true;
    }
    if (tokens?.refreshToken && revokedTokens.has(tokens.refreshToken)) {
      return true;
    }
    return false;
  }

  async function wipeAccount(userId: string): Promise<void> {
    await deps.prefs.clearAccountSecrets(userId);
    await deps.db.clearAccountData(userId);
    if (!activeSession || activeSession.userId === userId) {
      resetInMemoryState();
    }
  }

  return {
    async restoreSession(): Promise<SessionRestoreResult> {
      try {
        const [session, tokens, privateKey] = await Promise.all([
          deps.prefs.getStoredSession(),
          deps.prefs.getSessionTokens(),
          deps.prefs.getPrivateKeyB64(),
        ]);

        if (!session || !session.userId?.trim()) {
          resetInMemoryState();
          return {
            status: "unauthenticated",
            session: null,
            accountStore: null,
            canSendWithLocalKeys: false,
            reason: "No stored session found.",
          };
        }

        if (isRevoked(session, tokens)) {
          await wipeAccount(session.userId);
          return {
            status: "revoked",
            session: null,
            accountStore: null,
            canSendWithLocalKeys: false,
            reason: "Stored session has been revoked and wiped.",
          };
        }

        if (!tokens?.accessToken || !privateKey) {
          resetInMemoryState();
          keyPersistenceError = !privateKey
            ? "Device private key is missing from secure storage."
            : "Session tokens are missing from secure storage.";
          return {
            status: "unauthenticated",
            session: null,
            accountStore: null,
            canSendWithLocalKeys: false,
            reason: keyPersistenceError,
          };
        }

        const store = deps.db.openAccountStore(session.userId);
        deps.db.setActiveAccount(session.userId);
        activeSession = session;
        activeStore = store;
        keysPersisted = true;
        keyPersistenceError = null;

        return {
          status: "restored",
          session,
          accountStore: store,
          canSendWithLocalKeys: true,
        };
      } catch (err) {
        resetInMemoryState();
        keyPersistenceError =
          err instanceof Error ? err.message : "Failed to restore session from secure storage.";
        return {
          status: "unauthenticated",
          session: null,
          accountStore: null,
          canSendWithLocalKeys: false,
          reason: keyPersistenceError,
        };
      }
    },

    async activateSession(
      session: StoredSession,
      tokens: StoredSessionTokens,
      privateKeyB64: string
    ): Promise<AccountStore> {
      if (isRevoked(session, tokens)) {
        resetInMemoryState();
        throw new Error("Refusing to activate a revoked session or token.");
      }

      // Clear in-memory handle to previous account before switching
      if (activeSession && activeSession.userId !== session.userId) {
        resetInMemoryState();
      }

      let identitySaved = false;
      try {
        await deps.prefs.saveDeviceIdentity(session, privateKeyB64);
        identitySaved = true;
        await deps.prefs.saveSessionTokens(tokens, session.userId);
      } catch (err) {
        if (identitySaved) {
          try {
            await deps.prefs.clearAccountSecrets(session.userId);
          } catch {
            // Preserve the original persistence error.
          }
        }
        resetInMemoryState();
        keyPersistenceError =
          err instanceof Error ? err.message : "Secure key persistence failed.";
        throw err;
      }

      const store = deps.db.openAccountStore(session.userId);
      deps.db.setActiveAccount(session.userId);
      activeSession = session;
      activeStore = store;
      keysPersisted = true;
      keyPersistenceError = null;
      return store;
    },

    getActiveSession(): StoredSession | null {
      return activeSession;
    },

    getActiveAccountStore(): AccountStore | null {
      return activeStore;
    },

    canSendWithLocalKeys(): boolean {
      return Boolean(activeSession && activeStore && keysPersisted && !keyPersistenceError);
    },

    assertCanSendWithLocalKeys(): void {
      if (!this.canSendWithLocalKeys()) {
        const detail = keyPersistenceError ? `: ${keyPersistenceError}` : "";
        throw new Error(
          `Cannot send message: local identity key persistence is not verified${detail}`
        );
      }
    },

    getKeyPersistenceError(): string | null {
      return keyPersistenceError;
    },

    async logout(userId?: string): Promise<void> {
      const targetUserId = userId?.trim() || activeSession?.userId;
      if (!targetUserId) {
        resetInMemoryState();
        return;
      }
      const isTargetActive = !activeSession || activeSession.userId === targetUserId;
      await wipeAccount(targetUserId);
      if (isTargetActive) {
        keyPersistenceError = null;
      }
    },

    async handleRevocation(userId?: string): Promise<void> {
      const requestedUserId = userId?.trim();
      const storedSession = activeSession ?? (await deps.prefs.getStoredSession());
      const targetUserId = requestedUserId || storedSession?.userId;
      const isTargetActive = Boolean(
        storedSession && (!targetUserId || storedSession.userId === targetUserId)
      );

      if (isTargetActive && storedSession) {
        const storedTokens = await deps.prefs.getSessionTokens();
        if (storedSession.sessionId) {
          revokedSessionIds.add(storedSession.sessionId);
        }
        if (storedTokens?.accessToken) {
          revokedTokens.add(storedTokens.accessToken);
        }
        if (storedTokens?.refreshToken) {
          revokedTokens.add(storedTokens.refreshToken);
        }
      }

      if (targetUserId) {
        await wipeAccount(targetUserId);
      } else {
        resetInMemoryState();
      }
      if (isTargetActive || !targetUserId) {
        keyPersistenceError = "Session revoked; device state wiped.";
      }
    },

    async deleteAccountData(userId?: string): Promise<void> {
      const targetUserId = userId?.trim() || activeSession?.userId;
      if (!targetUserId) {
        resetInMemoryState();
        return;
      }
      const isTargetActive = !activeSession || activeSession.userId === targetUserId;
      await wipeAccount(targetUserId);
      if (isTargetActive) {
        keyPersistenceError = null;
      }
    },
  };
}
