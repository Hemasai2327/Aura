import type { IntentLabel } from "@aura/contracts";
import { normalizeDraft, type LocalSuppressionState } from "@aura/emotion-context";
import { assertWebDemoMode, sanitizeAccountScope } from "./accountScope";
import type { AccountStore, StoredLocalMessage } from "./localDb";

function keysForScope(scope: string) {
  return {
    msgKey: `aura.web.${scope}.local_messages`,
    suppKey: `aura.web.${scope}.assist_suppressions`,
    outboxKey: `aura.web.${scope}.outbox_queue`,
  };
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors in web demo preview
  }
}

function removeKey(key: string): void {
  try {
    globalThis.localStorage?.removeItem(key);
  } catch {
    // Ignore storage errors in web demo preview
  }
}

let activeAccountUserId: string | null = null;

export function setActiveAccount(userId: string | null): void {
  assertWebDemoMode();
  activeAccountUserId = userId && userId.trim() ? userId.trim() : null;
}

export function getActiveAccountUserId(): string | null {
  return activeAccountUserId;
}

export function openAccountStore(userId: string): AccountStore {
  assertWebDemoMode();
  const scope = sanitizeAccountScope(userId);
  const { msgKey, suppKey, outboxKey } = keysForScope(scope);

  return {
    userId: userId.trim(),
    dbName: `aura_web_${scope}`,

    async loadConversationMessages(conversationId: string): Promise<StoredLocalMessage[]> {
      assertWebDemoMode();
      const all = readJson<StoredLocalMessage[]>(msgKey, []);
      return all
        .filter((m) => m.conversationId === conversationId)
        .sort((a, b) => a.createdAt - b.createdAt);
    },

    async saveLocalMessage(msg: StoredLocalMessage): Promise<void> {
      assertWebDemoMode();
      const all = readJson<StoredLocalMessage[]>(msgKey, []);
      const next = [...all.filter((m) => m.id !== msg.id), msg];
      writeJson(msgKey, next);
    },

    async loadSuppressionState(): Promise<LocalSuppressionState> {
      assertWebDemoMode();
      return readJson<LocalSuppressionState>(suppKey, { dismissals: {} });
    },

    async incrementLocalSuppression(contactId: string, rawDraft: string): Promise<void> {
      assertWebDemoMode();
      const phrase = normalizeDraft(rawDraft);
      if (!phrase) return;
      const state = readJson<LocalSuppressionState>(suppKey, { dismissals: {} });
      const key = `${contactId}::${phrase}`;
      state.dismissals[key] = (state.dismissals[key] ?? 0) + 1;
      writeJson(suppKey, state);
    },

    async enqueueOutboxEnvelope(
      clientMsgId: string,
      _conversationId: string,
      envelopeJson: string
    ): Promise<void> {
      assertWebDemoMode();
      const all = readJson<Array<{ clientMsgId: string; envelopeJson: string }>>(outboxKey, []);
      const next = [...all.filter((x) => x.clientMsgId !== clientMsgId), { clientMsgId, envelopeJson }];
      writeJson(outboxKey, next);
    },

    async listOutboxEnvelopes(): Promise<Array<{ clientMsgId: string; envelopeJson: string }>> {
      assertWebDemoMode();
      return readJson<Array<{ clientMsgId: string; envelopeJson: string }>>(outboxKey, []);
    },

    async removeOutboxEnvelope(clientMsgId: string): Promise<void> {
      assertWebDemoMode();
      const all = readJson<Array<{ clientMsgId: string; envelopeJson: string }>>(outboxKey, []);
      writeJson(
        outboxKey,
        all.filter((x) => x.clientMsgId !== clientMsgId)
      );
    },

    async clear(): Promise<void> {
      await clearAccountData(userId);
    },
  };
}

export async function clearAccountData(userId: string): Promise<void> {
  assertWebDemoMode();
  const scope = sanitizeAccountScope(userId);
  const { msgKey, suppKey, outboxKey } = keysForScope(scope);
  removeKey(msgKey);
  removeKey(suppKey);
  removeKey(outboxKey);
  if (activeAccountUserId && sanitizeAccountScope(activeAccountUserId) === scope) {
    activeAccountUserId = null;
  }
}

function getDemoActiveStore(): AccountStore {
  assertWebDemoMode();
  return openAccountStore(activeAccountUserId ?? "demo");
}

export async function loadConversationMessages(conversationId: string): Promise<StoredLocalMessage[]> {
  return getDemoActiveStore().loadConversationMessages(conversationId);
}

export async function saveLocalMessage(msg: StoredLocalMessage): Promise<void> {
  return getDemoActiveStore().saveLocalMessage(msg);
}

export async function loadSuppressionState(): Promise<LocalSuppressionState> {
  return getDemoActiveStore().loadSuppressionState();
}

export async function incrementLocalSuppression(contactId: string, rawDraft: string): Promise<void> {
  return getDemoActiveStore().incrementLocalSuppression(contactId, rawDraft);
}

export async function enqueueOutboxEnvelope(
  clientMsgId: string,
  conversationId: string,
  envelopeJson: string
): Promise<void> {
  return getDemoActiveStore().enqueueOutboxEnvelope(clientMsgId, conversationId, envelopeJson);
}

export async function listOutboxEnvelopes(): Promise<Array<{ clientMsgId: string; envelopeJson: string }>> {
  return getDemoActiveStore().listOutboxEnvelopes();
}

export async function removeOutboxEnvelope(clientMsgId: string): Promise<void> {
  return getDemoActiveStore().removeOutboxEnvelope(clientMsgId);
}

export type { AccountStore, StoredLocalMessage, IntentLabel };
