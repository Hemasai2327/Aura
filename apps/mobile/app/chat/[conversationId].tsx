import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  CLARIFY_TEMPLATES,
  type EncryptedEnvelopeDTO,
  type IntentLabel,
  type MessageEventDTO,
} from "@aura/contracts";
import { AlphaEnvelopeAdapter } from "@aura/crypto";
import {
  detectAmbiguityLocally,
  type LocalSuppressionState,
} from "@aura/emotion-context";
import {
  CLARIFY_COOLDOWN_MS,
  buildMessageDraft,
  canRequestClarification,
  declineClarificationSilently,
  recordClarificationRequest,
  type ClarificationLocalState,
  type ClarifyCooldownState,
} from "../../src/features/chat/interactions";
import {
  buildPayload,
  clearIntent,
  confirmIntent,
  createDraftIntent,
  dismissSuggestion,
  setSuggestedIntent,
  updateDraftText,
  type DraftIntent,
} from "../../src/features/chat/intent-state";
import {
  createChatService,
  type ChatService,
} from "../../src/features/chat/chat-service";
import { createChatStore, type ChatStore } from "../../src/features/chat/chat-store";
import {
  canRetryMessageStatus,
  countPendingOrFailedMessages,
  formatMessageStatusLabel,
  localMessageToUi,
  type UiConversationMessage,
} from "../../src/features/chat/chat-ui-helpers";
import {
  incrementLocalSuppression,
  loadConversationMessages,
  loadSuppressionState,
  openAccountStore,
  saveLocalMessage,
  setActiveAccount,
} from "../../src/storage/localDb";
import {
  getPrivateKeyB64,
  getPrivacyPref,
  getSessionTokens,
  getStoredSession,
  type StoredSession,
} from "../../src/storage/securePrefs";
import { AuraApiClient } from "../../src/api/client";
import { AuraRealtimeClient } from "../../src/api/socket";
import { ErrorState, OfflineBanner } from "../../src/components/ui/StateViews";
import { getClientConfig } from "../../src/config/env";
import { colors, radii, spacing, typography } from "../../src/theme/tokens";

const envelopeAdapter = new AlphaEnvelopeAdapter();

function createMessageId(): string {
  const randomUuid = globalThis.crypto?.randomUUID;
  if (typeof randomUuid === "function") {
    return randomUuid.call(globalThis.crypto);
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const rand = Math.floor(Math.random() * 16);
    const value = char === "x" ? rand : (rand & 0x3) | 0x8;
    return value.toString(16);
  });
}

const OPTIONAL_INTENTS: Array<{ label: IntentLabel; display: string }> = [
  { label: "agreeing", display: "Agreeing" },
  { label: "reassuring", display: "Reassuring" },
  { label: "calm", display: "Calm" },
  { label: "joking", display: "Joking" },
  { label: "busy", display: "Busy" },
  { label: "supportive", display: "Supportive" },
];

