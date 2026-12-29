import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { CLARIFY_TEMPLATES, type IntentLabel, type MessageEventDTO } from "@aura/contracts";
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
  incrementLocalSuppression,
  loadConversationMessages,
  loadSuppressionState,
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

interface ConversationMessage {
  id: string;
  sender: "me" | "peer";
  text: string;
  intent?: IntentLabel;
  replyToMessageId?: string;
  edited?: boolean;
  deleted?: boolean;
  isClarificationRequest?: boolean;
  receiptStatus?: "sent" | "delivered" | "read" | "suppressed";
  createdAt?: number;
}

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
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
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
  const messageIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const ids = new Set<string>();
    for (const m of messages) {
      ids.add(m.id);
    }
    messageIdsRef.current = ids;
  }, [messages]);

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
        setMessages(
          storedMessages.map((m) => ({
            id: m.id,
            sender: m.sender,
            text: m.text,
            intent: m.intent,
            deleted: m.text === "Message deleted",
            receiptStatus: m.sender === "me" ? "sent" : undefined,
            createdAt: m.createdAt,
          }))
        );
      } else {
        setMessages([]);
      }
    } catch (err) {
      setMessages([]);
      setLoadError(
        err instanceof Error ? err.message : "Could not load conversation history."
      );
    }
  }, [conversationId, isDemo]);

  useEffect(() => {
    void loadConversationData();
  }, [loadConversationData]);

  useEffect(() => {
    if (config.demo || isDemo || !session || !conversationId) {
      return;
    }

    let cancelled = false;
    const realtime = new AuraRealtimeClient();

    void (async () => {
      const [tokens, privateKeyB64] = await Promise.all([
        getSessionTokens().catch(() => null),
        getPrivateKeyB64().catch(() => null),
      ]);
      if (cancelled || !tokens?.accessToken || !privateKeyB64) {
        return;
      }

      const api = new AuraApiClient(session.deviceId, tokens.accessToken, config.apiBaseUrl);

      const handleMessageEvent = async (event: MessageEventDTO) => {
        if (cancelled || event.conversationId !== conversationId) return;

        const isSelf = event.senderUserId === session.userId;
        const sender: "me" | "peer" = isSelf ? "me" : "peer";
        const createdAt = Date.parse(event.createdAt) || Date.now();

        if (event.eventType === "tombstone") {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === event.messageId || m.id === event.clientMsgId
                ? { ...m, text: "Message deleted", intent: undefined, deleted: true }
                : m
            )
          );
          void saveLocalMessage({
            id: event.messageId,
            conversationId,
            sender,
            text: "Message deleted",
            intent: undefined,
            createdAt,
          }).catch(() => {});
          return;
        }

        // Ignore own duplicate create events already present locally.
        if (
          event.eventType === "create" &&
          (messageIdsRef.current.has(event.messageId) ||
            messageIdsRef.current.has(event.clientMsgId))
        ) {
          return;
        }

        let decrypted;
        try {
          decrypted = await envelopeAdapter.decryptMessageEnvelope(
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
          );
        } catch {
          // Ignore envelopes encrypted for another device key.
          return;
        }
        if (cancelled) return;

        const nextIntent = decrypted.intent?.label;
        const isEdit = event.eventType === "edit";

        messageIdsRef.current.add(event.messageId);
        setMessages((prev) => {
          const exists = prev.some(
            (m) => m.id === event.messageId || m.id === event.clientMsgId
          );
          if (exists) {
            if (!isEdit) return prev;
            return prev.map((m) =>
              m.id === event.messageId || m.id === event.clientMsgId
                ? {
                    ...m,
                    id: event.messageId,
                    text: decrypted.text,
                    intent: nextIntent,
                    edited: true,
                    deleted: false,
                  }
                : m
            );
          }
          return [
            ...prev,
            {
              id: event.messageId,
              sender,
              text: decrypted.text,
              intent: nextIntent,
              replyToMessageId: decrypted.replyToMessageId,
              edited: isEdit || undefined,
              receiptStatus: isSelf ? "sent" : undefined,
              createdAt,
            },
          ];
        });

        void saveLocalMessage({
          id: event.messageId,
          conversationId,
          sender,
          text: decrypted.text,
          intent: nextIntent,
          createdAt,
        }).catch(() => {});

        if (!isSelf && event.eventType === "create") {
          const shareReadReceipts = await getPrivacyPref("shareReadReceipts").catch(() => true);
          void api.recordReceipt(event.messageId, "delivered", shareReadReceipts).catch(() => {});
          void api.recordReceipt(event.messageId, "read", shareReadReceipts).catch(() => {});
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
              void handleMessageEvent(event);
            },
          }
        );
        setIsOffline(false);
      } catch {
        setIsOffline(true);
      }
    })();

    return () => {
      cancelled = true;
      realtime.disconnect();
    };
  }, [config.apiBaseUrl, config.demo, config.socketUrl, conversationId, isDemo, session]);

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
      const target = messages.find((m) => m.id === editingMessageId);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === editingMessageId
            ? { ...m, text: draftPayload.text, edited: true, intent: draftPayload.intent }
            : m
        )
      );
      if (session || isDemo) {
        void saveLocalMessage({
          id: editingMessageId,
          conversationId,
          sender: target?.sender ?? "me",
          text: draftPayload.text,
          intent: draftPayload.intent,
          createdAt: target?.createdAt ?? Date.now(),
        }).catch(() => {});
      }

      let remoteNotice = "Message updated.";
      if (!isDemo && session) {
        const tokens = await getSessionTokens().catch(() => null);
        if (tokens?.accessToken) {
          try {
            const client = new AuraApiClient(session.deviceId, tokens.accessToken, config.apiBaseUrl);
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
    const payload = buildMessageDraft({
      messageId,
      text: draftPayload.text,
      replyToMessageId,
      intent: draftPayload.intent,
      iconKey: draftPayload.intent,
    });

    const newMsg: ConversationMessage = {
      id: messageId,
      sender: "me",
      text: payload.text,
      intent: payload.intent?.label,
      replyToMessageId: payload.replyToMessageId,
      receiptStatus: "sent",
      createdAt,
    };

    setMessages((prev) => [...prev, newMsg]);
    setDraft("");
    setSafetyHoldActive(false);
    setIntentState(clearIntent(intentState));
    setReplyToMessageId(undefined);
    setStatusMessage(null);

    if (session || isDemo) {
      void saveLocalMessage({
        id: newMsg.id,
        conversationId,
        sender: "me",
        text: newMsg.text,
        intent: newMsg.intent,
        createdAt,
      }).catch(() => {});
    }

    if (!isDemo && session) {
      const tokens = await getSessionTokens().catch(() => null);
      if (tokens?.accessToken) {
        try {
          const client = new AuraApiClient(session.deviceId, tokens.accessToken, config.apiBaseUrl);
          const peerKey = await client.getPeerIdentityKey(conversationId);
          if (peerKey) {
            await client.sendEncryptedMessage(conversationId, messageId, peerKey, payload);
            setIsOffline(false);
          }
        } catch {
          setIsOffline(true);
          setStatusMessage("Saved locally; will retry when online.");
        }
      }
    }
  }, [config.apiBaseUrl, conversationId, draft, editingMessageId, intentState, isDemo, messages, replyToMessageId, session]);

  const handleDelete = useCallback(async (messageId: string) => {
    const target = messages.find((m) => m.id === messageId);
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId ? { ...m, text: "Message deleted", deleted: true, intent: undefined } : m
      )
    );
    if ((session || isDemo) && conversationId) {
      void saveLocalMessage({
        id: messageId,
        conversationId,
        sender: target?.sender ?? "me",
        text: "Message deleted",
        intent: undefined,
        createdAt: target?.createdAt ?? Date.now(),
      }).catch(() => {});
    }
    if (editingMessageId === messageId) {
      setEditingMessageId(undefined);
      setDraft("");
    }

    let remoteNotice = "Message deleted.";
    if (!isDemo && session) {
      const tokens = await getSessionTokens().catch(() => null);
      if (tokens?.accessToken) {
        try {
          const client = new AuraApiClient(session.deviceId, tokens.accessToken, config.apiBaseUrl);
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
  }, [config.apiBaseUrl, conversationId, editingMessageId, isDemo, messages, session]);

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
    const clarifyMsg: ConversationMessage = {
      id: messageId,
      sender: "me",
      text: CLARIFY_TEMPLATES[0],
      isClarificationRequest: true,
      receiptStatus: "sent",
      createdAt: now,
    };
    setMessages((prev) => [...prev, clarifyMsg]);
    setStatusMessage("Clarification check added.");
  }, [conversationId, cooldownState]);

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
                : "Offline. Local changes will need a connection to sync."
            }
          />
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
            const labelParts = [
              msg.sender === "me" ? "You" : "Peer",
              msg.deleted ? "deleted message" : msg.text,
              msg.intent ? `intent ${msg.intent}` : null,
              msg.edited ? "edited" : null,
              msg.receiptStatus ? `status ${msg.receiptStatus}` : null,
            ].filter(Boolean);

            return (
              <View
                key={msg.id}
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
                  {msg.receiptStatus ? (
                    <Text style={styles.metaText}>{msg.receiptStatus}</Text>
                  ) : null}
                </View>

                {!msg.deleted ? (
                  <View style={styles.actionsRow}>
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
