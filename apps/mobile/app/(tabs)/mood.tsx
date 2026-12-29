import { useCallback, useEffect, useRef, useState } from "react";
import {
  AppState,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import type { EncryptedMoodUpdateDTO, MoodVisibility } from "@aura/contracts";
import { MAX_MOOD_EXPIRY_MS } from "@aura/contracts";
import {
  EphemeralExpressionSession,
  EXPRESSION_UI_LABEL,
  type MappedExpression,
  type RivePresetExpression,
} from "@aura/avatar-engine";
import { AlphaEnvelopeAdapter } from "@aura/crypto";
import { AuraApiClient } from "../../src/api/client";
import { LiveExpressionMirror } from "../../src/components/LiveExpressionMirror";
import { ErrorState, OfflineBanner } from "../../src/components/ui/StateViews";
import { getClientConfig } from "../../src/config/env";
import { getSessionTokens, getStoredSession } from "../../src/storage/securePrefs";
import { colors, radii, spacing, typography } from "../../src/theme/tokens";

const MOODS = [
  "Feeling calm",
  "A little busy",
  "Available to chat",
  "Need quiet space",
] as const;

const VISIBILITY_OPTIONS: Array<{
  key: MoodVisibility;
  label: string;
  hint: string;
}> = [
  {
    key: "only_me",
    label: "Only me (private)",
    hint: "Strictly local to you. Nothing is broadcast to peers or the server.",
  },
  {
    key: "selected_contacts",
    label: "Selected contacts",
    hint: "Encrypted envelope shared only with your selected recipients.",
  },
  {
    key: "accepted_contacts",
    label: "Accepted contacts",
    hint: "Encrypted envelope visible to accepted conversation contacts.",
  },
];

const DURATION_OPTIONS: Array<{ hours: 1 | 4 | 8; label: string }> = [
  { hours: 1, label: "1h" },
  { hours: 4, label: "4h" },
  { hours: 8, label: "8h max" },
];

const PRESETS: Array<{ key: RivePresetExpression; label: string }> = [
  { key: "neutral", label: "Neutral" },
  { key: "smile", label: "Warm smile" },
  { key: "reassuring_nod", label: "Reassuring nod" },
  { key: "thinking", label: "Thinking" },
  { key: "sleepy", label: "Sleepy" },
];

function computeExpiryIso(hours: 1 | 4 | 8): string {
  const requestedMs = hours * 60 * 60 * 1000;
  // Leave a small buffer so server clock skew never rejects an 8h mood.
  const clampedMs = Math.min(requestedMs, MAX_MOOD_EXPIRY_MS - 5_000);
  return new Date(Date.now() + clampedMs).toISOString();
}

export default function MoodScreen() {
  const [mood, setMood] = useState<string>(MOODS[0]);
  const [visibility, setVisibility] = useState<MoodVisibility>("only_me");
  const [durationHours, setDurationHours] = useState<1 | 4 | 8>(4);
  const [preset, setPreset] = useState<RivePresetExpression>("neutral");
  const [cameraMirrorOn, setCameraMirrorOn] = useState(false);
  const [suggestedMood, setSuggestedMood] = useState<string | null>(null);
  const [suggestedPreset, setSuggestedPreset] = useState<RivePresetExpression | null>(null);

  const [publishing, setPublishing] = useState(false);
  const [publishStatus, setPublishStatus] = useState<string | null>(null);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [isDemoMode, setIsDemoMode] = useState(false);

  const sessionRef = useRef(new EphemeralExpressionSession());
  const cryptoRef = useRef(new AlphaEnvelopeAdapter());

  useEffect(() => {
    try {
      setIsDemoMode(getClientConfig().demo);
    } catch {
      setIsDemoMode(false);
    }
  }, []);

  // Strictly suggestion-only: never auto-publish from camera or expression preview.
  const handleLiveExpression = useCallback((mapped: MappedExpression) => {
    setSuggestedPreset(mapped.preset);
    setSuggestedMood(mapped.suggestedMood);
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") {
        sessionRef.current.killCameraOnBackground();
        setCameraMirrorOn(false);
      }
    });
    return () => sub.remove();
  }, []);

  function applySuggestion() {
    if (suggestedMood) {
      setMood(suggestedMood);
    }
    if (suggestedPreset) {
      setPreset(suggestedPreset);
    }
    setSuggestedMood(null);
    setSuggestedPreset(null);
    setPublishStatus("Suggestion applied locally. Tap Publish Mood to confirm.");
  }

  async function handlePublishMood() {
    if (publishing) return;
    setPublishError(null);
    setPublishStatus(null);

    const expiresAt = computeExpiryIso(durationHours);

    // Keep "only_me" strictly local / owner-only: never transmit to peers or server.
    if (visibility === "only_me") {
      setPublishStatus(
        `Saved locally for Only me (${durationHours}h, expires ${new Date(expiresAt).toLocaleTimeString()}). Nothing was sent to peers or the server.`
      );
      return;
    }

    let config;
    try {
      config = getClientConfig();
    } catch (err) {
      setPublishError(
        err instanceof Error ? err.message : "Could not read app configuration."
      );
      return;
    }

    if (config.demo) {
      setIsDemoMode(true);
      setPublishStatus(
        `Demo mode: mood "${mood}" kept locally for ${durationHours}h (${visibility.replace("_", " ")}). No network request was sent.`
      );
      return;
    }

    setPublishing(true);
    try {
      const [session, tokens] = await Promise.all([
        getStoredSession(),
        getSessionTokens(),
      ]);

      if (!session || !tokens?.accessToken) {
        setPublishError(
          "Sign in online to publish a shared mood. Your selection remains local only."
        );
        return;
      }

      const conversationId =
        session.activeConversationId ?? session.userId;
      const clientMsgId = globalThis.crypto?.randomUUID
        ? globalThis.crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

      const envelope = await cryptoRef.current.encryptMessageEnvelope(
        conversationId,
        clientMsgId,
        session.deviceId,
        session.publicKeyB64,
        {
          schemaVersion: 1,
          subtype: "text",
          messageId: clientMsgId,
          text: JSON.stringify({
            mood,
            preset,
            durationHours,
          }),
        }
      );

      const dto: EncryptedMoodUpdateDTO = {
        visibility,
        visibilityKeyId: `mood-${visibility}-${envelope.keyId}`,
        ciphertextB64: envelope.ciphertextB64,
        nonceB64: envelope.nonceB64,
        expiresAt,
        ...(visibility === "selected_contacts" && session.peerUserId
          ? { allowedRecipientIds: [session.peerUserId] }
          : {}),
      };

      const api = new AuraApiClient(
        session.deviceId,
        tokens.accessToken,
        config.apiBaseUrl
      );
      const res = await api.updateMood(dto);
      const expiryLabel = new Date(res.expiresAt).toLocaleTimeString();
      setPublishStatus(
        `Mood encrypted and published (${visibility.replace("_", " ")}). Expires at ${expiryLabel}.`
      );
    } catch (err) {
      setPublishError(
        err instanceof Error && err.message.trim().length > 0
          ? err.message
          : "Failed to publish encrypted mood. Please try again."
      );
    } finally {
      setPublishing(false);
    }
  }

  const selectedVisibilityMeta = VISIBILITY_OPTIONS.find((v) => v.key === visibility);

  return (
    <SafeAreaView style={styles.root}>
      <ScrollView contentContainerStyle={styles.scrollContent}>
        {isDemoMode ? (
          <OfflineBanner message="Demo mode: moods stay local on this device and are never sent to a live API." />
        ) : null}

        <View style={styles.card}>
          <Text style={styles.kicker}>
            AURA MOOD • SELF-REPORTED • EXPIRES IN {durationHours}H
          </Text>
          <Text style={styles.title}>{mood}</Text>
          <Text style={styles.sub}>
            No mood history is saved on the server. Nothing is ever published
            automatically from camera previews.
          </Text>

          <View style={styles.grid}>
            {MOODS.map((m) => (
              <Pressable
                key={m}
                accessibilityRole="button"
                accessibilityState={{ selected: mood === m }}
                onPress={() => setMood(m)}
                style={[styles.btn, mood === m && styles.btnActive]}
              >
                <Text style={[styles.btnText, mood === m && styles.btnTextActive]}>
                  {m}
                </Text>
              </Pressable>
            ))}
          </View>

          <Text style={styles.label}>Who can see this?</Text>
          <View style={styles.grid}>
            {VISIBILITY_OPTIONS.map((v) => (
              <Pressable
                key={v.key}
                accessibilityRole="button"
                accessibilityState={{ selected: visibility === v.key }}
                onPress={() => setVisibility(v.key)}
                style={[styles.btn, visibility === v.key && styles.btnActive]}
              >
                <Text
                  style={[
                    styles.btnText,
                    visibility === v.key && styles.btnTextActive,
                  ]}
                >
                  {v.label}
                </Text>
              </Pressable>
            ))}
          </View>
          {selectedVisibilityMeta ? (
            <Text style={styles.hint}>{selectedVisibilityMeta.hint}</Text>
          ) : null}

          <Text style={styles.label}>Duration</Text>
          <View style={styles.grid}>
            {DURATION_OPTIONS.map((d) => (
              <Pressable
                key={d.hours}
                accessibilityRole="button"
                accessibilityState={{ selected: durationHours === d.hours }}
                onPress={() => setDurationHours(d.hours)}
                style={[styles.btn, durationHours === d.hours && styles.btnActive]}
              >
                <Text
                  style={[
                    styles.btnText,
                    durationHours === d.hours && styles.btnTextActive,
                  ]}
                >
                  {d.label}
                </Text>
              </Pressable>
            ))}
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              visibility === "only_me"
                ? "Save mood locally for only me"
                : "Publish encrypted mood"
            }
            disabled={publishing}
            onPress={() => {
              void handlePublishMood();
            }}
            style={[
              styles.publishBtn,
              visibility === "only_me" && styles.publishBtnLocal,
              publishing && styles.publishBtnDisabled,
            ]}
          >
            <Text
              style={[
                styles.publishBtnText,
                visibility === "only_me" && styles.publishBtnTextLocal,
              ]}
            >
              {publishing
                ? "Publishing…"
                : visibility === "only_me"
                  ? "Publish Mood (Local Only)"
                  : "Publish Mood"}
            </Text>
          </Pressable>

          {publishError ? (
            <View style={styles.feedbackBlock}>
              <ErrorState
                title="Mood not published"
                message={publishError}
                retryLabel="Retry"
                onRetry={() => {
                  void handlePublishMood();
                }}
              />
            </View>
          ) : null}

          {publishStatus ? (
            <View style={styles.statusBanner} accessibilityLiveRegion="polite">
              <Text style={styles.statusText}>{publishStatus}</Text>
            </View>
          ) : null}

          <Text style={styles.label}>
            {EXPRESSION_UI_LABEL} • Suggestion-only (Off by default)
          </Text>
          <View style={styles.mirrorWrapper}>
            <LiveExpressionMirror
              enabled={cameraMirrorOn}
              onToggle={setCameraMirrorOn}
              onExpression={handleLiveExpression}
            />
          </View>

          {suggestedMood || suggestedPreset ? (
            <View style={styles.suggestionCard}>
              <Text style={styles.suggestionText}>
                Suggested locally: {suggestedMood ?? mood}
                {suggestedPreset ? ` (${suggestedPreset})` : ""}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Apply expression suggestion"
                onPress={applySuggestion}
                style={styles.suggestionBtn}
              >
                <Text style={styles.suggestionBtnText}>Use Suggestion</Text>
              </Pressable>
            </View>
          ) : null}

          <View style={styles.grid}>
            {PRESETS.map((p) => (
              <Pressable
                key={p.key}
                accessibilityRole="button"
                accessibilityLabel={`Select avatar expression ${p.label}`}
                accessibilityState={{ selected: preset === p.key }}
                onPress={() => setPreset(p.key)}
                style={[styles.btn, preset === p.key && styles.btnActive]}
              >
                <Text
                  style={[styles.btnText, preset === p.key && styles.btnTextActive]}
                >
                  {p.label}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  scrollContent: {
    padding: spacing.lg,
    gap: spacing.md,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.xl,
    padding: spacing.xl,
    borderWidth: 1,
    borderColor: colors.border,
  },
  kicker: {
    color: colors.accent,
    fontSize: 11,
    letterSpacing: 1,
    fontWeight: "600",
    marginBottom: spacing.sm,
  },
  title: {
    color: colors.text,
    fontSize: typography.title.fontSize + 4,
    lineHeight: typography.title.lineHeight + 4,
    fontWeight: typography.title.fontWeight,
    marginBottom: spacing.xs,
  },
  sub: {
    color: colors.textMuted,
    fontSize: typography.caption.fontSize,
    lineHeight: typography.caption.lineHeight,
    marginBottom: spacing.lg,
  },
  label: {
    color: colors.text,
    fontSize: typography.body.fontSize,
    fontWeight: "600",
    marginTop: spacing.lg,
    marginBottom: spacing.sm,
  },
  hint: {
    color: colors.textMuted,
    fontSize: typography.caption.fontSize,
    lineHeight: typography.caption.lineHeight,
    marginTop: spacing.sm,
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  btn: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.lg,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
  },
  btnActive: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },
  btnText: {
    color: colors.text,
    fontSize: typography.caption.fontSize,
    fontWeight: "600",
  },
  btnTextActive: {
    color: colors.textOnAccent,
  },
  publishBtn: {
    marginTop: spacing.xl,
    backgroundColor: colors.accent,
    borderRadius: radii.pill,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    alignItems: "center",
  },
  publishBtnLocal: {
    backgroundColor: colors.accentLavender,
  },
  publishBtnDisabled: {
    opacity: 0.6,
  },
  publishBtnText: {
    color: colors.textOnAccent,
    fontSize: typography.button.fontSize,
    fontWeight: typography.button.fontWeight,
  },
  publishBtnTextLocal: {
    color: colors.textOnAccent,
  },
  feedbackBlock: {
    marginTop: spacing.md,
  },
  statusBanner: {
    marginTop: spacing.md,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.accent,
    backgroundColor: colors.surfaceElevated,
  },
  statusText: {
    color: colors.text,
    fontSize: typography.caption.fontSize,
    lineHeight: typography.caption.lineHeight,
  },
  mirrorWrapper: {
    marginHorizontal: -spacing.md,
    marginTop: spacing.xs,
    marginBottom: spacing.sm,
  },
  suggestionCard: {
    marginBottom: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.accentLavender,
    backgroundColor: colors.surfaceElevated,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  suggestionText: {
    color: colors.text,
    fontSize: typography.caption.fontSize,
    flex: 1,
  },
  suggestionBtn: {
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: colors.accentLavender,
  },
  suggestionBtnText: {
    color: colors.textOnAccent,
    fontSize: typography.caption.fontSize,
    fontWeight: "600",
  },
});