export default function ConversationScreen() {
  const router = useRouter();
  const config = useMemo(() => getClientConfig(), []);
  const isDemo = config.demo || process.env.EXPO_PUBLIC_DEMO_MODE === "true";
  const params = useLocalSearchParams<{ conversationId?: string }>();
  const conversationId = typeof params.conversationId === "string" ? params.conversationId : "";

  const [session, setSession] = useState<StoredSession | null>(null);
  const [messages, setMessages] = useState<UiConversationMessage[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [draft, setDraft] = useState("");
  const [intentState, setIntentState] = useState<DraftIntent>(() => createDraftIntent());
  const [suppressionState, setSuppressionState] = useState<LocalSuppressionState>({
    dismissals: {},
  });
  const [safetyHoldActive, setSafetyHoldActive] = useState(false);
  const [replyToMessageId, setReplyToMessageId] = useState<string | undefined>();
  const [editingMessageId, setEditingMessageId] = useState<string | undefined>();
  const [cooldownState, setCooldownState] = useState<ClarifyCooldownState>({
    lastRequestedAtByConversation: {},
  });
  const [dismissedState, setDismissedState] = useState<ClarificationLocalState>({
    dismissedIds: {},
  });
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState(isDemo);
  const [, setCooldownTick] = useState(0);
  const chatStoreRef = useRef<ChatStore>(createChatStore());
  const chatServiceRef = useRef<ChatService | null>(null);
  const apiClientRef = useRef<AuraApiClient | null>(null);
  const clarificationIdsRef = useRef<Set<string>>(new Set());

  const syncUiFromStore = useCallback(() => {
    if (!conversationId) {
      setMessages([]);
      setPendingCount(0);
      return;
    }
    const stored = chatStoreRef.current.getMessages(conversationId);
    setPendingCount(countPendingOrFailedMessages(stored));
    setMessages(
      stored.map((m) => {
        const ui = localMessageToUi(m);
        if (
          clarificationIdsRef.current.has(ui.id) ||
          clarificationIdsRef.current.has(ui.clientMsgId)
        ) {
          ui.isClarificationRequest = true;
        }
        return ui;
      })
    );
  }, [conversationId]);

  const lastClarifyAt = conversationId
    ? cooldownState.lastRequestedAtByConversation[conversationId]
    : undefined;

  useEffect(() => {
    if (lastClarifyAt === undefined) return;
    const remainingMs = CLARIFY_COOLDOWN_MS - (Date.now() - lastClarifyAt);
    if (remainingMs <= 0) return;
    const timer = setTimeout(() => {
      setCooldownTick((tick) => tick + 1);
    }, remainingMs);
    return () => clearTimeout(timer);
  }, [lastClarifyAt]);

  const loadConversationData = useCallback(async () => {
    if (!conversationId) return;
    setLoadError(null);
    try {
      const storedSession = await getStoredSession();
      setSession(storedSession);
      setActiveAccount(storedSession?.userId ?? null);

      const storedSuppression = await loadSuppressionState().catch(() => ({
        dismissals: {},
      }));
      setSuppressionState(storedSuppression);

      if (storedSession || isDemo) {
        const storedMessages = await loadConversationMessages(conversationId);
        chatStoreRef.current.clear();
        for (const m of storedMessages) {
          const isDeleted = m.text === "Message deleted";
          chatStoreRef.current.upsertMessage({
            clientMsgId: m.id,
            serverId: m.id,
            conversationId,
            sender: m.sender,
            text: isDeleted ? "" : m.text,
            intent: isDeleted ? undefined : m.intent,
            status: m.sender === "me" ? "sent" : "delivered",
            version: 1,
            tombstoned: isDeleted,
            retryCount: 0,
            createdAt: m.createdAt,
            updatedAt: m.createdAt,
          });
        }
        syncUiFromStore();
      } else {
        chatStoreRef.current.clear();
        syncUiFromStore();
      }
    } catch (err) {
      chatStoreRef.current.clear();
      syncUiFromStore();
      setLoadError(
        err instanceof Error ? err.message : "Could not load conversation history."
      );
    }
  }, [conversationId, isDemo, syncUiFromStore]);

  useEffect(() => {
    void loadConversationData();
  }, [loadConversationData]);

  useEffect(() => {
    if (config.demo || isDemo || !session || !conversationId) {
      return;
    }

    let cancelled = false;
    const realtime = new AuraRealtimeClient();
    let localChatService: ChatService | null = null;

    void (async () => {
      const [tokens, privateKeyB64] = await Promise.all([
        getSessionTokens().catch(() => null),
        getPrivateKeyB64().catch(() => null),
      ]);
      if (cancelled || !tokens?.accessToken || !privateKeyB64) {
        return;
      }

      const api = new AuraApiClient(session.deviceId, tokens.accessToken, config.apiBaseUrl);
      const accountStore = openAccountStore(session.userId);
      apiClientRef.current = api;

      const chatService = createChatService({
        accountStore,
        chatStore: chatStoreRef.current,
        currentUserId: session.userId,
        currentDeviceId: session.deviceId,
        getPeerKeyBundle: (convId) => api.getPeerIdentityKey(convId),
        encryptMessage: (input) =>
          envelopeAdapter.encryptMessageEnvelope(
            input.conversationId,
            input.clientMsgId,
            input.senderDeviceId,
            input.peerPublicKeyB64,
            input.payload
          ),
        decryptEvent: (event) =>
          envelopeAdapter.decryptMessageEnvelope(
            {
              conversationId: event.conversationId,
              clientMsgId: event.clientMsgId,
              senderDeviceId: event.senderDeviceId,
              cipherVersion: event.cipherVersion,
              ciphertextB64: event.ciphertextB64,
              nonceB64: event.nonceB64,
              authTagB64: event.authTagB64,
              keyId: event.keyId,
              createdAtClient: event.createdAt,
            },
            privateKeyB64
          ),
        sendEnvelope: (envelope: EncryptedEnvelopeDTO, options) =>
          api.sendEnvelope(envelope, options),
        syncEvents: (convId, afterSeq, options) =>
          api.syncMessageEvents(convId, afterSeq, 50, options),
      });

      localChatService = chatService;
      chatServiceRef.current = chatService;

      const persistAndSendReceipts = async (events: MessageEventDTO[]) => {
        if (cancelled) return;
        const shareReadReceipts = await getPrivacyPref("shareReadReceipts").catch(() => true);
        for (const event of events) {
          if (event.conversationId !== conversationId) continue;
          const stored = chatStoreRef.current.findMessage(conversationId, {
            serverId: event.messageId,
            clientMsgId: event.clientMsgId,
          });
          if (stored) {
            void saveLocalMessage({
              id: stored.serverId ?? stored.clientMsgId,
              conversationId,
              sender: stored.sender,
              text: stored.tombstoned ? "Message deleted" : stored.text,
              intent: stored.tombstoned ? undefined : stored.intent,
              createdAt: stored.createdAt,
            }).catch(() => {});
          }
          if (event.senderUserId !== session.userId && event.eventType === "create") {
            void api.recordReceipt(event.messageId, "delivered", shareReadReceipts).catch(() => {});
            void api.recordReceipt(event.messageId, "read", shareReadReceipts).catch(() => {});
          }
        }
      };

      const reconcileBatch = async (events: MessageEventDTO[]) => {
        if (cancelled || events.length === 0) return;
        try {
          const result = await chatService.reconcileEvents(conversationId, events);
          if (cancelled) return;
          syncUiFromStore();
          await persistAndSendReceipts(events);
          if (result.resyncRequired) {
            setStatusMessage("Some earlier messages could not be synced yet.");
          }
        } catch {
          // Ignore envelopes encrypted for another device key or transient sync errors.
        }
      };

      try {
        realtime.connect(
          config.socketUrl,
          tokens.accessToken,
          session.userId,
          conversationId,
          privateKeyB64,
          {
            onMessage: () => {},
            onMessageEvent: (event) => {
              void reconcileBatch([event]);
            },
          }
        );
        setIsOffline(false);

        const afterSeq = chatStoreRef.current.getLastAppliedEventSeq(conversationId);
        const syncRes = await api.syncMessageEvents(conversationId, afterSeq, 50);
        if (!cancelled && syncRes.events.length > 0) {
          await reconcileBatch(syncRes.events);
        }
        if (!cancelled) {
          await chatService.flushOutbox(conversationId);
          syncUiFromStore();
        }
      } catch {
        if (!cancelled) {
          setIsOffline(true);
        }
      }
    })();

    return () => {
      cancelled = true;
      localChatService?.cancelForSessionChange();
      if (chatServiceRef.current === localChatService) {
        chatServiceRef.current = null;
      }
      apiClientRef.current = null;
      realtime.disconnect();
    };
  }, [
    config.apiBaseUrl,
    config.demo,
    config.socketUrl,
    conversationId,
    isDemo,
    session,
    syncUiFromStore,
  ]);

  const contactKey = conversationId || "default";

  const handleDraftChange = useCallback(
    (nextText: string) => {
      setDraft(nextText);
      const analysis = detectAmbiguityLocally(nextText, contactKey, suppressionState);
      setSafetyHoldActive(analysis.safetyHold);
      setIntentState((prev) => {
        const updated = updateDraftText(prev, nextText);
        if (analysis.safetyHold) {
          return setSuggestedIntent(updated, undefined, nextText, true);
        }
        if (analysis.isAmbiguous && !analysis.suppressedByUser && analysis.suggestedIntents.length > 0) {
          return setSuggestedIntent(updated, analysis.suggestedIntents[0], nextText, false);
        }
        return setSuggestedIntent(updated, undefined, nextText, false);
      });
    },
    [contactKey, suppressionState]
  );

  const handleConfirmSuggestedIntent = useCallback(() => {
    setIntentState((prev) => {
      if (!prev.suggested || safetyHoldActive) return prev;
      return confirmIntent(prev, prev.suggested, "suggestion_accepted");
    });
  }, [safetyHoldActive]);

  const handleDismissSuggestion = useCallback(() => {
    const result = dismissSuggestion(intentState, contactKey, draft, suppressionState);
    setIntentState(result.state);
    setSuppressionState(result.suppressionState);
    if (session || isDemo) {
      void incrementLocalSuppression(contactKey, draft).catch(() => {});
    }
    if (result.suppressed) {
      setStatusMessage("Suggestion muted locally for this phrase.");
    }
  }, [contactKey, draft, intentState, isDemo, session, suppressionState]);

  const handleSendOrEdit = useCallback(async () => {
    const trimmed = draft.trim();
    if (!trimmed || !conversationId) return;

    const draftPayload = buildPayload(trimmed, intentState);

    if (editingMessageId) {
      const target = chatStoreRef.current.findMessage(conversationId, {
        serverId: editingMessageId,
        clientMsgId: editingMessageId,
      });
      const editedAt = Date.now();
      chatStoreRef.current.upsertMessage({
        clientMsgId: target?.clientMsgId ?? editingMessageId,
        serverId: target?.serverId ?? editingMessageId,
        conversationId,
        sender: target?.sender ?? "me",
        senderUserId: target?.senderUserId ?? session?.userId,
        senderDeviceId: target?.senderDeviceId ?? session?.deviceId,
        text: draftPayload.text,
        intent: draftPayload.intent,
        replyToMessageId: target?.replyToMessageId,
        status: target?.status ?? "sent",
        eventSeq: target?.eventSeq,
        version: (target?.version ?? 1) + 1,
        tombstoned: false,
        retryCount: target?.retryCount ?? 0,
        createdAt: target?.createdAt ?? editedAt,
        updatedAt: editedAt,
      });
      syncUiFromStore();

      if (session || isDemo) {
        void saveLocalMessage({
          id: editingMessageId,
          conversationId,
          sender: target?.sender ?? "me",
          text: draftPayload.text,
          intent: draftPayload.intent,
          createdAt: target?.createdAt ?? editedAt,
        }).catch(() => {});
      }

      let remoteNotice = "Message updated.";
      if (!isDemo && session) {
        const client =
          apiClientRef.current ??
          (await getSessionTokens()
            .then((t) =>
              t?.accessToken
                ? new AuraApiClient(session.deviceId, t.accessToken, config.apiBaseUrl)
                : null
            )
            .catch(() => null));
        if (client) {
          try {
            const peerKey = await client.getPeerIdentityKey(conversationId);
            if (!peerKey) {
              throw new Error("Peer key unavailable");
            }
            const editPayload = buildMessageDraft({
              messageId: editingMessageId,
              text: draftPayload.text,
              intent: draftPayload.intent,
              iconKey: draftPayload.intent,
            });
            const encrypted = await envelopeAdapter.encryptMessageEnvelope(
              conversationId,
              editingMessageId,
              session.deviceId,
              peerKey,
              {
                ...editPayload,
                subtype: "edit_revision",
                editedAt: new Date().toISOString(),
              }
            );
            await client.editMessage(editingMessageId, {
              ciphertextB64: encrypted.ciphertextB64,
              nonceB64: encrypted.nonceB64,
              authTagB64: encrypted.authTagB64,
              keyId: encrypted.keyId,
            });
            setIsOffline(false);
          } catch {
            setIsOffline(true);
            remoteNotice = "Updated locally; remote sync unavailable while offline.";
          }
        } else {
          remoteNotice = "Updated locally; sign in again to sync remotely.";
        }
      }

      setEditingMessageId(undefined);
      setDraft("");
      setSafetyHoldActive(false);
      setIntentState(clearIntent(intentState));
      setStatusMessage(remoteNotice);
      return;
    }

    const messageId = createMessageId();
    const createdAt = Date.now();
    const currentReplyTo = replyToMessageId;

    setDraft("");
    setSafetyHoldActive(false);
    setIntentState(clearIntent(intentState));
    setReplyToMessageId(undefined);
    setStatusMessage(null);

    const activeChatService = chatServiceRef.current;
    if (!isDemo && session && activeChatService) {
      try {
        await activeChatService.sendDraft(conversationId, {
          text: draftPayload.text,
          intent: draftPayload.intent,
          clientMsgId: messageId,
          replyToMessageId: currentReplyTo,
        });
        syncUiFromStore();

        await activeChatService.flushOutbox(conversationId);
        syncUiFromStore();

        const finalMsg = chatStoreRef.current.findMessage(conversationId, {
          clientMsgId: messageId,
        });
        if (finalMsg?.status === "sent" || finalMsg?.status === "delivered" || finalMsg?.status === "read") {
          setIsOffline(false);
        } else if (finalMsg?.status === "failed") {
          setStatusMessage(finalMsg.errorMessage ?? "Message failed to send.");
        } else {
          setIsOffline(true);
          setStatusMessage("Queued locally; will retry when online.");
        }
      } catch (err) {
        syncUiFromStore();
        setIsOffline(true);
        setStatusMessage(
          err instanceof Error ? err.message : "Queued locally; will retry when online."
        );
      }
      return;
    }

    chatStoreRef.current.upsertMessage({
      clientMsgId: messageId,
      serverId: messageId,
      conversationId,
      sender: "me",
      senderUserId: session?.userId,
      senderDeviceId: session?.deviceId,
      text: draftPayload.text,
      intent: draftPayload.intent,
      replyToMessageId: currentReplyTo,
      status: isDemo ? "sent" : "pending",
      version: 1,
      tombstoned: false,
      retryCount: 0,
      createdAt,
      updatedAt: createdAt,
    });
    syncUiFromStore();

    if (session || isDemo) {
      void saveLocalMessage({
        id: messageId,
        conversationId,
        sender: "me",
        text: draftPayload.text,
        intent: draftPayload.intent,
        createdAt,
      }).catch(() => {});
    }
  }, [
    config.apiBaseUrl,
    conversationId,
    draft,
    editingMessageId,
    intentState,
    isDemo,
    replyToMessageId,
    session,
    syncUiFromStore,
  ]);

  const handleRetryMessage = useCallback(
    async (clientMsgId: string) => {
      const activeChatService = chatServiceRef.current;
      if (!conversationId || !activeChatService) return;

      const existingMsg = chatStoreRef.current.findMessage(conversationId, { clientMsgId });
      if (!existingMsg) return;

      const existingOutbox = chatStoreRef.current
        .getOutbox(conversationId)
        .find((entry) => entry.clientMsgId === clientMsgId);
      if (existingOutbox) {
        chatStoreRef.current.upsertOutboxEntry({
          ...existingOutbox,
          status: "pending",
          nextRetryAt: undefined,
          nonRetryable: undefined,
          lastErrorStatus: undefined,
          updatedAt: Date.now(),
        });
      }
      chatStoreRef.current.upsertMessage({
        ...existingMsg,
        status: "pending",
        errorCode: undefined,
        errorMessage: undefined,
        nextRetryAt: undefined,
        updatedAt: Date.now(),
      });
      syncUiFromStore();

      await activeChatService.flushOutbox(conversationId);
      syncUiFromStore();

      const updated = chatStoreRef.current.findMessage(conversationId, { clientMsgId });
      if (updated?.status === "sent" || updated?.status === "delivered" || updated?.status === "read") {
        setIsOffline(false);
        setStatusMessage("Message sent.");
      } else if (updated?.status === "failed") {
        setStatusMessage(updated.errorMessage ?? "Retry failed.");
      } else {
        setIsOffline(true);
        setStatusMessage("Still offline; message remains queued.");
      }
    },
    [conversationId, syncUiFromStore]
  );

  const handleRetrySync = useCallback(async () => {
    const activeChatService = chatServiceRef.current;
    const api = apiClientRef.current;
    if (!conversationId || !activeChatService) return;

    const now = Date.now();
    for (const entry of chatStoreRef.current.getOutbox(conversationId)) {
      if (entry.nextRetryAt !== undefined && entry.nextRetryAt > now) {
        chatStoreRef.current.upsertOutboxEntry({
          ...entry,
          nextRetryAt: undefined,
          updatedAt: now,
        });
      }
    }

    try {
      await activeChatService.flushOutbox(conversationId);
      if (api) {
        const afterSeq = chatStoreRef.current.getLastAppliedEventSeq(conversationId);
        const syncRes = await api.syncMessageEvents(conversationId, afterSeq, 50);
        if (syncRes.events.length > 0) {
          await activeChatService.reconcileEvents(conversationId, syncRes.events);
        }
      }
      syncUiFromStore();
      setIsOffline(false);
      setStatusMessage("Synced.");
    } catch {
      syncUiFromStore();
      setIsOffline(true);
      setStatusMessage("Still offline; queued messages are safe locally.");
    }
  }, [conversationId, syncUiFromStore]);

  const handleDelete = useCallback(async (messageId: string) => {
    const target = chatStoreRef.current.findMessage(conversationId, {
      serverId: messageId,
      clientMsgId: messageId,
    });
    const now = Date.now();
    chatStoreRef.current.upsertMessage({
      clientMsgId: target?.clientMsgId ?? messageId,
      serverId: target?.serverId ?? messageId,
      conversationId,
      sender: target?.sender ?? "me",
      senderUserId: target?.senderUserId ?? session?.userId,
      senderDeviceId: target?.senderDeviceId ?? session?.deviceId,
      text: "",
      intent: undefined,
      status: target?.status ?? "sent",
      eventSeq: target?.eventSeq,
      version: (target?.version ?? 1) + 1,
      tombstoned: true,
      deletedAt: new Date(now).toISOString(),
      retryCount: target?.retryCount ?? 0,
      createdAt: target?.createdAt ?? now,
      updatedAt: now,
    });
    if (target) {
      chatStoreRef.current.removeOutboxEntry(conversationId, target.clientMsgId);
    }
    syncUiFromStore();

    if ((session || isDemo) && conversationId) {
      void saveLocalMessage({
        id: messageId,
        conversationId,
        sender: target?.sender ?? "me",
        text: "Message deleted",
        intent: undefined,
        createdAt: target?.createdAt ?? now,
      }).catch(() => {});
    }
    if (editingMessageId === messageId) {
      setEditingMessageId(undefined);
      setDraft("");
    }

    let remoteNotice = "Message deleted.";
    if (!isDemo && session) {
      const client =
        apiClientRef.current ??
        (await getSessionTokens()
          .then((t) =>
            t?.accessToken
              ? new AuraApiClient(session.deviceId, t.accessToken, config.apiBaseUrl)
              : null
          )
          .catch(() => null));
      if (client) {
        try {
          await client.deleteMessage(messageId);
          setIsOffline(false);
        } catch {
          setIsOffline(true);
          remoteNotice = "Deleted locally; remote delete unavailable while offline.";
        }
      } else {
        remoteNotice = "Deleted locally; sign in again to sync remotely.";
      }
    }
    setStatusMessage(remoteNotice);
  }, [config.apiBaseUrl, conversationId, editingMessageId, isDemo, session, syncUiFromStore]);

  const handleRequestClarification = useCallback(() => {
    if (!conversationId) return;
    const now = Date.now();
    if (!canRequestClarification(cooldownState, conversationId, now)) {
      setStatusMessage("Please wait before asking for clarification again.");
      return;
    }

    const nextCooldown = recordClarificationRequest(cooldownState, conversationId, now);
    setCooldownState(nextCooldown);

    const messageId = createMessageId();
    clarificationIdsRef.current.add(messageId);
    chatStoreRef.current.upsertMessage({
      clientMsgId: messageId,
      serverId: messageId,
      conversationId,
      sender: "me",
      senderUserId: session?.userId,
      senderDeviceId: session?.deviceId,
      text: CLARIFY_TEMPLATES[0],
      status: "sent",
      version: 1,
      tombstoned: false,
      retryCount: 0,
      createdAt: now,
      updatedAt: now,
    });
    syncUiFromStore();
    setStatusMessage("Clarification check added.");
  }, [conversationId, cooldownState, session, syncUiFromStore]);

  const handleSilentDecline = useCallback(
    (messageId: string) => {
      const { state } = declineClarificationSilently(dismissedState, messageId);
      setDismissedState(state);
      setStatusMessage("Clarification dismissed silently.");
    },
    [dismissedState]
  );

  const clarifyAllowed = conversationId ? canRequestClarification(cooldownState, conversationId) : false;

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back to chats"
          onPress={() => router.back()}
          style={styles.headerButton}
        >
          <Text style={styles.headerButtonText}>Back</Text>
        </Pressable>
        <Text
          accessibilityRole="header"
          style={styles.headerTitle}
          numberOfLines={1}
        >
          {conversationId ? `Conversation ${conversationId.slice(0, 8)}` : "Conversation"}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Request clarification"
          accessibilityState={{ disabled: !clarifyAllowed }}
          disabled={!clarifyAllowed}
          onPress={handleRequestClarification}
          style={[styles.headerButton, !clarifyAllowed && styles.disabledButton]}
        >
          <Text style={styles.headerButtonText}>Clarify</Text>
        </Pressable>
      </View>

      {isOffline ? (
        <View style={styles.bannerWrap}>
          <OfflineBanner
            message={
              isDemo
                ? "Offline demo mode. Messages stay on this device."
                : pendingCount > 0
                  ? `Offline. ${pendingCount} queued message${pendingCount === 1 ? "" : "s"} waiting to sync.`
                  : "Offline. Local changes will need a connection to sync."
            }
          />
          {!isDemo && pendingCount > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Retry syncing queued messages"
              onPress={() => void handleRetrySync()}
              style={styles.retrySyncButton}
            >
              <Text style={styles.retrySyncText}>Retry sync</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {statusMessage ? (
        <Text accessibilityLiveRegion="polite" style={styles.statusBanner}>
          {statusMessage}
        </Text>
      ) : null}

      <ScrollView contentContainerStyle={styles.messagesContainer}>
        {loadError ? (
          <ErrorState
            message={loadError}
            retryLabel="Retry"
            onRetry={() => void loadConversationData()}
          />
        ) : messages.length === 0 ? (
          <View style={styles.emptyState}>
            <Text style={styles.emptyTitle}>No messages yet</Text>
            <Text style={styles.emptyBody}>
              Send a message below. Intent labels are always optional and sender-approved.
            </Text>
          </View>
        ) : (
          messages.map((msg) => {
            const isDismissed = dismissedState.dismissedIds[msg.id] === true;
            if (msg.isClarificationRequest && msg.sender === "peer" && isDismissed) {
              return null;
            }
            const statusLabel = msg.status ? formatMessageStatusLabel(msg.status) : null;
            const labelParts = [
              msg.sender === "me" ? "You" : "Peer",
              msg.deleted ? "deleted message" : msg.text,
              msg.intent ? `intent ${msg.intent}` : null,
              msg.edited ? "edited" : null,
              statusLabel ? `status ${statusLabel}` : null,
            ].filter(Boolean);

            return (
              <View
                key={msg.clientMsgId}
                accessible
                accessibilityLabel={labelParts.join(", ")}
                style={[styles.bubble, msg.sender === "me" ? styles.myBubble : styles.peerBubble]}
              >
                {msg.replyToMessageId ? (
                  <Text style={styles.replyTag}>Replying to previous message</Text>
                ) : null}
                <Text style={[styles.messageText, msg.deleted && styles.deletedText]}>
                  {msg.text}
                </Text>
                <View style={styles.metaRow}>
                  {msg.intent ? <Text style={styles.metaChip}>{msg.intent}</Text> : null}
                  {msg.edited ? <Text style={styles.metaText}>Edited</Text> : null}
                  {statusLabel ? (
                    <Text
                      style={[
                        styles.metaText,
                        msg.status === "read" && styles.readReceiptText,
                        msg.status === "failed" && styles.failedReceiptText,
                      ]}
                    >
                      {statusLabel}
                    </Text>
                  ) : null}
                </View>

                {!msg.deleted ? (
                  <View style={styles.actionsRow}>
                    {msg.sender === "me" && canRetryMessageStatus(msg.status) && msg.status === "failed" ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Retry sending failed message"
                        onPress={() => void handleRetryMessage(msg.clientMsgId)}
                      >
                        <Text style={styles.actionText}>Retry</Text>
                      </Pressable>
                    ) : null}
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Reply to message"
                      onPress={() => setReplyToMessageId(msg.id)}
                    >
                      <Text style={styles.actionText}>Reply</Text>
                    </Pressable>
                    {msg.sender === "me" ? (
                      <>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel="Edit message"
                          onPress={() => {
                            setEditingMessageId(msg.id);
                            setDraft(msg.text);
                            setSafetyHoldActive(false);
                            setIntentState(
                              msg.intent
                                ? confirmIntent(createDraftIntent(), msg.intent, "manual")
                                : createDraftIntent()
                            );
                          }}
                        >
                          <Text style={styles.actionText}>Edit</Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel="Delete message"
                          onPress={() => void handleDelete(msg.id)}
                        >
                          <Text style={[styles.actionText, styles.deleteActionText]}>Delete</Text>
                        </Pressable>
                      </>
                    ) : null}
                    {msg.sender === "peer" && msg.isClarificationRequest ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Decline clarification silently"
                        onPress={() => handleSilentDecline(msg.id)}
                      >
                        <Text style={styles.actionText}>Dismiss silently</Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}
              </View>
            );
          })
        )}
      </ScrollView>

      <View style={styles.composer}>
        {replyToMessageId ? (
          <View style={styles.contextBar}>
            <Text style={styles.contextText}>Replying to message</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Cancel reply"
              onPress={() => setReplyToMessageId(undefined)}
            >
              <Text style={styles.contextCancel}>Cancel</Text>
            </Pressable>
          </View>
        ) : null}
        {editingMessageId ? (
          <View style={styles.contextBar}>
            <Text style={styles.contextText}>Editing message</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Cancel edit"
              onPress={() => {
                setEditingMessageId(undefined);
                setDraft("");
                setSafetyHoldActive(false);
                setIntentState(createDraftIntent());
              }}
            >
              <Text style={styles.contextCancel}>Cancel</Text>
            </Pressable>
          </View>
        ) : null}

        {!safetyHoldActive && intentState.suggested ? (
          <View style={styles.suggestionBar} accessibilityLiveRegion="polite">
            <Text style={styles.suggestionText}>
              Suggested: {intentState.suggested} (optional, private until accepted)
            </Text>
            <View style={styles.suggestionActions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Accept suggested intent ${intentState.suggested}`}
                onPress={handleConfirmSuggestedIntent}
                style={styles.suggestionConfirmChip}
              >
                <Text style={styles.suggestionConfirmText}>Accept</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Dismiss suggested intent ${intentState.suggested}`}
                onPress={handleDismissSuggestion}
                style={styles.suggestionDismissChip}
              >
                <Text style={styles.suggestionDismissText}>Dismiss</Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.intentsRow}>
          {intentState.confirmed ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Clear confirmed intent ${intentState.confirmed}`}
              onPress={() => setIntentState((prev) => clearIntent(prev))}
              style={styles.intentClearChip}
            >
              <Text style={styles.intentClearText}>Clear</Text>
            </Pressable>
          ) : null}
          {OPTIONAL_INTENTS.map((item) => {
            const active = intentState.confirmed === item.label;
            return (
              <Pressable
                key={item.label}
                accessibilityRole="button"
                accessibilityLabel={`Optional intent ${item.display}`}
                accessibilityState={{ selected: active }}
                onPress={() =>
                  setIntentState((prev) =>
                    active ? clearIntent(prev) : confirmIntent(prev, item.label, "manual")
                  )
                }
                style={[styles.intentChip, active && styles.intentChipActive]}
              >
                <Text style={[styles.intentChipText, active && styles.intentChipTextActive]}>
                  {item.display}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        <View style={styles.inputRow}>
          <TextInput
            accessibilityLabel="Message input"
            placeholder="Write a message..."
            placeholderTextColor={colors.textMuted}
            value={draft}
            onChangeText={handleDraftChange}
            style={styles.input}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={editingMessageId ? "Save edited message" : "Send message"}
            onPress={() => void handleSendOrEdit()}
            style={styles.sendButton}
          >
            <Text style={styles.sendButtonText}>{editingMessageId ? "Save" : "Send"}</Text>
          </Pressable>
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.md + 2,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  headerButton: {
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: spacing.xs + 2,
    borderRadius: radii.md - 2,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
  },
  disabledButton: { opacity: 0.45 },
  headerButtonText: { color: colors.text, fontSize: typography.caption.fontSize, fontWeight: "600" },
  headerTitle: {
    color: colors.text,
    fontSize: typography.heading.fontSize - 2,
    fontWeight: "700",
    flex: 1,
    textAlign: "center",
    marginHorizontal: spacing.sm,
  },
  bannerWrap: {
    paddingHorizontal: spacing.md + 2,
    paddingTop: spacing.sm,
    gap: spacing.xs,
  },
  retrySyncButton: {
    alignSelf: "flex-start",
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radii.md - 2,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
  },
  retrySyncText: {
    color: colors.accentLavender,
    fontSize: typography.caption.fontSize - 1,
    fontWeight: "600",
  },
  statusBanner: {
    color: colors.accentLavender,
    backgroundColor: colors.surface,
    fontSize: typography.caption.fontSize - 1,
    paddingHorizontal: spacing.md + 2,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  messagesContainer: { padding: spacing.md + 2, gap: spacing.sm + 2, flexGrow: 1 },
  emptyState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.xxl + spacing.lg,
  },
  emptyTitle: { color: colors.text, fontSize: typography.heading.fontSize - 2, fontWeight: "600", marginBottom: spacing.xs + 2 },
  emptyBody: { color: colors.textMuted, fontSize: typography.caption.fontSize, textAlign: "center" },
  bubble: { borderRadius: radii.lg, padding: spacing.md, maxWidth: "84%", borderWidth: 1 },
  myBubble: { alignSelf: "flex-end", backgroundColor: colors.surfaceElevated, borderColor: colors.accentLavender },
  peerBubble: { alignSelf: "flex-start", backgroundColor: colors.surface, borderColor: colors.border },
  replyTag: { color: colors.accentLavender, fontSize: 11, marginBottom: spacing.xs },
  messageText: { color: colors.text, fontSize: typography.body.fontSize },
  deletedText: { color: colors.textMuted, fontStyle: "italic" },
  metaRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginTop: spacing.xs + 2 },
  metaChip: {
    color: colors.textOnAccent,
    backgroundColor: colors.accent,
    borderRadius: radii.sm,
    paddingHorizontal: spacing.xs + 2,
    paddingVertical: 2,
    fontSize: 11,
    fontWeight: "600",
  },
  metaText: { color: colors.textMuted, fontSize: 11 },
  readReceiptText: { color: colors.accentLavender, fontWeight: "600" },
  failedReceiptText: { color: colors.danger, fontWeight: "600" },
  actionsRow: { flexDirection: "row", gap: spacing.md, marginTop: spacing.sm },
  actionText: { color: colors.accentLavender, fontSize: 12, fontWeight: "600" },
  deleteActionText: { color: colors.danger },
  composer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    padding: spacing.md,
    gap: spacing.sm,
    backgroundColor: colors.surface,
  },
  contextBar: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: spacing.xs },
  contextText: { color: colors.textMuted, fontSize: 12 },
  contextCancel: { color: colors.danger, fontSize: 12, fontWeight: "600" },
  intentsRow: { flexGrow: 0 },
  suggestionBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: colors.surfaceElevated,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: spacing.xs + 2,
    gap: spacing.sm,
  },
  suggestionText: { color: colors.text, fontSize: 12, flex: 1 },
  suggestionActions: { flexDirection: "row", gap: spacing.xs + 2 },
  suggestionConfirmChip: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.md - 2,
    backgroundColor: colors.accent,
  },
  suggestionConfirmText: { color: colors.textOnAccent, fontSize: 12, fontWeight: "600" },
  suggestionDismissChip: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.md - 2,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  suggestionDismissText: { color: colors.textMuted, fontSize: 12 },
  intentClearChip: {
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: spacing.xs + 1,
    borderRadius: radii.pill,
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.danger,
    marginRight: spacing.sm,
  },
  intentClearText: { color: colors.danger, fontSize: 12, fontWeight: "600" },
  intentChip: {
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: spacing.xs + 1,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    marginRight: spacing.sm,
  },
  intentChipActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  intentChipText: { color: colors.textMuted, fontSize: 12 },
  intentChipTextActive: { color: colors.textOnAccent, fontWeight: "600" },
  inputRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  input: {
    flex: 1,
    backgroundColor: colors.background,
    color: colors.text,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    fontSize: typography.body.fontSize,
  },
  sendButton: {
    backgroundColor: colors.accent,
    borderRadius: radii.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm + 2,
  },
  sendButtonText: { color: colors.textOnAccent, fontWeight: "700", fontSize: typography.button.fontSize },
});
