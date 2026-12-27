import { useCallback, useEffect, useState } from "react";
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { CLARIFY_TEMPLATES, type IntentLabel } from "@aura/contracts";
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
  loadConversationMessages,
  saveLocalMessage,
  setActiveAccount,
} from "../../src/storage/localDb";
import { getSessionTokens, getStoredSession, type StoredSession } from "../../src/storage/securePrefs";
import { AuraApiClient } from "../../src/api/client";
import { getClientConfig } from "../../src/config/env";

const API_BASE = getClientConfig().apiBaseUrl;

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
  const params = useLocalSearchParams<{ conversationId?: string }>();
  const conversationId = typeof params.conversationId === "string" ? params.conversationId : "";

  const [session, setSession] = useState<StoredSession | null>(null);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [selectedIntent, setSelectedIntent] = useState<IntentLabel | undefined>();
  const [replyToMessageId, setReplyToMessageId] = useState<string | undefined>();
  const [editingMessageId, setEditingMessageId] = useState<string | undefined>();
  const [cooldownState, setCooldownState] = useState<ClarifyCooldownState>({
    lastRequestedAtByConversation: {},
  });
  const [dismissedState, setDismissedState] = useState<ClarificationLocalState>({
    dismissedIds: {},
  });
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [, setCooldownTick] = useState(0);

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

  useEffect(() => {
    if (!conversationId) return;
    let active = true;
    void (async () => {
      try {
        const storedSession = await getStoredSession();
        if (!active) return;
        setSession(storedSession);
        setActiveAccount(storedSession?.userId ?? null);

        if (storedSession) {
          const storedMessages = await loadConversationMessages(conversationId);
          if (!active) return;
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
      } catch {
        if (active) {
          setMessages([]);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [conversationId]);

  const handleSendOrEdit = useCallback(async () => {
    const trimmed = draft.trim();
    if (!trimmed || !conversationId) return;

    if (editingMessageId) {
      const target = messages.find((m) => m.id === editingMessageId);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === editingMessageId ? { ...m, text: trimmed, edited: true, intent: selectedIntent } : m
        )
      );
      if (session) {
        void saveLocalMessage({
          id: editingMessageId,
          conversationId,
          sender: target?.sender ?? "me",
          text: trimmed,
          intent: selectedIntent,
          createdAt: target?.createdAt ?? Date.now(),
        }).catch(() => {});
      }
      setEditingMessageId(undefined);
      setDraft("");
      setSelectedIntent(undefined);
      setStatusMessage("Message updated.");
      return;
    }

    const messageId = createMessageId();
    const createdAt = Date.now();
    const payload = buildMessageDraft({
      messageId,
      text: trimmed,
      replyToMessageId,
      intent: selectedIntent,
      iconKey: selectedIntent,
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
    setSelectedIntent(undefined);
    setReplyToMessageId(undefined);
    setStatusMessage(null);

    if (session) {
      void saveLocalMessage({
        id: newMsg.id,
        conversationId,
        sender: "me",
        text: newMsg.text,
        intent: newMsg.intent,
        createdAt,
      }).catch(() => {});

      const tokens = await getSessionTokens().catch(() => null);
      if (tokens?.accessToken) {
        try {
          const client = new AuraApiClient(session.deviceId, tokens.accessToken, API_BASE);
          const peerKey = await client.getPeerIdentityKey(conversationId);
          if (peerKey) {
            await client.sendEncryptedMessage(conversationId, messageId, peerKey, payload);
          }
        } catch {
          setStatusMessage("Saved locally; will retry when online.");
        }
      }
    }
  }, [conversationId, draft, editingMessageId, messages, replyToMessageId, selectedIntent, session]);

  const handleDelete = useCallback((messageId: string) => {
    const target = messages.find((m) => m.id === messageId);
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId ? { ...m, text: "Message deleted", deleted: true, intent: undefined } : m
      )
    );
    if (session && conversationId) {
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
    setStatusMessage("Message deleted.");
  }, [conversationId, editingMessageId, messages, session]);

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

      {statusMessage ? (
        <Text accessibilityLiveRegion="polite" style={styles.statusBanner}>
          {statusMessage}
        </Text>
      ) : null}

      <ScrollView contentContainerStyle={styles.messagesContainer}>
        {messages.length === 0 ? (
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
                            setSelectedIntent(msg.intent);
                          }}
                        >
                          <Text style={styles.actionText}>Edit</Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel="Delete message"
                          onPress={() => handleDelete(msg.id)}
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
              }}
            >
              <Text style={styles.contextCancel}>Cancel</Text>
            </Pressable>
          </View>
        ) : null}

        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.intentsRow}>
          {OPTIONAL_INTENTS.map((item) => {
            const active = selectedIntent === item.label;
            return (
              <Pressable
                key={item.label}
                accessibilityRole="button"
                accessibilityLabel={`Optional intent ${item.display}`}
                accessibilityState={{ selected: active }}
                onPress={() => setSelectedIntent(active ? undefined : item.label)}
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
            placeholderTextColor="#7A8291"
            value={draft}
            onChangeText={setDraft}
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
  container: { flex: 1, backgroundColor: "#0F1218" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#242B38",
  },
  headerButton: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: "#1B2230",
  },
  disabledButton: { opacity: 0.45 },
  headerButtonText: { color: "#E6EAF2", fontSize: 13, fontWeight: "600" },
  headerTitle: { color: "#F5F7FA", fontSize: 16, fontWeight: "700", flex: 1, textAlign: "center", marginHorizontal: 8 },
  statusBanner: {
    color: "#B9C4D8",
    backgroundColor: "#18202D",
    fontSize: 12,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  messagesContainer: { padding: 14, gap: 10, flexGrow: 1 },
  emptyState: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 24, paddingVertical: 48 },
  emptyTitle: { color: "#E6EAF2", fontSize: 16, fontWeight: "600", marginBottom: 6 },
  emptyBody: { color: "#8F99AC", fontSize: 13, textAlign: "center" },
  bubble: { borderRadius: 14, padding: 12, maxWidth: "84%" },
  myBubble: { alignSelf: "flex-end", backgroundColor: "#284B7A" },
  peerBubble: { alignSelf: "flex-start", backgroundColor: "#1C2331" },
  replyTag: { color: "#A9B8D0", fontSize: 11, marginBottom: 4 },
  messageText: { color: "#F5F7FA", fontSize: 15 },
  deletedText: { color: "#9AA4B8", fontStyle: "italic" },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 6 },
  metaChip: { color: "#D6E6FF", backgroundColor: "#365F96", borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2, fontSize: 11 },
  metaText: { color: "#9AA4B8", fontSize: 11 },
  actionsRow: { flexDirection: "row", gap: 12, marginTop: 8 },
  actionText: { color: "#C5D4EC", fontSize: 12, fontWeight: "600" },
  deleteActionText: { color: "#F08C8C" },
  composer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "#242B38",
    padding: 12,
    gap: 8,
    backgroundColor: "#121721",
  },
  contextBar: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 4 },
  contextText: { color: "#A9B8D0", fontSize: 12 },
  contextCancel: { color: "#F08C8C", fontSize: 12, fontWeight: "600" },
  intentsRow: { flexGrow: 0 },
  intentChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
    backgroundColor: "#1C2331",
    marginRight: 8,
  },
  intentChipActive: { backgroundColor: "#3D6FB6" },
  intentChipText: { color: "#B9C4D8", fontSize: 12 },
  intentChipTextActive: { color: "#FFFFFF", fontWeight: "600" },
  inputRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  input: {
    flex: 1,
    backgroundColor: "#1B2230",
    color: "#F5F7FA",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
  },
  sendButton: {
    backgroundColor: "#3D6FB6",
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  sendButtonText: { color: "#FFFFFF", fontWeight: "700", fontSize: 14 },
});
