import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { CLARIFY_TEMPLATES, type IntentLabel } from "@aura/contracts";
import type { MappedExpression } from "@aura/avatar-engine";
import {
  detectAmbiguityLocally,
  recordLocalDismissal,
  type LocalSuppressionState,
} from "@aura/emotion-context";
import {
  incrementLocalSuppression,
  loadConversationMessages,
  loadSuppressionState,
  saveLocalMessage,
  setActiveAccount,
} from "../../src/storage/localDb";
import { getPrivateKeyB64, getSessionTokens, getStoredSession, type StoredSession } from "../../src/storage/securePrefs";
import { AuraApiClient } from "../../src/api/client";
import { AuraRealtimeClient } from "../../src/api/socket";
import { LiveExpressionMirror } from "../../src/components/LiveExpressionMirror";
import { getClientConfig } from "../../src/config/env";

const CLIENT_CONFIG = getClientConfig();
const WS_BASE = CLIENT_CONFIG.socketUrl;
const API_BASE = CLIENT_CONFIG.apiBaseUrl;

const DEMO_CONVERSATION_ID = "conv-ananya";
const DEMO_CONTACT_ID = "ananya";

interface LocalMessage {
  id: string;
  sender: "me" | "peer";
  text: string;
  intent?: IntentLabel;
}

const QUICK_INTENTS: Array<{ label: IntentLabel; icon: string; display: string }> = [
  { label: "agreeing", icon: "✓", display: "Agreeing" },
  { label: "reassuring", icon: "◌", display: "Reassuring" },
  { label: "calm", icon: "≈", display: "Calm" },
  { label: "joking", icon: "☺", display: "Joking" },
  { label: "busy", icon: "◷", display: "Busy" },
  { label: "supportive", icon: "♡", display: "Supportive" },
];

