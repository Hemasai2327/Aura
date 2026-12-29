import * as SQLite from "expo-sqlite";
import type { IntentLabel } from "@aura/contracts";
import { normalizeDraft, type LocalSuppressionState } from "@aura/emotion-context";
import { isDemoMode, sanitizeAccountScope } from "./accountScope";

export interface StoredLocalMessage {
  id: string;
  conversationId: string;
  sender: "me" | "peer";
  text: string;
  intent?: IntentLabel;
  createdAt: number;
}

export interface AccountStore {
  readonly userId: string;
  readonly dbName: string;
  loadConversationMessages(conversationId: string): Promise<StoredLocalMessage[]>;
  saveLocalMessage(msg: StoredLocalMessage): Promise<void>;
  loadSuppressionState(): Promise<LocalSuppressionState>;
  incrementLocalSuppression(contactId: string, rawDraft: string): Promise<void>;
  enqueueOutboxEnvelope(
    clientMsgId: string,
    conversationId: string,
    envelopeJson: string
  ): Promise<void>;
  listOutboxEnvelopes(): Promise<Array<{ clientMsgId: string; envelopeJson: string }>>;
  removeOutboxEnvelope(clientMsgId: string): Promise<void>;
  clear(): Promise<void>;
}

const dbPromises = new Map<string, Promise<SQLite.SQLiteDatabase>>();
const accountStores = new Map<string, AccountStore>();
let activeAccountUserId: string | null = null;

function accountDbName(userId: string): string {
  return `aura_local_${sanitizeAccountScope(userId)}.db`;
}

async function getDbForName(dbName: string): Promise<SQLite.SQLiteDatabase> {
  let existing = dbPromises.get(dbName);
  if (!existing) {
    existing = (async () => {
      const db = await SQLite.openDatabaseAsync(dbName);
      await db.execAsync(`
        CREATE TABLE IF NOT EXISTS local_messages (
          id TEXT PRIMARY KEY NOT NULL,
          conversation_id TEXT NOT NULL,
          sender TEXT NOT NULL,
          text TEXT NOT NULL,
          intent TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS assist_suppressions (
          contact_id TEXT NOT NULL,
          normalized_phrase TEXT NOT NULL,
          dismissals INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (contact_id, normalized_phrase)
        );
        CREATE TABLE IF NOT EXISTS outbox_queue (
          client_msg_id TEXT PRIMARY KEY NOT NULL,
          conversation_id TEXT NOT NULL,
          envelope_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
      `);
      return db;
    })();
    dbPromises.set(dbName, existing);
  }
  return existing;
}

export function setActiveAccount(userId: string | null): void {
  activeAccountUserId = userId && userId.trim() ? userId.trim() : null;
}

export function getActiveAccountUserId(): string | null {
  return activeAccountUserId;
}

export function openAccountStore(userId: string): AccountStore {
  const dbName = accountDbName(userId);
  const existing = accountStores.get(dbName);
  if (existing) {
    return existing;
  }

  const store: AccountStore = {
    userId: userId.trim(),
    dbName,

    async loadConversationMessages(conversationId: string): Promise<StoredLocalMessage[]> {
      const db = await getDbForName(dbName);
      const rows = await db.getAllAsync<{
        id: string;
        conversation_id: string;
        sender: "me" | "peer";
        text: string;
        intent: string | null;
        created_at: number;
      }>(
        "SELECT id, conversation_id, sender, text, intent, created_at FROM local_messages WHERE conversation_id = ? ORDER BY created_at ASC",
        [conversationId]
      );

      return rows.map((r) => ({
        id: r.id,
        conversationId: r.conversation_id,
        sender: r.sender,
        text: r.text,
        intent: (r.intent as IntentLabel | null) ?? undefined,
        createdAt: r.created_at,
      }));
    },

    async saveLocalMessage(msg: StoredLocalMessage): Promise<void> {
      const db = await getDbForName(dbName);
      await db.runAsync(
        "INSERT OR REPLACE INTO local_messages (id, conversation_id, sender, text, intent, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        [msg.id, msg.conversationId, msg.sender, msg.text, msg.intent ?? null, msg.createdAt]
      );
    },

    async loadSuppressionState(): Promise<LocalSuppressionState> {
      const db = await getDbForName(dbName);
      const rows = await db.getAllAsync<{
        contact_id: string;
        normalized_phrase: string;
        dismissals: number;
      }>("SELECT contact_id, normalized_phrase, dismissals FROM assist_suppressions");

      const dismissals: Record<string, number> = {};
      for (const r of rows) {
        dismissals[`${r.contact_id}::${r.normalized_phrase}`] = r.dismissals;
      }
      return { dismissals };
    },

    async incrementLocalSuppression(contactId: string, rawDraft: string): Promise<void> {
      const db = await getDbForName(dbName);
      const phrase = normalizeDraft(rawDraft);
      if (!phrase) return;
      await db.runAsync(
        `INSERT INTO assist_suppressions (contact_id, normalized_phrase, dismissals)
         VALUES (?, ?, 1)
         ON CONFLICT(contact_id, normalized_phrase)
         DO UPDATE SET dismissals = dismissals + 1`,
        [contactId, phrase]
      );
    },

    async enqueueOutboxEnvelope(
      clientMsgId: string,
      conversationId: string,
      envelopeJson: string
    ): Promise<void> {
      const db = await getDbForName(dbName);
      await db.runAsync(
        "INSERT OR REPLACE INTO outbox_queue (client_msg_id, conversation_id, envelope_json, created_at) VALUES (?, ?, ?, ?)",
        [clientMsgId, conversationId, envelopeJson, Date.now()]
      );
    },

    async listOutboxEnvelopes(): Promise<Array<{ clientMsgId: string; envelopeJson: string }>> {
      const db = await getDbForName(dbName);
      const rows = await db.getAllAsync<{ client_msg_id: string; envelope_json: string }>(
        "SELECT client_msg_id, envelope_json FROM outbox_queue ORDER BY created_at ASC"
      );
      return rows.map((r) => ({ clientMsgId: r.client_msg_id, envelopeJson: r.envelope_json }));
    },

    async removeOutboxEnvelope(clientMsgId: string): Promise<void> {
      const db = await getDbForName(dbName);
      await db.runAsync("DELETE FROM outbox_queue WHERE client_msg_id = ?", [clientMsgId]);
    },

    async clear(): Promise<void> {
      await clearAccountData(userId);
    },
  };

  accountStores.set(dbName, store);
  return store;
}

