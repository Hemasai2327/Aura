import { SafeAreaView, StyleSheet, Text, View } from "react-native";

export default function ProfileScreen() {
  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.card}>
        <Text style={styles.title}>Privacy & Safety</Text>
        <Text style={styles.row}>• Encryption: Alpha envelope adapter (not full Double Ratchet yet)</Text>
        <Text style={styles.row}>• Camera: Off by default, ephemeral RAM only when you preview</Text>
        <Text style={styles.row}>• Analytics: Minimal aggregate counts; zero plaintext or emotion logs</Text>
        <Text style={styles.row}>• Account Rights: Export data & in-app delete (DELETE /v1/account)</Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#141024", padding: 16 },
  card: { backgroundColor: "#1D1734", borderRadius: 20, padding: 20, borderWidth: 1, borderColor: "#332959", gap: 12 },
  title: { color: "#FFFFFF", fontSize: 22, fontWeight: "700", marginBottom: 4 },
  row: { color: "#DED8F7", fontSize: 14, lineHeight: 20 },
});
