import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Pressable, SafeAreaView, StyleSheet, Text, View } from "react-native";
import type { MoodVisibility } from "@aura/contracts";
import {
  EphemeralExpressionSession,
  EXPRESSION_UI_LABEL,
  type MappedExpression,
  type RivePresetExpression,
} from "@aura/avatar-engine";
import { LiveExpressionMirror } from "../../src/components/LiveExpressionMirror";

const MOODS = ["Feeling calm", "A little busy", "Available to chat", "Need quiet space"];
const VISIBILITY: Array<{ key: MoodVisibility; label: string }> = [
  { key: "only_me", label: "Only me (paused)" },
  { key: "selected_contacts", label: "Selected contacts" },
  { key: "accepted_contacts", label: "Accepted contacts" },
];
const PRESETS: Array<{ key: RivePresetExpression; label: string }> = [
  { key: "neutral", label: "Neutral" },
  { key: "smile", label: "Warm smile" },
  { key: "reassuring_nod", label: "Reassuring nod" },
  { key: "thinking", label: "Thinking" },
  { key: "sleepy", label: "Sleepy" },
];

export default function MoodScreen() {
  const [mood, setMood] = useState(MOODS[0]!);
  const [visibility, setVisibility] = useState<MoodVisibility>("selected_contacts");
  const [preset, setPreset] = useState<RivePresetExpression>("neutral");
  const [cameraMirrorOn, setCameraMirrorOn] = useState(false);
  const sessionRef = useRef(new EphemeralExpressionSession());

  const handleLiveExpression = useCallback((mapped: MappedExpression) => {
    setPreset(mapped.preset);
    setMood(mapped.suggestedMood);
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") {
        sessionRef.current.killCameraOnBackground();
      }
    });
    return () => sub.remove();
  }, []);

  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.card}>
        <Text style={styles.kicker}>AURA MOOD • SELF-REPORTED • EXPIRES IN 8H</Text>
        <Text style={styles.title}>{mood}</Text>
        <Text style={styles.sub}>No mood history is saved on the server. Change visibility anytime.</Text>

        <View style={styles.grid}>
          {MOODS.map((m) => (
            <Pressable
              key={m}
              onPress={() => setMood(m)}
              style={[styles.btn, mood === m && styles.btnActive]}
            >
              <Text style={styles.btnText}>{m}</Text>
            </Pressable>
          ))}
        </View>

        <Text style={styles.label}>Who can see this?</Text>
        <View style={styles.grid}>
          {VISIBILITY.map((v) => (
            <Pressable
              key={v.key}
              onPress={() => setVisibility(v.key)}
              style={[styles.btn, visibility === v.key && styles.btnActive]}
            >
              <Text style={styles.btnText}>{v.label}</Text>
            </Pressable>
          ))}
        </View>

        <Text style={styles.label}>{EXPRESSION_UI_LABEL} • Automatic or 1-Tap</Text>
        <View style={{ marginHorizontal: -12, marginTop: 4 }}>
          <LiveExpressionMirror
            enabled={cameraMirrorOn}
            onToggle={setCameraMirrorOn}
            onExpression={handleLiveExpression}
          />
        </View>
        <View style={styles.grid}>
          {PRESETS.map((p) => (
            <Pressable
              key={p.key}
              accessibilityLabel={`Select avatar expression ${p.label}`}
              onPress={() => setPreset(p.key)}
              style={[styles.btn, preset === p.key && styles.btnActive]}
            >
              <Text style={styles.btnText}>{p.label}</Text>
            </Pressable>
          ))}
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#141024", padding: 16 },
  card: { backgroundColor: "#1D1734", borderRadius: 20, padding: 20, borderWidth: 1, borderColor: "#332959" },
  kicker: { color: "#A6F4C5", fontSize: 11, letterSpacing: 1, marginBottom: 8 },
  title: { color: "#FFFFFF", fontSize: 28, fontWeight: "700", marginBottom: 6 },
  sub: { color: "#BEB7DD", fontSize: 13, marginBottom: 20 },
  label: { color: "#EFEBFF", fontSize: 14, fontWeight: "600", marginTop: 18, marginBottom: 10 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  btn: { paddingVertical: 10, paddingHorizontal: 14, borderRadius: 12, backgroundColor: "#282047", borderWidth: 1, borderColor: "#3D326A" },
  btnActive: { backgroundColor: "#2F5B48", borderColor: "#A6F4C5" },
  btnText: { color: "#F5F2FF", fontSize: 13 },
});
