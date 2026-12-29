import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Pressable,
  RefreshControl,
  SafeAreaView,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import type { ConversationSummary } from "@aura/contracts";
import { AuraApiClient } from "../../src/api/client";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  OfflineBanner,
} from "../../src/components/ui/StateViews";
import { getClientConfig } from "../../src/config/env";
import { setActiveAccount } from "../../src/storage/localDb";
import {
  getSessionTokens,
  getStoredSession,
  updateStoredSession,
  type StoredSession,
} from "../../src/storage/securePrefs";
import { colors, radii, spacing, typography } from "../../src/theme/tokens";

const DEMO_CONVERSATION_ID = "conv-ananya";

function extractInviteToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const url = new URL(trimmed);
    const segments = url.pathname.split("/").filter(Boolean);
    return segments[segments.length - 1] ?? "";
  } catch {
    const slashIdx = trimmed.lastIndexOf("/");
    return slashIdx >= 0 ? trimmed.slice(slashIdx + 1).trim() : trimmed;
  }
}

function formatExpiry(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return new Date(ms).toLocaleString();
}

function formatPeerLabel(conv: ConversationSummary, currentUserId: string): string {
  const peers = conv.participants.filter((p) => p.userId !== currentUserId);
  if (peers.length === 0) return `Conversation ${conv.id.slice(0, 8)}`;
  return peers.map((p) => `@${p.handle}`).join(", ");
}