export default function ChatsScreen() {
  const router = useRouter();
  const [draft, setDraft] = useState("");
  const [selectedIntent, setSelectedIntent] = useState<IntentLabel | undefined>();
  const [messages, setMessages] = useState<LocalMessage[]>([
    { id: "1", sender: "peer", text: "Are you busy today?" },
    { id: "2", sender: "me", text: "A little busy.", intent: "reassuring" },
  ]);
  const [clarifyCooldown, setClarifyCooldown] = useState(false);
  const [suppression, setSuppression] = useState<LocalSuppressionState>({ dismissals: {} });
  const [cameraMirrorOn, setCameraMirrorOn] = useState(false);
  const [manualOverride, setManualOverride] = useState(false);
  const [session, setSession] = useState<StoredSession | null>(null);
  const realtimeRef = useRef(new AuraRealtimeClient());

  const handleLiveExpression = useCallback(
    (mapped: MappedExpression) => {
      if (!manualOverride) {
        setSelectedIntent(mapped.suggestedIntent);
      }
    },
    [manualOverride]
  );

  useEffect(() => {
    void (async () => {
      try {
        const [storedSess, tokens, privKey] = await Promise.all([
          getStoredSession(),
          getSessionTokens(),
          getPrivateKeyB64(),
        ]);
        setSession(storedSess);
        setActiveAccount(storedSess?.userId ?? null);
        const activeConvId = storedSess?.activeConversationId ?? DEMO_CONVERSATION_ID;
        const [storedMsgs, storedSupp] = await Promise.all([
          loadConversationMessages(activeConvId),
          loadSuppressionState(),
        ]);
        if (storedMsgs.length > 0) {
          setMessages(storedMsgs);
        }
        setSuppression(storedSupp);

        if (storedSess && tokens?.accessToken && privKey) {
          realtimeRef.current.connect(
            WS_BASE,
            tokens.accessToken,
            storedSess.userId,
            activeConvId,
            privKey,
            {
            onMessage: ({ envelope, decrypted }) => {
              const incoming: LocalMessage = {
                id: envelope.id,
                sender: "peer",
                text: decrypted.text,
                intent: decrypted.intent?.label,
              };
              setMessages((prev) =>
                prev.some((m) => m.id === incoming.id) ? prev : [...prev, incoming]
              );
              void saveLocalMessage({
                ...incoming,
                conversationId: activeConvId,
                createdAt: Date.now(),
              }).catch(() => {});
            },
          });
        }
      } catch {
        // Fallback to in-memory seed if SQLite is unavailable in web preview
      }
    })();

    return () => {
      realtimeRef.current.disconnect();
    };
  }, []);

  const ambiguity = useMemo(
    () => detectAmbiguityLocally(draft, DEMO_CONTACT_ID, suppression),
    [draft, suppression]
  );

  function handleSend() {
    const trimmed = draft.trim();
    if (!trimmed) return;
    const msgId = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const activeConvId = session?.activeConversationId ?? DEMO_CONVERSATION_ID;
    const msg: LocalMessage = {
      id: msgId,
      sender: "me",
      text: trimmed,
      intent: selectedIntent,
    };
    setMessages((prev) => [...prev, msg]);
    void saveLocalMessage({
      ...msg,
      conversationId: activeConvId,
      createdAt: Date.now(),
    }).catch(() => {});

    if (session?.activeConversationId && session?.peerUserId) {
      void (async () => {
        try {
          const tokens = await getSessionTokens();
          if (!tokens?.accessToken) return;
          const apiClient = new AuraApiClient(session.deviceId, tokens.accessToken, API_BASE);
          const peerPub = await apiClient.getPeerIdentityKey(session.activeConversationId!);
          if (!peerPub) return;
          await apiClient.sendEncryptedMessage(session.activeConversationId!, msgId, peerPub, {
            schemaVersion: 1,
            subtype: "text",
            messageId: msgId,
            text: trimmed,
            intent: selectedIntent
              ? { label: selectedIntent, source: "user_confirmed", iconKey: selectedIntent }
              : undefined,
          });
        } catch {
          // Queued in localDb outbox if offline
        }
      })();
    }

    setDraft("");
    setSelectedIntent(undefined);
    setManualOverride(false);
  }

  function handleDismissAssist() {
    setSuppression((prev) => recordLocalDismissal(prev, DEMO_CONTACT_ID, draft));
    void incrementLocalSuppression(DEMO_CONTACT_ID, draft).catch(() => {});
  }

  function handleClarify(target: LocalMessage) {
    if (clarifyCooldown) return;
    setMessages((prev) => [
      ...prev,
      {
        id: String(Date.now()),
        sender: "me",
        text: `Clarify "${target.text}": ${CLARIFY_TEMPLATES[0]}`,
      },
    ]);
    setClarifyCooldown(true);
    setTimeout(() => setClarifyCooldown(false), 30_000);
  }

  return (
    <SafeAreaView style={styles.root}>
      <ScrollView contentContainerStyle={styles.list}>
        <Pressable onPress={() => router.push("/onboarding")}>
          <Text style={styles.meta}>
            {session?.activeConversationId
              ? `@${session.handle} • Paired Alpha E2EE`
              : "Ananya (Demo) • Tap here to Register & Pair →"}
          </Text>
        </Pressable>
        {messages.map((m) => (
          <Pressable
            key={m.id}
            onLongPress={() => m.sender === "peer" && handleClarify(m)}
            style={[styles.bubble, m.sender === "me" ? styles.mine : styles.theirs]}
          >
            <Text style={styles.bubbleText}>{m.text}</Text>
            {m.intent ? (
              <Text style={styles.intentTag}>
                {m.intent.charAt(0).toUpperCase() + m.intent.slice(1)} • sender-confirmed
              </Text>
            ) : null}
          </Pressable>
        ))}
      </ScrollView>

      {ambiguity.isAmbiguous ? (
        <View style={styles.assistPill}>
          <Text style={styles.assistText}>AURA Assist (local): {ambiguity.reason}</Text>
          <View style={styles.chipRow}>
            {ambiguity.suggestedIntents.map((label) => (
              <Pressable
                key={label}
                onPress={() => setSelectedIntent(label)}
                style={[styles.chip, selectedIntent === label && styles.chipActive]}
              >
                <Text style={styles.chipText}>{label}</Text>
              </Pressable>
            ))}
            <Pressable onPress={handleDismissAssist} style={styles.chip}>
              <Text style={styles.chipText}>Dismiss</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      <LiveExpressionMirror
        enabled={cameraMirrorOn}
        onToggle={setCameraMirrorOn}
        onExpression={handleLiveExpression}
      />

      <View style={styles.intentBar}>
        {QUICK_INTENTS.map((item) => (
          <Pressable
            key={item.label}
            accessibilityLabel={`Attach intent ${item.display}`}
            onPress={() => {
              setManualOverride(true);
              setSelectedIntent(selectedIntent === item.label ? undefined : item.label);
            }}
            style={[styles.chip, selectedIntent === item.label && styles.chipActive]}
          >
            <Text style={styles.chipText}>
              {item.icon} {item.display}
            </Text>
          </Pressable>
        ))}
      </View>

      <View style={styles.composer}>
        <TextInput
          value={draft}
          onChangeText={setDraft}
          placeholder="Type a message..."
          placeholderTextColor="#8B82B2"
          style={styles.input}
        />
        <Pressable onPress={handleSend} style={styles.sendBtn}>
          <Text style={styles.sendLabel}>SEND</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#141024" },
  list: { padding: 16, gap: 10 },
  meta: { color: "#A6F4C5", fontSize: 12, textAlign: "center", marginBottom: 8 },
  bubble: { padding: 12, borderRadius: 16, maxWidth: "82%" },
  mine: { alignSelf: "flex-end", backgroundColor: "#6B4EE6" },
  theirs: { alignSelf: "flex-start", backgroundColor: "#241E3D" },
  bubbleText: { color: "#F6F4FF", fontSize: 16 },
  intentTag: { color: "#A6F4C5", fontSize: 12, marginTop: 6 },
  assistPill: { marginHorizontal: 12, marginBottom: 8, padding: 10, borderRadius: 12, backgroundColor: "#221C3A", borderWidth: 1, borderColor: "#463B76" },
  assistText: { color: "#D9D2F8", fontSize: 12, marginBottom: 6 },
  intentBar: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: 12, paddingBottom: 8 },
  chipRow: { flexDirection: "row", gap: 6, flexWrap: "wrap" },
  chip: { paddingVertical: 6, paddingHorizontal: 10, borderRadius: 999, backgroundColor: "#231D3B", borderWidth: 1, borderColor: "#3D3368" },
  chipActive: { backgroundColor: "#355E4B", borderColor: "#A6F4C5" },
  chipText: { color: "#EFEBFF", fontSize: 12 },
  composer: { flexDirection: "row", padding: 12, gap: 8, borderTopWidth: 1, borderTopColor: "#2D254D" },
  input: { flex: 1, backgroundColor: "#211B38", color: "#FFFFFF", borderRadius: 20, paddingHorizontal: 14, paddingVertical: 10 },
  sendBtn: { backgroundColor: "#8B72F2", borderRadius: 20, paddingHorizontal: 18, justifyContent: "center" },
  sendLabel: { color: "#141024", fontWeight: "700" },
});
