import { useEffect, useRef, useState } from "react";
import { AppState, type AppStateStatus, Pressable, StyleSheet, Text, View } from "react-native";
import {
  DEFAULT_CHARACTERS,
  EphemeralExpressionSession,
  EXPRESSION_UI_LABEL,
  type AvatarCharacterId,
  type AvatarCustomization,
  type AvatarRigState,
  type MappedExpression,
  type RivePresetExpression,
  type SituationContext,
} from "@aura/avatar-engine";
import { AuraCharacterAvatar } from "./AuraCharacterAvatar";

export interface LiveExpressionMirrorProps {
  enabled: boolean;
  onToggle: (next: boolean) => void;
  onExpression: (mapped: MappedExpression, status: string) => void;
}

const CHAR_IDS: AvatarCharacterId[] = ["luna", "kai", "milo", "nova"];

const NEUTRAL_RIG: AvatarRigState = {
  smile: 0,
  browFurrow: 0,
  blink: 0,
  mouthOpen: 0,
};

const MANUAL_PRESETS: Array<{
  key: RivePresetExpression;
  label: string;
  rig: AvatarRigState;
  suggestedIntent: MappedExpression["suggestedIntent"];
  suggestedMood: MappedExpression["suggestedMood"];
}> = [
  {
    key: "neutral",
    label: "Neutral",
    rig: NEUTRAL_RIG,
    suggestedIntent: "calm",
    suggestedMood: "Feeling calm",
  },
  {
    key: "smile",
    label: "Smile",
    rig: { smile: 0.75, browFurrow: 0, blink: 0, mouthOpen: 0.1 },
    suggestedIntent: "agreeing",
    suggestedMood: "Available to chat",
  },
  {
    key: "thinking",
    label: "Focused",
    rig: { smile: 0, browFurrow: 0.65, blink: 0, mouthOpen: 0 },
    suggestedIntent: "busy",
    suggestedMood: "A little busy",
  },
  {
    key: "sleepy",
    label: "Low energy",
    rig: { smile: 0, browFurrow: 0, blink: 0.75, mouthOpen: 0.05 },
    suggestedIntent: "calm",
    suggestedMood: "Need quiet space",
  },
];

export function LiveExpressionMirror({
  enabled = false,
  onToggle,
}: LiveExpressionMirrorProps) {
  const sessionRef = useRef(new EphemeralExpressionSession());
  const latestRigRef = useRef<AvatarRigState>(NEUTRAL_RIG);
  const [charId, setCharId] = useState<AvatarCharacterId>("luna");
  const [glasses, setGlasses] = useState(false);
  const [situation] = useState<SituationContext>("casual");
  const [rig, setRig] = useState<AvatarRigState>(NEUTRAL_RIG);
  const [activePreset, setActivePreset] = useState<RivePresetExpression>("neutral");
  const [status, setStatus] = useState(
    "Camera off • Movement-based mirror (never a verified feeling). Use presets below."
  );

  function resetEphemeralState(reason: string) {
    latestRigRef.current = NEUTRAL_RIG;
    setRig(NEUTRAL_RIG);
    setActivePreset("neutral");
    setStatus(reason);
  }

  useEffect(() => {
    const session = sessionRef.current;

    const handleAppState = (nextState: AppStateStatus) => {
      if (nextState === "background" || nextState === "inactive") {
        session.killCameraOnBackground();
        resetEphemeralState("Paused in background • Ephemeral buffers cleared");
        if (enabled) {
          onToggle(false);
        }
      }
    };

    const subscription = AppState.addEventListener("change", handleAppState);

    if (!enabled) {
      session.pauseCapture();
      resetEphemeralState(
        "Camera off • Movement-based mirror (never a verified feeling). Use presets below."
      );
      return () => {
        subscription.remove();
        session.killCameraOnBackground();
      };
    }

    // Native VisionCamera/MediaPipe frame processors require an Expo prebuild dev client
    // (see docs/validation/native-camera-spike.md). Until bound and permission is granted,
    // keep capture gated via generation-token cancellation and fall back to manual presets.
    const token = session.beginCaptureInit();
    const gate = session.startCapture({
      benchmarkedFps: 0,
      thermalThrottled: false,
      cameraOptIn: true,
      permissionGranted: false,
    });
    if (!gate.started) {
      // Ensure any late async init token is immediately invalidated.
      session.completeCaptureInit(token, () => {
        latestRigRef.current = NEUTRAL_RIG;
      });
      resetEphemeralState(
        "Manual preset mode • Native camera module requires prebuild dev client (zero frames uploaded)"
      );
    }

    return () => {
      subscription.remove();
      session.killCameraOnBackground();
      latestRigRef.current = NEUTRAL_RIG;
    };
  }, [enabled, onToggle]);

  function applyManualPreset(preset: (typeof MANUAL_PRESETS)[number]) {
    latestRigRef.current = preset.rig;
    setRig(preset.rig);
    setActivePreset(preset.key);
    setStatus(
      `Manual preset: ${preset.label} • Local preview only (not auto-published)`
    );
  }

  const customization: AvatarCustomization = { ...DEFAULT_CHARACTERS[charId], hasGlasses: glasses };

  return (
    <View style={styles.card}>
      <View style={styles.topRow}>
        <AuraCharacterAvatar customization={customization} rig={rig} size={58} />
        <View style={styles.info}>
          <Text style={styles.label}>
            {EXPRESSION_UI_LABEL} • {DEFAULT_CHARACTERS[charId].name} ({situation})
          </Text>
          <Text style={styles.sub}>{status}</Text>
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
          <View style={styles.chipRow}>
            {MANUAL_PRESETS.map((preset) => (
              <Pressable
                key={preset.key}
                onPress={() => applyManualPreset(preset)}
                style={[styles.miniChip, activePreset === preset.key && styles.miniChipOn]}
              >
                <Text style={styles.miniChipText}>{preset.label}</Text>
              </Pressable>
            ))}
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
