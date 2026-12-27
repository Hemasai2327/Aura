import { useEffect, useState } from "react";
import { Pressable, SafeAreaView, StyleSheet, Switch, Text, View } from "react-native";
import { AuraApiClient } from "../../src/api/client";
import { getClientConfig } from "../../src/config/env";
import { executeAccountDeletion } from "../../src/features/privacy/delete-account";
import { clearAccountData } from "../../src/storage/localDb";
import {
  clearSession,
  getPrivacyPref,
  getSessionTokens,
  getStoredSession,
  setPrivacyPref,
} from "../../src/storage/securePrefs";

export default function ProfileScreen() {
  const [hideLockContent, setHideLockContent] = useState(true);
  const [antiScreenshot, setAntiScreenshot] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteStatus, setDeleteStatus] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const [hideLock, antiShot] = await Promise.all([
          getPrivacyPref("hideLockContent"),
          getPrivacyPref("antiScreenshot"),
        ]);
        setHideLockContent(hideLock);
        setAntiScreenshot(antiShot);
      } catch {
        // Fallback when SecureStore is unavailable in non-native preview
      }
    })();
  }, []);

  function toggleHideLock(val: boolean) {
    setHideLockContent(val);
    void setPrivacyPref("hideLockContent", val).catch(() => {});
  }

  function toggleAntiScreenshot(val: boolean) {
    setAntiScreenshot(val);
    void setPrivacyPref("antiScreenshot", val).catch(() => {});
  }

  async function handleDeletePress() {
    if (deleting) return;
    if (!deleteConfirm) {
      setDeleteStatus(null);
      setDeleteConfirm(true);
      return;
    }

    setDeleting(true);
    setDeleteStatus("Deleting account on server...");
    try {
      const [session, tokens] = await Promise.all([
        getStoredSession(),
        getSessionTokens(),
      ]);
      if (!session || !tokens?.accessToken) {
        setDeleteConfirm(false);
        setDeleteStatus(
          "You must be signed in online to delete your account. Local data was preserved."
        );
        return;
      }

      const config = getClientConfig();
      const api = new AuraApiClient(session.deviceId, tokens.accessToken, config.apiBaseUrl);
      const result = await executeAccountDeletion({
        deleteRemoteAccount: () => api.deleteAccount(),
        clearLocalAccountData: async () => {
          await clearAccountData(session.userId);
          await clearSession(session.userId);
        },
      });

      setDeleteConfirm(false);
      if (result.ok) {
        setDeleteStatus("Account deleted and local data cleared.");
      } else {
        setDeleteStatus(result.error);
      }
    } catch (err) {
      setDeleteConfirm(false);
      const message =
        err instanceof Error && err.message.trim().length > 0
          ? err.message
          : "Account deletion failed. Local data was preserved.";
      setDeleteStatus(message);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.card}>
        <Text style={styles.title}>Privacy & Safety</Text>
        <Text style={styles.row}>• Encryption: Alpha envelope adapter (not full Double Ratchet yet)</Text>
        <Text style={styles.row}>• Camera: Off by default, ephemeral RAM only when you preview</Text>
        <Text style={styles.row}>• Analytics: Minimal aggregate counts; zero plaintext or emotion logs</Text>
        <Text style={styles.row}>• Age Gate: 18+ adult pilot only</Text>

        <View style={styles.toggleRow}>
          <View style={styles.toggleText}>
            <Text style={styles.toggleLabel}>Hide content & intent on lock screen</Text>
            <Text style={styles.toggleHint}>
              On by default: push wakes are opaque and lock screens show a generic "New message"
              notification without message text or intent.
            </Text>
          </View>
          <Switch value={hideLockContent} onValueChange={toggleHideLock} />
        </View>

        <View style={styles.toggleRow}>
          <View style={styles.toggleText}>
            <Text style={styles.toggleLabel}>Screen-capture protection</Text>
            <Text style={styles.toggleHint}>
              Android: best-effort FLAG_SECURE may block screenshots and app-switcher previews.
              iOS: no universal screenshot prevention; relies on OS notification and privacy
              controls only. No app can prevent an external camera.
            </Text>
          </View>
          <Switch value={antiScreenshot} onValueChange={toggleAntiScreenshot} />
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Delete account and data"
          disabled={deleting}
          style={[styles.deleteBtn, deleteConfirm && styles.deleteBtnConfirm]}
          onPress={() => {
            void handleDeletePress();
          }}
        >
          <Text style={styles.deleteText}>
            {deleting
              ? "Deleting Account..."
              : deleteConfirm
                ? "Tap again to confirm permanent DELETE /v1/account"
                : "Delete Account & Data"}
          </Text>
        </Pressable>
        {deleteStatus ? <Text style={styles.statusText}>{deleteStatus}</Text> : null}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#141024", padding: 16 },
  card: { backgroundColor: "#1D1734", borderRadius: 20, padding: 20, borderWidth: 1, borderColor: "#332959", gap: 12 },
  title: { color: "#FFFFFF", fontSize: 22, fontWeight: "700", marginBottom: 4 },
  row: { color: "#DED8F7", fontSize: 14, lineHeight: 20 },
  toggleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingTop: 6 },
  toggleText: { flex: 1 },
  toggleLabel: { color: "#FFFFFF", fontSize: 14, fontWeight: "600" },
  toggleHint: { color: "#B4ABD4", fontSize: 12, marginTop: 2 },
  deleteBtn: {
    marginTop: 8,
    backgroundColor: "#2D214D",
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    alignItems: "center",
  },
  deleteBtnConfirm: { backgroundColor: "#5C1E33" },
  deleteText: { color: "#F5F2FF", fontSize: 14, fontWeight: "700" },
  statusText: { color: "#DED8F7", fontSize: 12, lineHeight: 18 },
});
