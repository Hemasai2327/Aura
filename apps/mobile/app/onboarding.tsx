import { useState } from "react";
import { Pressable, SafeAreaView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { generateAlphaDeviceKeypair } from "@aura/crypto";
import { AuraApiClient } from "../src/api/client";
import { getClientConfig } from "../src/config/env";
import { saveDeviceIdentity, updateStoredSession } from "../src/storage/securePrefs";

const API_BASE = getClientConfig().apiBaseUrl;

/**
 * Progressive-permission onboarding (Gap 9 & Gap 10):
 * - Enforces 18+ age gate and generates X25519 keys locally.
 * - Never asks for camera, contacts, or notifications on screen 1.
 */
export default function OnboardingScreen() {
  const router = useRouter();
  const [handle, setHandle] = useState("");
  const [age18Plus, setAge18Plus] = useState(false);
  const [inviteToken, setInviteToken] = useState("");
  const [status, setStatus] = useState("");

  async function handleRegisterAndInvite() {
    if (!age18Plus) {
      setStatus("AURA pilot is restricted to adults (18+).");
      return;
    }
    const clean = handle.trim().toLowerCase();
    if (!clean) {
      setStatus("Choose a handle first.");
      return;
    }

    try {
      const keys = await generateAlphaDeviceKeypair();
      const registered = await AuraApiClient.register(API_BASE, {
        handle: clean,
        emailHash: `local_${clean}_${Date.now()}`,
        ageConfirmed18Plus: true,
        platform: "android",
        identityKey: keys.publicKeyB64,
      });

      await saveDeviceIdentity(
        {
          userId: registered.userId,
          deviceId: registered.deviceId,
          handle: registered.handle,
          publicKeyB64: keys.publicKeyB64,
        },
        keys.privateKeyB64
      );

      const client = new AuraApiClient(registered.userId, registered.deviceId, API_BASE);
      if (inviteToken.trim()) {
        const redeemed = await client.redeemInvite(inviteToken.trim());
        await updateStoredSession({
          activeConversationId: redeemed.conversationId,
          peerUserId: redeemed.peerUserId,
        });
        setStatus(`Connected! Conversation: ${redeemed.conversationId}`);
      } else {
        const invite = await client.createInvite();
        setStatus(`Registered @${registered.handle}. Share invite: ${invite.inviteUrl}`);
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Registration failed.");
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
          value={inviteToken}
          onChangeText={setInviteToken}
          placeholder="Optional: paste partner invite token"
          placeholderTextColor="#8B82B2"
          autoCapitalize="none"
          style={styles.input}
        />

        <View style={styles.switchRow}>
          <Text style={styles.switchLabel}>I confirm I am 18+ and accept AURA privacy terms</Text>
          <Switch value={age18Plus} onValueChange={setAge18Plus} />
        </View>

        <Pressable onPress={() => void handleRegisterAndInvite()} style={styles.btn}>
          <Text style={styles.btnText}>
            {inviteToken.trim() ? "Register & Join Pair" : "Register & Create Invite"}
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

