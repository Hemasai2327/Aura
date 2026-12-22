import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  DEFAULT_CHARACTERS,
  EXPRESSION_UI_LABEL,
  type AvatarCharacterId,
  type AvatarCustomization,
  type AvatarRigState,
  type MappedExpression,
  type SituationContext,
} from "@aura/avatar-engine";
import { AuraCharacterAvatar } from "./AuraCharacterAvatar";

export interface LiveExpressionMirrorProps {
  enabled: boolean;
  onToggle: (next: boolean) => void;
  onExpression: (mapped: MappedExpression, status: string) => void;
}

const CHAR_IDS: AvatarCharacterId[] = ["luna", "kai", "milo", "nova"];

export function LiveExpressionMirror({ enabled, onToggle }: LiveExpressionMirrorProps) {
  const [charId, setCharId] = useState<AvatarCharacterId>("luna");
  const [glasses, setGlasses] = useState(false);
  const [situation] = useState<SituationContext>("casual");
  const customization: AvatarCustomization = { ...DEFAULT_CHARACTERS[charId], hasGlasses: glasses };
  const rig: AvatarRigState = { smile: 0.2, browFurrow: 0, blink: 0, mouthOpen: 0 };

  return (
    <View style={styles.card}>
      <View style={styles.topRow}>
        <AuraCharacterAvatar customization={customization} rig={rig} size={58} />
        <View style={styles.info}>
          <Text style={styles.label}>
            {EXPRESSION_UI_LABEL} • {DEFAULT_CHARACTERS[charId].name} ({situation})
          </Text>
          <Text style={styles.sub}>
            {enabled ? "Native camera frame processor ready" : "Tap Enable to mirror facial expressions"}
          </Text>
          <View style={styles.chipRow}>
            {CHAR_IDS.map((id) => (
              <Pressable
                key={id}
                onPress={() => setCharId(id)}
                style={[styles.miniChip, charId === id && styles.miniChipOn]}
              >
                <Text style={styles.miniChipText}>{DEFAULT_CHARACTERS[id].name}</Text>
              </Pressable>
            ))}
            <Pressable
              onPress={() => setGlasses((g) => !g)}
              style={[styles.miniChip, glasses && styles.miniChipOn]}
            >
              <Text style={styles.miniChipText}>Glasses</Text>
            </Pressable>
          </View>
        </View>
        <Pressable onPress={() => onToggle(!enabled)} style={[styles.btn, enabled && styles.btnOn]}>
          <Text style={styles.btnText}>{enabled ? "Pause" : "Enable"}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: "#1B1630",
    borderRadius: 16,
    padding: 12,
    marginHorizontal: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: "#332959",
  },
  topRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  info: { flex: 1 },
  label: { color: "#A6F4C5", fontSize: 12, fontWeight: "700" },
  sub: { color: "#BEB7DD", fontSize: 11, marginTop: 2 },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 4, marginTop: 6 },
  miniChip: {
    paddingVertical: 3,
    paddingHorizontal: 7,
    borderRadius: 999,
    backgroundColor: "#241C40",
    borderWidth: 1,
    borderColor: "#362C5D",
  },
  miniChipOn: { backgroundColor: "#2F5B48", borderColor: "#A6F4C5" },
  miniChipText: { color: "#EFEBFF", fontSize: 10, fontWeight: "600" },
  btn: {
    backgroundColor: "#282047",
    borderRadius: 10,
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: "#463B76",
  },
  btnOn: { backgroundColor: "#2F5B48", borderColor: "#A6F4C5" },
  btnText: { color: "#F5F2FF", fontSize: 12, fontWeight: "600" },
});
