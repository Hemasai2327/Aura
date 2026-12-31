import type {
  DecryptedMessagePayload,
  EncryptedEnvelopeDTO,
  IntentLabel,
  MessageAck,
  MessageEventDTO,
  MessageSyncResponse,
} from "@aura/contracts";
import {
  advanceMessageStatus,
  computeBackoffMs,
  extractHttpStatus,
  isRetryableSendError,
  type DraftInput,
  type LocalMessage,
  type OutboxEntry,
} from "./message-state";
import { detectEventGap, type ChatStore } from "./chat-store";

export interface ChatAccountStoreAdapter {
  readonly userId?: string;
  enqueueOutboxEnvelope(
    clientMsgId: string,
    conversationId: string,
    envelopeJson: string
  ): Promise<void>;
  listOutboxEnvelopes(): Promise<Array<{ clientMsgId: string; envelopeJson: string }>>;
  removeOutboxEnvelope(clientMsgId: string): Promise<void>;
  saveLocalMessage?(msg: {
    id: string;
    conversationId: string;
    sender: "me" | "peer";
    text: string;
    intent?: IntentLabel;
    createdAt: number;
  }): Promise<void>;
}

export interface ChatServiceDeps {
  accountStore: ChatAccountStoreAdapter;
  chatStore: ChatStore;
  currentUserId: string;
  currentDeviceId: string;
  getPeerKeyBundle: (conversationId: string) => Promise<string | null>;
  encryptMessage: (input: {
    conversationId: string;
    clientMsgId: string;
    senderDeviceId: string;
    peerPublicKeyB64: string;
    payload: DecryptedMessagePayload;
  }) => Promise<EncryptedEnvelopeDTO>;
  decryptEvent?: (event: MessageEventDTO) => Promise<DecryptedMessagePayload>;
  sendEnvelope: (
    envelope: EncryptedEnvelopeDTO,
    options?: { signal?: AbortSignal }
  ) => Promise<MessageAck>;
  syncEvents: (
    conversationId: string,
    afterSeq: number,
    options?: { signal?: AbortSignal }
  ) => Promise<MessageSyncResponse>;
  now?: () => number;
  randomUUID?: () => string;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
}

export interface ReconcileResult {
  appliedCount: number;
  duplicateCount: number;
  ignoredTombstoneCount: number;
  gapDetected: boolean;
  gapRepaired: boolean;
  lastAppliedEventSeq: number;
  resyncRequired: boolean;
}

export interface ChatService {
  sendDraft(conversationId: string, draft: DraftInput): Promise<LocalMessage>;
  flushOutbox(conversationId?: string): Promise<void>;
  reconcileEvents(
    conversationId: string,
    events: MessageEventDTO[],
    options?: { skipGapSync?: boolean }
  ): Promise<ReconcileResult>;
  cancelForSessionChange(): void;
  isCancelled(): boolean;
}

