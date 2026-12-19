import * as SQLite from "expo-sqlite";
import type { IntentLabel } from "@aura/contracts";
import { normalizeDraft, type LocalSuppressionState } from "@aura/emotion-context";

export interface StoredLocalMessage {
  id: string;
  conversationId: string;
  sender: "me" | "peer";
  text: string;
  intent?: IntentLabel;
  createdAt: number;
}

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

async function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await SQLite.openDatabaseAsync("aura_local.db");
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
  }
  return dbPromise;
}

export async function loadConversationMessages(conversationId: string): Promise<StoredLocalMessage[]> {
  const db = await getDb();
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
}

export async function saveLocalMessage(msg: StoredLocalMessage): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    "INSERT OR REPLACE INTO local_messages (id, conversation_id, sender, text, intent, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    [msg.id, msg.conversationId, msg.sender, msg.text, msg.intent ?? null, msg.createdAt]
  );
}

export async function loadSuppressionState(): Promise<LocalSuppressionState> {
  const db = await getDb();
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
}

export async function incrementLocalSuppression(contactId: string, rawDraft: string): Promise<void> {
  const db = await getDb();
  const phrase = normalizeDraft(rawDraft);
  if (!phrase) return;
  await db.runAsync(
    `INSERT INTO assist_suppressions (contact_id, normalized_phrase, dismissals)
     VALUES (?, ?, 1)
     ON CONFLICT(contact_id, normalized_phrase)
     DO UPDATE SET dismissals = dismissals + 1`,
    [contactId, phrase]
  );
}

export async function enqueueOutboxEnvelope(
  clientMsgId: string,
  conversationId: string,
  envelopeJson: string
): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    "INSERT OR REPLACE INTO outbox_queue (client_msg_id, conversation_id, envelope_json, created_at) VALUES (?, ?, ?, ?)",
    [clientMsgId, conversationId, envelopeJson, Date.now()]
  );
}

export async function listOutboxEnvelopes(): Promise<Array<{ clientMsgId: string; envelopeJson: string }>> {
  const db = await getDb();
  const rows = await db.getAllAsync<{ client_msg_id: string; envelope_json: string }>(
    "SELECT client_msg_id, envelope_json FROM outbox_queue ORDER BY created_at ASC"
  );
  return rows.map((r) => ({ clientMsgId: r.client_msg_id, envelopeJson: r.envelope_json }));
}

export async function removeOutboxEnvelope(clientMsgId: string): Promise<void> {
  const db = await getDb();
  await db.runAsync("DELETE FROM outbox_queue WHERE client_msg_id = ?", [clientMsgId]);
}