export default function ChatsScreen() {
  const router = useRouter();
  const config = useMemo(() => getClientConfig(), []);
  const isDemo = config.demo || process.env.EXPO_PUBLIC_DEMO_MODE === "true";

  const [session, setSession] = useState<StoredSession | null>(null);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState(false);

  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [inviteExpiresAt, setInviteExpiresAt] = useState<string | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteInput, setInviteInput] = useState("");
  const [inviteFeedback, setInviteFeedback] = useState<string | null>(null);

  const loadConversations = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);

      try {
        const storedSession = await getStoredSession();
        setSession(storedSession);
        setActiveAccount(storedSession?.userId ?? null);

        if (isDemo) {
          setIsOffline(true);
          setConversations([]);
          return;
        }

        if (!storedSession) {
          setIsOffline(false);
          setConversations([]);
          return;
        }

        const tokens = await getSessionTokens();
        if (!tokens?.accessToken) {
          setIsOffline(false);
          setConversations([]);
          setError("Session expired. Please sign in again to load conversations.");
          return;
        }

        const client = new AuraApiClient(
          storedSession.deviceId,
          tokens.accessToken,
          config.apiBaseUrl
        );
        const res = await client.listConversations({ limit: 50 });
        setConversations(res.conversations);
        setIsOffline(false);
      } catch (err) {
        setIsOffline(true);
        const msg =
          err instanceof Error ? err.message : "Could not load conversations.";
        setError(msg);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [config.apiBaseUrl, isDemo]
  );

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  const handleCreateInvite = useCallback(async () => {
    if (isDemo) {
      setInviteFeedback("Invites are disabled in offline demo mode.");
      return;
    }
    if (!session) {
      router.push("/onboarding");
      return;
    }
    setInviteBusy(true);
    setInviteFeedback(null);
    try {
      const tokens = await getSessionTokens();
      if (!tokens?.accessToken) {
        setInviteFeedback("Session expired. Please sign in again.");
        return;
      }
      const client = new AuraApiClient(
        session.deviceId,
        tokens.accessToken,
        config.apiBaseUrl
      );
      const created = await client.createInvite();
      setInviteUrl(created.inviteUrl);
      setInviteExpiresAt(created.expiresAt);
      setIsOffline(false);
      setInviteFeedback("Invite created. Share it with one trusted person.");
    } catch (err) {
      setIsOffline(true);
      setInviteFeedback(
        err instanceof Error ? err.message : "Could not create invite."
      );
    } finally {
      setInviteBusy(false);
    }
  }, [config.apiBaseUrl, isDemo, router, session]);

  const handleCopyInvite = useCallback(async () => {
    if (!inviteUrl) return;
    try {
      const clipboard = (
        globalThis as { navigator?: { clipboard?: { writeText?: (text: string) => Promise<void> } } }
      ).navigator?.clipboard;
      if (clipboard?.writeText) {
        await clipboard.writeText(inviteUrl);
        setInviteFeedback("Invite link copied.");
        return;
      }
      await Share.share({ message: inviteUrl });
      setInviteFeedback("Invite link ready to share.");
    } catch {
      setInviteFeedback("Long-press the link above to copy it manually.");
    }
  }, [inviteUrl]);

  const handleRedeemInvite = useCallback(async () => {
    if (isDemo) {
      setInviteFeedback("Redeeming invites is disabled in offline demo mode.");
      return;
    }
    const token = extractInviteToken(inviteInput);
    if (!token) {
      setInviteFeedback("Paste an invite link or code first.");
      return;
    }
    if (!session) {
      router.push("/onboarding");
      return;
    }
    setInviteBusy(true);
    setInviteFeedback(null);
    try {
      const tokens = await getSessionTokens();
      if (!tokens?.accessToken) {
        setInviteFeedback("Session expired. Please sign in again.");
        return;
      }
      const client = new AuraApiClient(
        session.deviceId,
        tokens.accessToken,
        config.apiBaseUrl
      );
      const redeemed = await client.redeemInvite(token);
      setInviteInput("");
      setIsOffline(false);
      await updateStoredSession({
        activeConversationId: redeemed.conversationId,
        peerUserId: redeemed.peerUserId,
      }).catch(() => {});
      await loadConversations(true);
      router.push(`/chat/${redeemed.conversationId}`);
    } catch (err) {
      setInviteFeedback(
        err instanceof Error ? err.message : "Could not redeem invite."
      );
    } finally {
      setInviteBusy(false);
    }
  }, [config.apiBaseUrl, inviteInput, isDemo, loadConversations, router, session]);

  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.header}>
        <View style={styles.headerTextWrap}>
          <Text accessibilityRole="header" style={styles.title}>
            Chats
          </Text>
          <Text style={styles.subtitle}>
            {isDemo
              ? "Offline demo preview"
              : session
                ? `@${session.handle} • End-to-end encrypted`
                : "Not signed in"}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open Avatar Studio"
          onPress={() => router.push("/avatar-studio")}
          style={styles.studioBtn}
        >
          <Text style={styles.studioBtnText}>Avatar Studio</Text>
        </Pressable>
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void loadConversations(true)}
            tintColor={colors.accent}
          />
        }
      >
        {isDemo ? (
          <OfflineBanner message="Demo mode is strictly offline. Live API, pairing, and remote sync are disabled." />
        ) : isOffline ? (
          <OfflineBanner />
        ) : null}

        {isDemo ? (
          <View style={styles.sectionCard}>
            <Text style={styles.sectionTitle}>Demo conversation</Text>
            <Text style={styles.sectionDesc}>
              Try local intent confirmation, 3-dismissal suppression, and clarify cooldowns offline.
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open offline demo conversation"
              onPress={() => router.push(`/chat/${DEMO_CONVERSATION_ID}`)}
              style={styles.conversationRow}
            >
              <View style={styles.avatarDot}>
                <Text style={styles.avatarDotText}>A</Text>
              </View>
              <View style={styles.conversationMeta}>
                <Text style={styles.conversationName}>Ananya (Offline Demo)</Text>
                <Text style={styles.conversationSub}>Local-only sample thread</Text>
              </View>
              <Text style={styles.chevron}>›</Text>
            </Pressable>
          </View>
        ) : loading ? (
          <LoadingState message="Loading conversations…" />
        ) : !session ? (
          <EmptyState
            title="Pair with someone you trust"
            description="Register or sign in to create encrypted 1:1 conversations."
            actionLabel="Get started"
            onAction={() => router.push("/onboarding")}
          />
        ) : error ? (
          <ErrorState
            message={error}
            retryLabel="Retry"
            onRetry={() => void loadConversations()}
          />
        ) : conversations.length === 0 ? (
          <EmptyState
            title="No conversations yet"
            description="Create an invite link below or paste a friend's invite code to start your first encrypted chat."
          />
        ) : (
          <View style={styles.listSection}>
            {conversations.map((conv) => {
              const peerLabel = formatPeerLabel(conv, session.userId);
              const initial = peerLabel.replace(/^@/, "").charAt(0).toUpperCase() || "C";
              return (
                <Pressable
                  key={conv.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Open conversation with ${peerLabel}`}
                  onPress={() => router.push(`/chat/${conv.id}`)}
                  style={styles.conversationRow}
                >
                  <View style={styles.avatarDot}>
                    <Text style={styles.avatarDotText}>{initial}</Text>
                  </View>
                  <View style={styles.conversationMeta}>
                    <Text style={styles.conversationName} numberOfLines={1}>
                      {peerLabel}
                    </Text>
                    <Text style={styles.conversationSub} numberOfLines={1}>
                      E2EE • {Math.max(0, conv.nextSeq - 1)} messages
                    </Text>
                  </View>
                  <Text style={styles.chevron}>›</Text>
                </Pressable>
              );
            })}
          </View>
        )}

        {!isDemo && session ? (
          <View style={styles.sectionCard}>
            <Text style={styles.sectionTitle}>Pair / Invite</Text>
            <Text style={styles.sectionDesc}>
              Create a single-use invite link or paste a code to open a paired chat.
            </Text>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Create invite link"
              accessibilityState={{ disabled: inviteBusy }}
              disabled={inviteBusy}
              onPress={() => void handleCreateInvite()}
              style={[styles.primaryBtn, inviteBusy && styles.disabledBtn]}
            >
              <Text style={styles.primaryBtnText}>
                {inviteBusy ? "Working…" : "Create invite link"}
              </Text>
            </Pressable>

            {inviteUrl ? (
              <View style={styles.inviteBox}>
                <Text selectable style={styles.inviteUrlText}>
                  {inviteUrl}
                </Text>
                {inviteExpiresAt ? (
                  <Text style={styles.inviteExpiryText}>
                    Expires: {formatExpiry(inviteExpiresAt)}
                  </Text>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Copy invite link"
                  onPress={() => void handleCopyInvite()}
                  style={styles.secondaryBtn}
                >
                  <Text style={styles.secondaryBtnText}>Copy / Share link</Text>
                </Pressable>
              </View>
            ) : null}

            <View style={styles.redeemRow}>
              <TextInput
                accessibilityLabel="Paste invite link or token"
                value={inviteInput}
                onChangeText={setInviteInput}
                placeholder="Paste invite link or code"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                style={styles.input}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Redeem invite"
                accessibilityState={{ disabled: inviteBusy }}
                disabled={inviteBusy}
                onPress={() => void handleRedeemInvite()}
                style={[styles.secondaryBtn, styles.redeemBtn, inviteBusy && styles.disabledBtn]}
              >
                <Text style={styles.secondaryBtnText}>Join</Text>
              </Pressable>
            </View>

            {inviteFeedback ? (
              <Text accessibilityLiveRegion="polite" style={styles.feedbackText}>
                {inviteFeedback}
              </Text>
            ) : null}
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    gap: spacing.md,
  },
  headerTextWrap: {
    flex: 1,
  },
  title: {
    ...typography.title,
    color: colors.text,
  },
  subtitle: {
    ...typography.caption,
    color: colors.textMuted,
    marginTop: 2,
  },
  studioBtn: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
  },
  studioBtnText: {
    ...typography.caption,
    color: colors.accentLavender,
    fontWeight: "600",
  },
  content: {
    padding: spacing.lg,
    gap: spacing.lg,
    flexGrow: 1,
  },
  listSection: {
    gap: spacing.sm,
  },
  conversationRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  avatarDot: {
    width: 42,
    height: 42,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.accentLavender,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarDotText: {
    ...typography.heading,
    color: colors.accentLavender,
  },
  conversationMeta: {
    flex: 1,
  },
  conversationName: {
    ...typography.body,
    color: colors.text,
    fontWeight: "600",
  },
  conversationSub: {
    ...typography.caption,
    color: colors.textMuted,
    marginTop: 2,
  },
  chevron: {
    fontSize: 22,
    color: colors.textMuted,
    paddingHorizontal: spacing.xs,
  },
  sectionCard: {
    padding: spacing.lg,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    gap: spacing.md,
  },
  sectionTitle: {
    ...typography.heading,
    color: colors.text,
  },
  sectionDesc: {
    ...typography.caption,
    color: colors.textMuted,
  },
  primaryBtn: {
    backgroundColor: colors.accent,
    borderRadius: radii.pill,
    paddingVertical: spacing.sm + 2,
    paddingHorizontal: spacing.lg,
    alignItems: "center",
  },
  primaryBtnText: {
    ...typography.button,
    color: colors.textOnAccent,
  },
  secondaryBtn: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryBtnText: {
    ...typography.caption,
    color: colors.text,
    fontWeight: "600",
  },
  inviteBox: {
    padding: spacing.md,
    borderRadius: radii.md,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
    gap: spacing.sm,
  },
  inviteUrlText: {
    ...typography.caption,
    color: colors.accent,
  },
  inviteExpiryText: {
    ...typography.caption,
    color: colors.textMuted,
  },
  redeemRow: {
    flexDirection: "row",
    gap: spacing.sm,
    alignItems: "center",
  },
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
  redeemBtn: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm + 2,
  },
  feedbackText: {
    ...typography.caption,
    color: colors.accentLavender,
  },
  disabledBtn: {
    opacity: 0.5,
  },
});