function defaultRandomUUID(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `msg-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

export function createChatService(deps: ChatServiceDeps): ChatService {
  const now = deps.now ?? (() => Date.now());
  const randomUUID = deps.randomUUID ?? defaultRandomUUID;
  const backoffBaseMs = deps.backoffBaseMs ?? 1_000;
  const backoffMaxMs = deps.backoffMaxMs ?? 30_000;

  let sessionEpoch = 0;
  let cancelled = false;
  let abortController = new AbortController();
  const activeConversationQueues = new Map<string, Promise<void>>();

  function isEpochStale(epoch: number): boolean {
    return cancelled || epoch !== sessionEpoch;
  }

  async function encryptAndPersistOutboxEntry(
    entry: OutboxEntry,
    epoch: number
  ): Promise<OutboxEntry | null> {
    let peerKey: string | null = null;
    try {
      peerKey = await deps.getPeerKeyBundle(entry.conversationId);
    } catch (err) {
      if (isEpochStale(epoch)) return null;
      const ts = now();
      const updatedEntry: OutboxEntry = {
        ...entry,
        status: "pending",
        lastError: `Peer key unavailable: ${toErrorMessage(err)}`,
        updatedAt: ts,
      };
      deps.chatStore.upsertOutboxEntry(updatedEntry);
      const existingMsg = deps.chatStore.findMessage(entry.conversationId, {
        clientMsgId: entry.clientMsgId,
      });
      if (existingMsg) {
        deps.chatStore.upsertMessage({
          ...existingMsg,
          status: existingMsg.status === "failed" ? "failed" : "pending",
          errorMessage: updatedEntry.lastError,
          updatedAt: ts,
        });
      }
      return null;
    }

    if (isEpochStale(epoch)) return null;

    if (!peerKey || !peerKey.trim()) {
      const ts = now();
      const waitingReason = "Peer key bundle unavailable; waiting to encrypt.";
      const updatedEntry: OutboxEntry = {
        ...entry,
        status: "pending",
        lastError: waitingReason,
        updatedAt: ts,
      };
      deps.chatStore.upsertOutboxEntry(updatedEntry);
      const existingMsg = deps.chatStore.findMessage(entry.conversationId, {
        clientMsgId: entry.clientMsgId,
      });
      if (existingMsg) {
        deps.chatStore.upsertMessage({
          ...existingMsg,
          status: existingMsg.status === "failed" ? "failed" : "pending",
          errorMessage: waitingReason,
          updatedAt: ts,
        });
      }
      return null;
    }

    const encryptStart = now();
    const existingBeforeEncrypt = deps.chatStore.findMessage(entry.conversationId, {
      clientMsgId: entry.clientMsgId,
    });
    if (existingBeforeEncrypt) {
      deps.chatStore.upsertMessage({
        ...existingBeforeEncrypt,
        status: advanceMessageStatus(existingBeforeEncrypt.status, "encrypting", {
          tombstoned: existingBeforeEncrypt.tombstoned,
        }),
        errorMessage: undefined,
        updatedAt: encryptStart,
      });
    }

    try {
      const envelope = await deps.encryptMessage({
        conversationId: entry.conversationId,
        clientMsgId: entry.clientMsgId,
        senderDeviceId: deps.currentDeviceId,
        peerPublicKeyB64: peerKey,
        payload: {
          schemaVersion: 1,
          subtype: "text",
          messageId: entry.clientMsgId,
          text: entry.draft.text,
          ...(entry.draft.replyToMessageId
            ? { replyToMessageId: entry.draft.replyToMessageId }
            : {}),
          intent: entry.draft.intent
            ? {
                label: entry.draft.intent,
                source: "user_confirmed",
                iconKey: entry.draft.intent,
              }
            : undefined,
        },
      });
      if (isEpochStale(epoch)) return null;

      const envelopeJson = JSON.stringify(envelope);
      await deps.accountStore.enqueueOutboxEnvelope(
        entry.clientMsgId,
        entry.conversationId,
        envelopeJson
      );
      if (isEpochStale(epoch)) return null;

      const ts = now();
      const encryptedEntry: OutboxEntry = {
        ...entry,
        envelopeJson,
        status: "pending",
        lastError: undefined,
        lastErrorStatus: undefined,
        nonRetryable: undefined,
        updatedAt: ts,
      };
      deps.chatStore.upsertOutboxEntry(encryptedEntry);
      const currentMsg = deps.chatStore.findMessage(entry.conversationId, {
        clientMsgId: entry.clientMsgId,
      });
      if (currentMsg) {
        deps.chatStore.upsertMessage(
          {
            ...currentMsg,
            status:
              currentMsg.status === "encrypting" ? "pending" : currentMsg.status,
            errorCode: undefined,
            errorMessage: undefined,
            updatedAt: ts,
          },
          { allowPreSentRetryReset: true }
        );
      }
      return encryptedEntry;
    } catch (err) {
      if (isEpochStale(epoch)) return null;
      const ts = now();
      const errorMessage = toErrorMessage(err);
      const failedEntry: OutboxEntry = {
        ...entry,
        status: "failed",
        lastError: errorMessage,
        nonRetryable: true,
        updatedAt: ts,
      };
      deps.chatStore.upsertOutboxEntry(failedEntry);
      const currentMsg = deps.chatStore.findMessage(entry.conversationId, {
        clientMsgId: entry.clientMsgId,
      });
      if (currentMsg) {
        deps.chatStore.upsertMessage({
          ...currentMsg,
          status: advanceMessageStatus(currentMsg.status, "failed", {
            tombstoned: currentMsg.tombstoned,
          }),
          errorMessage,
          updatedAt: ts,
        });
      }
      return null;
    }
  }

  async function flushConversation(conversationId: string, epoch: number): Promise<void> {
    if (isEpochStale(epoch)) {
      return;
    }

    const entries = deps.chatStore.getOutbox(conversationId);
    for (const rawEntry of entries) {
      if (isEpochStale(epoch)) {
        return;
      }

      if (
        rawEntry.status === "failed" &&
        (rawEntry.nonRetryable === true || rawEntry.lastErrorStatus !== undefined)
      ) {
        // Non-retryable error requires explicit user action
        break;
      }

      if (rawEntry.nextRetryAt !== undefined && rawEntry.nextRetryAt > now()) {
        // Backoff window has not elapsed yet; stop to preserve FIFO ordering
        break;
      }

      let readyEntry: OutboxEntry | null = rawEntry;
      if (!readyEntry.envelopeJson) {
        readyEntry = await encryptAndPersistOutboxEntry(rawEntry, epoch);
        if (!readyEntry) {
          break;
        }
      }

      if (isEpochStale(epoch)) {
        return;
      }

      const envelope = JSON.parse(readyEntry.envelopeJson!) as EncryptedEnvelopeDTO;
      const sendingAt = now();
      const msgBeforeSend = deps.chatStore.findMessage(conversationId, {
        clientMsgId: readyEntry.clientMsgId,
      });
      if (msgBeforeSend) {
        deps.chatStore.upsertMessage({
          ...msgBeforeSend,
          status: advanceMessageStatus(msgBeforeSend.status, "sending", {
            tombstoned: msgBeforeSend.tombstoned,
          }),
          updatedAt: sendingAt,
        });
      }
      deps.chatStore.upsertOutboxEntry({
        ...readyEntry,
        status: "sending",
        updatedAt: sendingAt,
      });

      try {
        const ack = await deps.sendEnvelope(envelope, { signal: abortController.signal });
        if (isEpochStale(epoch)) {
          return;
        }

        const ackedAt = now();
        const currentMsg = deps.chatStore.findMessage(conversationId, {
          clientMsgId: readyEntry.clientMsgId,
        });
        if (currentMsg) {
          deps.chatStore.upsertMessage({
            ...currentMsg,
            serverId: ack.messageId,
            eventSeq: ack.eventSeq,
            status: advanceMessageStatus(currentMsg.status, "sent", {
              tombstoned: currentMsg.tombstoned,
            }),
            errorCode: undefined,
            errorMessage: undefined,
            nextRetryAt: undefined,
            updatedAt: ackedAt,
          });
        }
        deps.chatStore.removeOutboxEntry(conversationId, readyEntry.clientMsgId);
        await deps.accountStore.removeOutboxEnvelope(readyEntry.clientMsgId);
      } catch (err) {
        if (isEpochStale(epoch)) {
          return;
        }

        const failedAt = now();
        const retryCount = readyEntry.retryCount + 1;
        const statusCode = extractHttpStatus(err);
        const errorMessage = toErrorMessage(err);
        const retryable = isRetryableSendError(err);

        if (retryable) {
          const delayMs = computeBackoffMs(retryCount, {
            baseMs: backoffBaseMs,
            maxMs: backoffMaxMs,
          });
          const nextRetryAt = failedAt + delayMs;
          deps.chatStore.upsertOutboxEntry({
            ...readyEntry,
            status: "pending",
            retryCount,
            nextRetryAt,
            lastError: errorMessage,
            lastErrorStatus: statusCode,
            updatedAt: failedAt,
          });
          const currentMsg = deps.chatStore.findMessage(conversationId, {
            clientMsgId: readyEntry.clientMsgId,
          });
          if (currentMsg) {
            deps.chatStore.upsertMessage(
              {
                ...currentMsg,
                status: currentMsg.status === "sending" ? "pending" : currentMsg.status,
                retryCount,
                nextRetryAt,
                errorCode: statusCode,
                errorMessage,
                updatedAt: failedAt,
              },
              { allowPreSentRetryReset: true }
            );
          }
        } else {
          deps.chatStore.upsertOutboxEntry({
            ...readyEntry,
            status: "failed",
            retryCount,
            nextRetryAt: undefined,
            lastError: errorMessage,
            lastErrorStatus: statusCode,
            updatedAt: failedAt,
          });
          const currentMsg = deps.chatStore.findMessage(conversationId, {
            clientMsgId: readyEntry.clientMsgId,
          });
          if (currentMsg) {
            deps.chatStore.upsertMessage({
              ...currentMsg,
              status: advanceMessageStatus(currentMsg.status, "failed", {
                tombstoned: currentMsg.tombstoned,
              }),
              retryCount,
              nextRetryAt: undefined,
              errorCode: statusCode,
              errorMessage,
              updatedAt: failedAt,
            });
          }
        }

        // Preserve per-conversation FIFO ordering and stop immediately on error
        break;
      }
    }
  }

  return {
    async sendDraft(conversationId: string, draft: DraftInput): Promise<LocalMessage> {
      const epoch = sessionEpoch;
      if (isEpochStale(epoch)) {
        throw new Error("Chat service cancelled due to session change.");
      }

      const clientMsgId = draft.clientMsgId ?? randomUUID();
      const ts = now();
      const localMsg = deps.chatStore.upsertMessage({
        clientMsgId,
        conversationId,
        sender: "me",
        senderUserId: deps.currentUserId,
        senderDeviceId: deps.currentDeviceId,
        text: draft.text,
        intent: draft.intent,
        replyToMessageId: draft.replyToMessageId,
        status: "pending",
        version: 1,
        tombstoned: false,
        retryCount: 0,
        createdAt: ts,
        updatedAt: ts,
      });

      const entry: OutboxEntry = {
        clientMsgId,
        conversationId,
        draft: { ...draft, clientMsgId },
        status: "pending",
        retryCount: 0,
        createdAt: ts,
        updatedAt: ts,
      };
      deps.chatStore.upsertOutboxEntry(entry);

      if (deps.accountStore.saveLocalMessage) {
        await deps.accountStore.saveLocalMessage({
          id: clientMsgId,
          conversationId,
          sender: "me",
          text: draft.text,
          intent: draft.intent,
          createdAt: ts,
        });
      }

      if (isEpochStale(epoch)) {
        return localMsg;
      }

      await encryptAndPersistOutboxEntry(entry, epoch);
      return deps.chatStore.findMessage(conversationId, { clientMsgId }) ?? localMsg;
    },

    async flushOutbox(conversationId?: string): Promise<void> {
      const epoch = sessionEpoch;
      if (isEpochStale(epoch)) {
        return;
      }

      const conversationIds =
        conversationId !== undefined
          ? [conversationId]
          : deps.chatStore.getConversationIdsWithOutbox();

      const tasks = conversationIds.map((convId) => {
        const prev = activeConversationQueues.get(convId) ?? Promise.resolve();
        const next = prev
          .catch(() => undefined)
          .then(() => flushConversation(convId, epoch))
          .finally(() => {
            if (activeConversationQueues.get(convId) === next) {
              activeConversationQueues.delete(convId);
            }
          });
        activeConversationQueues.set(convId, next);
        return next;
      });

      await Promise.all(tasks);
    },

    async reconcileEvents(
      conversationId: string,
      events: MessageEventDTO[],
      options?: { skipGapSync?: boolean }
    ): Promise<ReconcileResult> {
      const epoch = sessionEpoch;
      const result: ReconcileResult = {
        appliedCount: 0,
        duplicateCount: 0,
        ignoredTombstoneCount: 0,
        gapDetected: false,
        gapRepaired: false,
        lastAppliedEventSeq: deps.chatStore.getLastAppliedEventSeq(conversationId),
        resyncRequired: false,
      };

      if (isEpochStale(epoch) || events.length === 0) {
        return result;
      }

      const sorted = [...events].sort((a, b) => a.eventSeq - b.eventSeq);

      for (const event of sorted) {
        if (isEpochStale(epoch)) {
          break;
        }

        if (deps.chatStore.hasAppliedEvent(conversationId, event.eventId)) {
          result.duplicateCount += 1;
          continue;
        }

        const lastSeq = deps.chatStore.getLastAppliedEventSeq(conversationId);
        if (!options?.skipGapSync && detectEventGap(lastSeq, event.eventSeq)) {
          result.gapDetected = true;
          const MAX_GAP_SYNC_PAGES = 10;
          let currentAfterSeq = lastSeq;
          let gapClosed = false;

          for (let page = 0; page < MAX_GAP_SYNC_PAGES; page += 1) {
            const syncRes = await deps.syncEvents(conversationId, currentAfterSeq, {
              signal: abortController.signal,
            });
            if (isEpochStale(epoch)) {
              break;
            }
            if (syncRes.resyncRequired === true) {
              result.resyncRequired = true;
              break;
            }
            if (syncRes.events.length === 0) {
              break;
            }

            const repaired = await this.reconcileEvents(conversationId, syncRes.events, {
              skipGapSync: true,
            });
            result.appliedCount += repaired.appliedCount;
            result.duplicateCount += repaired.duplicateCount;
            result.ignoredTombstoneCount += repaired.ignoredTombstoneCount;

            const nextAfterSeq = deps.chatStore.getLastAppliedEventSeq(conversationId);
            if (!detectEventGap(nextAfterSeq, event.eventSeq)) {
              gapClosed = true;
              break;
            }
            if (nextAfterSeq <= currentAfterSeq) {
              break;
            }
            currentAfterSeq = nextAfterSeq;
          }

          if (isEpochStale(epoch)) {
            break;
          }

          if (!gapClosed || result.resyncRequired) {
            result.resyncRequired = true;
            break;
          }

          result.gapRepaired = true;

          if (deps.chatStore.hasAppliedEvent(conversationId, event.eventId)) {
            continue;
          }
        }

        const existing = deps.chatStore.findMessage(conversationId, {
          serverId: event.messageId,
          clientMsgId: event.clientMsgId,
        });

        // Never resurrect tombstoned messages with stale create/edit events
        if (existing?.tombstoned && event.eventType !== "tombstone") {
          deps.chatStore.markEventApplied(conversationId, event.eventId, event.eventSeq);
          result.ignoredTombstoneCount += 1;
          continue;
        }

        const eventTs = Date.parse(event.createdAt) || now();
        const isOwnEvent = event.senderUserId === deps.currentUserId;

        if (event.eventType === "tombstone") {
          deps.chatStore.upsertMessage({
            clientMsgId: existing?.clientMsgId ?? event.clientMsgId,
            serverId: event.messageId,
            conversationId,
            sender: existing?.sender ?? (isOwnEvent ? "me" : "peer"),
            senderUserId: event.senderUserId,
            senderDeviceId: event.senderDeviceId,
            text: "",
            intent: undefined,
            status: advanceMessageStatus(existing?.status ?? "delivered", "delivered", {
              tombstoned: existing?.tombstoned,
            }),
            eventSeq: event.eventSeq,
            version: Math.max(existing?.version ?? 0, event.version),
            tombstoned: true,
            deletedAt: event.deletedAt ?? event.createdAt,
            retryCount: existing?.retryCount ?? 0,
            createdAt: existing?.createdAt ?? eventTs,
            updatedAt: eventTs,
          });
          deps.chatStore.removeOutboxEntry(
            conversationId,
            existing?.clientMsgId ?? event.clientMsgId
          );
          await deps.accountStore.removeOutboxEnvelope(
            existing?.clientMsgId ?? event.clientMsgId
          );
          deps.chatStore.markEventApplied(conversationId, event.eventId, event.eventSeq);
          result.appliedCount += 1;
          continue;
        }

        // Ignore stale edit versions
        if (existing && event.eventType === "edit" && event.version < existing.version) {
          deps.chatStore.markEventApplied(conversationId, event.eventId, event.eventSeq);
          continue;
        }

        let text = existing?.text ?? "";
        let intent = existing?.intent;
        let replyToMessageId = existing?.replyToMessageId;

        const shouldDecrypt =
          deps.decryptEvent !== undefined &&
          (!existing || event.eventType === "edit" || (!isOwnEvent && !existing.text));
        if (shouldDecrypt && deps.decryptEvent) {
          const decrypted = await deps.decryptEvent(event);
          if (isEpochStale(epoch)) {
            break;
          }
          text = decrypted.text;
          intent = decrypted.intent?.label ?? intent;
          replyToMessageId = decrypted.replyToMessageId ?? replyToMessageId;
        }

        const merged = deps.chatStore.upsertMessage({
          clientMsgId: existing?.clientMsgId ?? event.clientMsgId,
          serverId: event.messageId,
          conversationId,
          sender: existing?.sender ?? (isOwnEvent ? "me" : "peer"),
          senderUserId: event.senderUserId,
          senderDeviceId: event.senderDeviceId,
          text,
          intent,
          replyToMessageId,
          status: advanceMessageStatus(existing?.status ?? "delivered", "delivered"),
          eventSeq: event.eventSeq,
          version: Math.max(existing?.version ?? 0, event.version),
          tombstoned: false,
          deletedAt: null,
          errorCode: undefined,
          errorMessage: undefined,
          nextRetryAt: undefined,
          retryCount: existing?.retryCount ?? 0,
          createdAt: existing?.createdAt ?? eventTs,
          updatedAt: eventTs,
        });

        deps.chatStore.removeOutboxEntry(conversationId, merged.clientMsgId);
        await deps.accountStore.removeOutboxEnvelope(merged.clientMsgId);

        if (!isOwnEvent && !existing && event.eventType === "create") {
          deps.chatStore.incrementUnread(conversationId);
        }

        deps.chatStore.markEventApplied(conversationId, event.eventId, event.eventSeq);
        result.appliedCount += 1;
      }

      result.lastAppliedEventSeq = deps.chatStore.getLastAppliedEventSeq(conversationId);
      return result;
    },

    cancelForSessionChange(): void {
      cancelled = true;
      sessionEpoch += 1;
      abortController.abort();
      abortController = new AbortController();
      activeConversationQueues.clear();
    },

    isCancelled(): boolean {
      return cancelled;
    },
  };
}
