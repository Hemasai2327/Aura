import { useEffect, useState } from "react";
import { Pressable, SafeAreaView, StyleSheet, Switch, Text, View } from "react-native";
import { getPrivacyPref, setPrivacyPref } from "../../src/storage/securePrefs";

export default function ProfileScreen() {
  const [hideLockContent, setHideLockContent] = useState(true);
  const [antiScreenshot, setAntiScreenshot] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);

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
          style={[styles.deleteBtn, deleteConfirm && styles.deleteBtnConfirm]}
          onPress={() => setDeleteConfirm((prev) => !prev)}
        >
          <Text style={styles.deleteText}>
            {deleteConfirm
              ? "Tap again to confirm permanent DELETE /v1/account"
              : "Delete Account & Data"}
          </Text>
        </Pressable>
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
});
