import { useState } from "react";
import { Pressable, SafeAreaView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { generateAlphaDeviceKeypair } from "@aura/crypto";
import { AuraApiClient } from "../src/api/client";
import { getClientConfig } from "../src/config/env";
import {
  clearAccountSecrets,
  saveDeviceIdentity,
  saveSessionTokens,
  updateStoredSession,
} from "../src/storage/securePrefs";
import { setActiveAccount } from "../src/storage/localDb";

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

  async function handleCreateSession() {
    if (CLIENT_CONFIG.demo) {
      setStatus("Offline demo mode active. Live account sign-in is disabled.");
      return;
    }
    if (!age18Plus) {
      setStatus("AURA pilot is restricted to adults (18+).");
      return;
    }
    if (!termsAccepted || !privacyAccepted) {
      setStatus("Please accept both Terms and Privacy Policy separately to continue.");
      return;
    }
    const clean = handle.trim().toLowerCase();
    if (!clean) {
      setStatus("Choose a handle first.");
      return;
    }
    const assertion = identityAssertion.trim();
    if (!assertion) {
      setStatus("Verified identity assertion is required to start a session.");
      return;
    }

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
      setStatus(err instanceof Error ? err.message : "Session setup failed.");
    }
  }

  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.card}>
        <Text style={styles.title}>Welcome to aura.</Text>
        <Text style={styles.sub}>
          Private pair-first messaging. No camera or notification prompts on setup.
        </Text>

        <TextInput
          value={handle}
          onChangeText={setHandle}
          placeholder="Choose handle (e.g. ananya)"
          placeholderTextColor="#8B82B2"
          autoCapitalize="none"
          style={styles.input}
        />

        <TextInput
          value={identityAssertion}
          onChangeText={setIdentityAssertion}
          placeholder="Verified OIDC identity assertion (PKCE)"
          placeholderTextColor="#8B82B2"
          autoCapitalize="none"
          style={styles.input}
        />

        <TextInput
          value={inviteToken}
          onChangeText={setInviteToken}
          placeholder="Optional: paste partner invite token"
          placeholderTextColor="#8B82B2"
          autoCapitalize="none"
          style={styles.input}
        />

        <View style={styles.switchRow}>
          <Text style={styles.switchLabel}>I confirm I am 18 years or older</Text>
          <Switch value={age18Plus} onValueChange={setAge18Plus} />
        </View>

        <View style={styles.switchRow}>
          <Text style={styles.switchLabel}>I accept the Terms of Service ({TERMS_VERSION})</Text>
          <Switch value={termsAccepted} onValueChange={setTermsAccepted} />
        </View>

        <View style={styles.switchRow}>
          <Text style={styles.switchLabel}>I accept the Privacy Policy ({PRIVACY_VERSION})</Text>
          <Switch value={privacyAccepted} onValueChange={setPrivacyAccepted} />
        </View>

        <Pressable onPress={() => void handleCreateSession()} style={styles.btn}>
          <Text style={styles.btnText}>
            {inviteToken.trim() ? "Verify & Join Pair" : "Verify & Create Invite"}
          </Text>
        </Pressable>

        {status ? <Text style={styles.status}>{status}</Text> : null}

        <Pressable onPress={() => router.replace("/(tabs)")} style={styles.backBtn}>
          <Text style={styles.backText}>Go to Chats</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#141024", padding: 16, justifyContent: "center" },
  card: { backgroundColor: "#1D1734", borderRadius: 20, padding: 20, borderWidth: 1, borderColor: "#332959", gap: 12 },
  title: { color: "#FFFFFF", fontSize: 24, fontWeight: "700" },
  sub: { color: "#BEB7DD", fontSize: 13, lineHeight: 19 },
  input: { backgroundColor: "#120D23", color: "#FFFFFF", borderRadius: 12, padding: 12, borderWidth: 1, borderColor: "#362C5D" },
  switchRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  switchLabel: { flex: 1, color: "#DED8F7", fontSize: 13 },
  btn: { backgroundColor: "#B9A6FF", borderRadius: 12, paddingVertical: 13, alignItems: "center" },
  btnText: { color: "#141024", fontWeight: "700", fontSize: 14 },
  backBtn: { paddingVertical: 10, alignItems: "center" },
  backText: { color: "#BEB7DD", fontSize: 13, fontWeight: "600" },
  status: { color: "#A6F4C5", fontSize: 13, marginTop: 4 },
});