export async function clearAccountData(userId: string): Promise<void> {
  const dbName = accountDbName(userId);
  const existingPromise = dbPromises.get(dbName);

  if (existingPromise) {
    const db = await existingPromise;
    await db.runAsync("DELETE FROM local_messages");
    await db.runAsync("DELETE FROM assist_suppressions");
    await db.runAsync("DELETE FROM outbox_queue");
    if (typeof db.closeAsync === "function") {
      await db.closeAsync();
    }
    dbPromises.delete(dbName);
  } else {
    const db = await getDbForName(dbName);
    await db.runAsync("DELETE FROM local_messages");
    await db.runAsync("DELETE FROM assist_suppressions");
    await db.runAsync("DELETE FROM outbox_queue");
    if (typeof db.closeAsync === "function") {
      await db.closeAsync();
    }
    dbPromises.delete(dbName);
  }

  accountStores.delete(dbName);
  if (activeAccountUserId && accountDbName(activeAccountUserId) === dbName) {
    activeAccountUserId = null;
  }

  if (typeof SQLite.deleteDatabaseAsync === "function") {
    try {
      await SQLite.deleteDatabaseAsync(dbName);
    } catch {
      // Tables are already wiped above; ignore platform-specific delete errors if DB file was closed
    }
  }
}

function getActiveStoreOrThrow(): AccountStore {
  if (activeAccountUserId) {
    return openAccountStore(activeAccountUserId);
  }
  if (isDemoMode()) {
    return openAccountStore("demo");
  }
  throw new Error(
    "No active account store is open. Call openAccountStore(userId) or activate a session first."
  );
}

export async function loadConversationMessages(conversationId: string): Promise<StoredLocalMessage[]> {
  return getActiveStoreOrThrow().loadConversationMessages(conversationId);
}

export async function saveLocalMessage(msg: StoredLocalMessage): Promise<void> {
  return getActiveStoreOrThrow().saveLocalMessage(msg);
}

export async function loadSuppressionState(): Promise<LocalSuppressionState> {
  return getActiveStoreOrThrow().loadSuppressionState();
}

export async function incrementLocalSuppression(contactId: string, rawDraft: string): Promise<void> {
  return getActiveStoreOrThrow().incrementLocalSuppression(contactId, rawDraft);
}

export async function enqueueOutboxEnvelope(
  clientMsgId: string,
  conversationId: string,
  envelopeJson: string
): Promise<void> {
  return getActiveStoreOrThrow().enqueueOutboxEnvelope(clientMsgId, conversationId, envelopeJson);
}

export async function listOutboxEnvelopes(): Promise<Array<{ clientMsgId: string; envelopeJson: string }>> {
  return getActiveStoreOrThrow().listOutboxEnvelopes();
}

export async function removeOutboxEnvelope(clientMsgId: string): Promise<void> {
  return getActiveStoreOrThrow().removeOutboxEnvelope(clientMsgId);
}
