import { useState } from "react";
import {
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import { generateAlphaDeviceKeypair } from "@aura/crypto";
import { AuraApiClient } from "../src/api/client";
import { ErrorState, OfflineBanner } from "../src/components/ui/StateViews";
import { getClientConfig } from "../src/config/env";
import {
  clearAccountSecrets,
  saveDeviceIdentity,
  saveSessionTokens,
  updateStoredSession,
} from "../src/storage/securePrefs";
import { setActiveAccount } from "../src/storage/localDb";
import { colors, radii, spacing, typography } from "../src/theme/tokens";

const CLIENT_CONFIG = getClientConfig();
const API_BASE = CLIENT_CONFIG.apiBaseUrl;
const TERMS_VERSION = "v1.0";
const PRIVACY_VERSION = "v1.0";

/**
 * Progressive-permission onboarding (Gap 9 & Gap 10):
 * - Enforces explicit, separate 18+, terms, and privacy consents.
 * - Requires a verified OIDC/OAuth PKCE identity assertion for live sessions.
 * - Keeps offline demo builds completely disconnected from the live API.
 * - Never asks for camera, contacts, or notifications on screen 1.
 */
export default function OnboardingScreen() {
  const router = useRouter();
  const [handle, setHandle] = useState("");
  const [identityAssertion, setIdentityAssertion] = useState("");
  const [age18Plus, setAge18Plus] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [privacyAccepted, setPrivacyAccepted] = useState(false);
  const [inviteToken, setInviteToken] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function handleCreateSession() {
    setError("");
    setStatus("");

    if (CLIENT_CONFIG.demo) {
      setError("Offline demo mode active. Live account sign-in is disabled.");
      return;
    }
    if (!age18Plus) {
      setError("AURA pilot is restricted to adults (18+).");
      return;
    }
    if (!termsAccepted || !privacyAccepted) {
      setError("Please accept both Terms and Privacy Policy separately to continue.");
      return;
    }
    const clean = handle.trim().toLowerCase();
    if (!clean) {
      setError("Choose a handle first.");
      return;
    }
    const assertion = identityAssertion.trim();
    if (!assertion) {
      setError("Verified identity assertion is required to start a session.");
      return;
    }

    setSubmitting(true);
    try {
      const keys = await generateAlphaDeviceKeypair();
      const session = await AuraApiClient.createSession(API_BASE, {
        identityAssertion: assertion,
        handle: clean,
        platform: "android",
        identityKey: keys.publicKeyB64,
        ageConfirmed18Plus: true,
        termsAccepted: true,
        privacyAccepted: true,
        termsVersion: TERMS_VERSION,
        privacyVersion: PRIVACY_VERSION,
      });

      let identitySaved = false;
      try {
        await saveDeviceIdentity(
          {
            userId: session.userId,
            deviceId: session.deviceId,
            sessionId: session.sessionId,
            handle: session.handle,
            publicKeyB64: keys.publicKeyB64,
          },
          keys.privateKeyB64
        );
        identitySaved = true;
        await saveSessionTokens(
          {
            accessToken: session.accessToken,
            refreshToken: session.refreshToken,
            accessExpiresAt: session.accessExpiresAt,
            refreshExpiresAt: session.refreshExpiresAt,
          },
          session.userId
        );
      } catch (persistErr) {
        if (identitySaved) {
          try {
            await clearAccountSecrets(session.userId);
          } catch {
            // Preserve the original persistence error.
          }
        }
        throw persistErr;
      }
      setActiveAccount(session.userId);

      const client = new AuraApiClient(session.deviceId, session.accessToken, API_BASE);
      if (inviteToken.trim()) {
        const redeemed = await client.redeemInvite(inviteToken.trim());
        await updateStoredSession({
          activeConversationId: redeemed.conversationId,
          peerUserId: redeemed.peerUserId,
        });
        setStatus(`Connected! Conversation: ${redeemed.conversationId}`);
      } else {
        const invite = await client.createInvite();
        setStatus(`Verified @${session.handle}. Share invite: ${invite.inviteUrl}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Session setup failed.");
    } finally {
      setSubmitting(false);
    }
  }

  const primaryLabel = inviteToken.trim()
    ? "Verify & Join Pair"
    : "Verify & Create Invite";

  return (
    <SafeAreaView style={styles.root}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.card}>
          <Text style={styles.title} accessibilityRole="header">
            Welcome to aura.
          </Text>
          <Text style={styles.sub}>
            Private pair-first messaging. No camera or notification prompts on setup.
          </Text>

          {CLIENT_CONFIG.demo ? (
            <OfflineBanner message="Offline demo mode active. Live account sign-in is disabled." />
          ) : null}

          <TextInput
            value={handle}
            onChangeText={setHandle}
            placeholder="Choose handle (e.g. ananya)"
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            editable={!submitting}
            accessibilityRole="text"
            accessibilityLabel="Handle"
            accessibilityState={{ disabled: submitting }}
            style={styles.input}
          />

          <TextInput
            value={identityAssertion}
            onChangeText={setIdentityAssertion}
            placeholder="Verified OIDC identity assertion (PKCE)"
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            editable={!submitting}
            accessibilityRole="text"
            accessibilityLabel="Verified OIDC identity assertion"
            accessibilityState={{ disabled: submitting }}
            style={styles.input}
          />

          <TextInput
            value={inviteToken}
            onChangeText={setInviteToken}
            placeholder="Optional: paste partner invite token"
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            editable={!submitting}
            accessibilityRole="text"
            accessibilityLabel="Optional partner invite token"
            accessibilityState={{ disabled: submitting }}
            style={styles.input}
          />

          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>I confirm I am 18 years or older</Text>
            <Switch
              value={age18Plus}
              onValueChange={setAge18Plus}
              disabled={submitting}
              trackColor={{ false: colors.surfaceElevated, true: colors.accentLavender }}
              thumbColor={age18Plus ? colors.accent : colors.textMuted}
              ios_backgroundColor={colors.surfaceElevated}
              accessibilityRole="switch"
              accessibilityLabel="I confirm I am 18 years or older"
              accessibilityState={{ checked: age18Plus, disabled: submitting }}
            />
          </View>

          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>I accept the Terms of Service ({TERMS_VERSION})</Text>
            <Switch
              value={termsAccepted}
              onValueChange={setTermsAccepted}
              disabled={submitting}
              trackColor={{ false: colors.surfaceElevated, true: colors.accentLavender }}
              thumbColor={termsAccepted ? colors.accent : colors.textMuted}
              ios_backgroundColor={colors.surfaceElevated}
              accessibilityRole="switch"
              accessibilityLabel={`I accept the Terms of Service version ${TERMS_VERSION}`}
              accessibilityState={{ checked: termsAccepted, disabled: submitting }}
            />
          </View>

          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>I accept the Privacy Policy ({PRIVACY_VERSION})</Text>
            <Switch
              value={privacyAccepted}
              onValueChange={setPrivacyAccepted}
              disabled={submitting}
              trackColor={{ false: colors.surfaceElevated, true: colors.accentLavender }}
              thumbColor={privacyAccepted ? colors.accent : colors.textMuted}
              ios_backgroundColor={colors.surfaceElevated}
              accessibilityRole="switch"
              accessibilityLabel={`I accept the Privacy Policy version ${PRIVACY_VERSION}`}
              accessibilityState={{ checked: privacyAccepted, disabled: submitting }}
            />
          </View>

          <Pressable
            onPress={() => void handleCreateSession()}
            disabled={submitting}
            accessibilityRole="button"
            accessibilityLabel={primaryLabel}
            accessibilityState={{ disabled: submitting, busy: submitting }}
            style={({ pressed }) => [
              styles.btn,
              (submitting || pressed) && styles.btnPressed,
            ]}
          >
            <Text style={styles.btnText}>
              {submitting ? "Verifying…" : primaryLabel}
            </Text>
          </Pressable>

          {error ? (
            <ErrorState
              title="Setup paused"
              message={error}
              retryLabel="Try again"
              onRetry={() => void handleCreateSession()}
            />
          ) : null}

          {status ? (
            <Text
              style={styles.status}
              accessibilityRole="text"
              accessibilityLabel={status}
              accessibilityLiveRegion="polite"
            >
              {status}
            </Text>
          ) : null}

          <Pressable
            onPress={() => router.replace("/(tabs)")}
            accessibilityRole="button"
            accessibilityLabel="Go to Chats"
            accessibilityState={{ disabled: false }}
            style={({ pressed }) => [
              styles.backBtn,
              pressed && styles.backBtnPressed,
            ]}
          >
            <Text style={styles.backText}>Go to Chats</Text>
          </Pressable>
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
    flexGrow: 1,
    justifyContent: "center",
    padding: spacing.lg,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.xl,
    padding: spacing.xl,
    borderWidth: 1,
    borderColor: colors.border,
    gap: spacing.md,
  },
  title: {
    ...typography.title,
    color: colors.text,
  },
  sub: {
    ...typography.caption,
    color: colors.textMuted,
  },
  input: {
    ...typography.body,
    backgroundColor: colors.surfaceElevated,
    color: colors.text,
    borderRadius: radii.lg,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  switchRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
    paddingVertical: spacing.xs,
  },
  switchLabel: {
    ...typography.caption,
    flex: 1,
    color: colors.text,
  },
  btn: {
    backgroundColor: colors.accentLavender,
    borderRadius: radii.lg,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    alignItems: "center",
    marginTop: spacing.xs,
  },
  btnPressed: {
    opacity: 0.85,
  },
  btnText: {
    ...typography.button,
    color: colors.textOnAccent,
  },
  backBtn: {
    paddingVertical: spacing.sm,
    alignItems: "center",
  },
  backBtnPressed: {
    opacity: 0.7,
  },
  backText: {
    ...typography.button,
    color: colors.textMuted,
  },
  status: {
    ...typography.caption,
    color: colors.accent,
    marginTop: spacing.xs,
  },
});
