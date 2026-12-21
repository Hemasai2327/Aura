import { Pressable, StyleSheet, Text, View } from "react-native";
import { EXPRESSION_UI_LABEL, type MappedExpression } from "@aura/avatar-engine";

export interface LiveExpressionMirrorProps {
  enabled: boolean;
  onToggle: (next: boolean) => void;
  onExpression: (mapped: MappedExpression, status: string) => void;
}

export function LiveExpressionMirror({ enabled, onToggle }: LiveExpressionMirrorProps) {
  return (
    <View style={styles.bar}>
      <View style={styles.info}>
        <Text style={styles.label}>{EXPRESSION_UI_LABEL}</Text>
        <Text style={styles.sub}>
          {enabled
            ? "Native camera frame processor ready on dev build"
            : "Off by default • Tap to mirror facial movements"}
        </Text>
      </View>
      <Pressable onPress={() => onToggle(!enabled)} style={[styles.btn, enabled && styles.btnOn]}>
        <Text style={styles.btnText}>{enabled ? "Pause" : "Enable"}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: "#1B1630",
    borderRadius: 12,
    padding: 10,
    marginHorizontal: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: "#332959",
    gap: 10,
  },
  info: { flex: 1 },
  label: { color: "#A6F4C5", fontSize: 12, fontWeight: "700" },
  sub: { color: "#BEB7DD", fontSize: 11, marginTop: 2 },
  btn: {
    backgroundColor: "#282047",
    borderRadius: 10,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: "#463B76",
  },
  btnOn: { backgroundColor: "#2F5B48", borderColor: "#A6F4C5" },
  btnText: { color: "#F5F2FF", fontSize: 12, fontWeight: "600" },
});

