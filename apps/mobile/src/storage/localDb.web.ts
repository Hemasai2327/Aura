import type { IntentLabel } from "@aura/contracts";
import { normalizeDraft, type LocalSuppressionState } from "@aura/emotion-context";
import type { StoredLocalMessage } from "./localDb";

const MSG_KEY = "aura.web.local_messages";
const SUPP_KEY = "aura.web.assist_suppressions";
const OUTBOX_KEY = "aura.web.outbox_queue";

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
    // Ignore storage quota errors in web preview
  }
}

export async function loadConversationMessages(conversationId: string): Promise<StoredLocalMessage[]> {
  const all = readJson<StoredLocalMessage[]>(MSG_KEY, []);
  return all
    .filter((m) => m.conversationId === conversationId)
    .sort((a, b) => a.createdAt - b.createdAt);
}

export async function saveLocalMessage(msg: StoredLocalMessage): Promise<void> {
  const all = readJson<StoredLocalMessage[]>(MSG_KEY, []);
  const next = [...all.filter((m) => m.id !== msg.id), msg];
  writeJson(MSG_KEY, next);
}

export async function loadSuppressionState(): Promise<LocalSuppressionState> {
  return readJson<LocalSuppressionState>(SUPP_KEY, { dismissals: {} });
}

export async function incrementLocalSuppression(contactId: string, rawDraft: string): Promise<void> {
  const phrase = normalizeDraft(rawDraft);
  if (!phrase) return;
  const state = await loadSuppressionState();
  const key = `${contactId}::${phrase}`;
  state.dismissals[key] = (state.dismissals[key] ?? 0) + 1;
  writeJson(SUPP_KEY, state);
}

export async function enqueueOutboxEnvelope(
  clientMsgId: string,
  _conversationId: string,
  envelopeJson: string
): Promise<void> {
  const all = readJson<Array<{ clientMsgId: string; envelopeJson: string }>>(OUTBOX_KEY, []);
  const next = [...all.filter((x) => x.clientMsgId !== clientMsgId), { clientMsgId, envelopeJson }];
  writeJson(OUTBOX_KEY, next);
}

export async function listOutboxEnvelopes(): Promise<Array<{ clientMsgId: string; envelopeJson: string }>> {
  return readJson<Array<{ clientMsgId: string; envelopeJson: string }>>(OUTBOX_KEY, []);
}

export async function removeOutboxEnvelope(clientMsgId: string): Promise<void> {
  const all = readJson<Array<{ clientMsgId: string; envelopeJson: string }>>(OUTBOX_KEY, []);
  writeJson(
    OUTBOX_KEY,
    all.filter((x) => x.clientMsgId !== clientMsgId)
  );
}

export type { StoredLocalMessage, IntentLabel };

