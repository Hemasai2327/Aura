import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { FaceLandmarker } from "@mediapipe/tasks-vision";
import {
  DEFAULT_CHARACTERS,
  EphemeralExpressionSession,
  EXPRESSION_UI_LABEL,
  mapBlendshapesToExpression,
  selectAdaptiveQualityTier,
  type AvatarCharacterId,
  type AvatarCustomization,
  type AvatarRigState,
  type MappedExpression,
  type PersonalBaseline,
  type SituationContext,
} from "@aura/avatar-engine";
import { AuraCharacterAvatar } from "./AuraCharacterAvatar";

export interface LiveExpressionMirrorProps {
  enabled: boolean;
  onToggle: (next: boolean) => void;
  onExpression: (mapped: MappedExpression, status: string) => void;
}

const VISION_ESM = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/+esm";
const WASM_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

const CHAR_IDS: AvatarCharacterId[] = ["luna", "kai", "milo", "nova"];
const SITUATIONS: Array<{ key: SituationContext; label: string }> = [
  { key: "casual", label: "Casual" },
  { key: "busy_work", label: "Busy" },
  { key: "late_night", label: "Late Night" },
  { key: "playful", label: "Playful" },
];

const importRemote = new Function("u", "return import(u)") as (url: string) => Promise<{
  FaceLandmarker: typeof FaceLandmarker;
  FilesetResolver: { forVisionTasks(basePath: string): Promise<unknown> };
}>;

export function LiveExpressionMirror({
  enabled,
  onToggle,
  onExpression,
}: LiveExpressionMirrorProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const sessionRef = useRef(new EphemeralExpressionSession());
  const landmarkerRef = useRef<FaceLandmarker | null>(null);
  const rafRef = useRef<number | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const latestRawRef = useRef<Record<string, number>>({});

  const [charId, setCharId] = useState<AvatarCharacterId>("luna");
  const [glasses, setGlasses] = useState(false);
  const [situation, setSituation] = useState<SituationContext>("casual");
  const [baseline, setBaseline] = useState<PersonalBaseline>({
    smileOffset: 0,
    browOffset: 0,
    blinkOffset: 0,
  });
  const [rig, setRig] = useState<AvatarRigState>({
    smile: 0.15,
    browFurrow: 0,
    blink: 0,
    mouthOpen: 0,
  });
  const [status, setStatus] = useState("Off • Tap Use Camera to animate your character");

  const situationRef = useRef(situation);
  situationRef.current = situation;
  const baselineRef = useRef(baseline);
  baselineRef.current = baseline;

  function calibrateNeutral() {
    const raw = latestRawRef.current;
    setBaseline({
      smileOffset: ((raw["mouthSmileLeft"] ?? 0) + (raw["mouthSmileRight"] ?? 0)) / 2,
      browOffset: ((raw["browDownLeft"] ?? 0) + (raw["browDownRight"] ?? 0)) / 2,
      blinkOffset: ((raw["eyeBlinkLeft"] ?? 0) + (raw["eyeBlinkRight"] ?? 0)) / 2,
    });
    setStatus("Calibrated neutral baseline in RAM!");
  }

  useEffect(() => {
    function stopAll() {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      sessionRef.current.killCameraOnBackground();
    }

    if (!enabled) {
      stopAll();
      setStatus("Off • Tap Use Camera to animate your character");
      return;
    }

    let cancelled = false;
    const onVisibility = () => {
      if (document.hidden) {
        stopAll();
        onToggle(false);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    void (async () => {
      try {
        setStatus("Starting local camera & MediaPipe...");
        const tier = selectAdaptiveQualityTier(30, false, true);
        sessionRef.current.startCamera(tier);

        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }

        if (!landmarkerRef.current) {
          const mp = await importRemote(VISION_ESM);
          const vision = await mp.FilesetResolver.forVisionTasks(WASM_URL);
          landmarkerRef.current = await mp.FaceLandmarker.createFromOptions(vision as never, {
            baseOptions: { modelAssetPath: MODEL_URL, delegate: "CPU" },
            runningMode: "VIDEO",
            numFaces: 1,
            minFaceDetectionConfidence: 0.3,
            minFacePresenceConfidence: 0.3,
            minTrackingConfidence: 0.3,
            outputFaceBlendshapes: true,
          });
        }

        setStatus(`${EXPRESSION_UI_LABEL} • active in RAM`);
        let lastTime = performance.now();
        let lastVideoTime = -1;

        const loop = () => {
          if (cancelled) return;
          const video = videoRef.current;
          const landmarker = landmarkerRef.current;
          const now = performance.now();

          if (
            video &&
            landmarker &&
            video.readyState >= 2 &&
            video.videoWidth > 0 &&
            video.currentTime !== lastVideoTime
          ) {
            lastVideoTime = video.currentTime;
            const dt = Math.max(0.016, (now - lastTime) / 1000);
            lastTime = now;

            try {
              const result = landmarker.detectForVideo(video, now);
              const categories = result.faceBlendshapes?.[0]?.categories;
              if (categories && categories.length > 0) {
                const raw: Record<string, number> = {};
                for (const cat of categories) {
                  raw[cat.categoryName] = cat.score;
                }
                latestRawRef.current = raw;
                const evalRes = sessionRef.current.processFrame(0.9, raw, dt);
                if (evalRes.active) {
                  const mapped = mapBlendshapesToExpression(
                    evalRes.smoothedBlendshapes,
                    situationRef.current,
                    baselineRef.current
                  );
                  setRig(mapped.rig);
                  setStatus(
                    `${DEFAULT_CHARACTERS[charId].name} (${situationRef.current}): ${mapped.preset} → ${mapped.suggestedIntent}`
                  );
                  onExpression(mapped, evalRes.statusMessage);
                }
              } else {
                sessionRef.current.processFrame(0.1, {}, dt);
                setStatus("Looking for face — adjust angle or lighting");
              }
            } catch (e) {
              setStatus(e instanceof Error ? e.message : "Frame detection error");
            }
          }
          rafRef.current = requestAnimationFrame(loop);
        };
        rafRef.current = requestAnimationFrame(loop);
      } catch (err) {
        setStatus(err instanceof Error ? err.message : "Camera unavailable");
      }
    })();

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibility);
      stopAll();
    };
  }, [enabled, onExpression, onToggle, charId]);

  const customization: AvatarCustomization = { ...DEFAULT_CHARACTERS[charId], hasGlasses: glasses };

  return (
    <View style={styles.card}>
      <View style={styles.topRow}>
        {/* Visible live face preview */}
        {enabled ? (
          <video
            ref={videoRef}
            muted
            playsInline
            style={{
              width: 72,
              height: 72,
              borderRadius: 16,
              objectFit: "cover",
              transform: "scaleX(-1)",
              backgroundColor: "#120D23",
              border: "2px solid #463B76",
            }}
          />
        ) : null}

        {/* Floating animated Bitmoji / Character mirror */}
        <AuraCharacterAvatar customization={customization} rig={rig} size={64} />

        <View style={styles.info}>
          <Text style={styles.label}>{EXPRESSION_UI_LABEL} • Character Hover</Text>
          <Text style={styles.sub}>{status}</Text>
        </View>

        <View style={styles.actions}>
          <Pressable onPress={() => onToggle(!enabled)} style={[styles.btn, enabled && styles.btnOn]}>
            <Text style={styles.btnText}>{enabled ? "Pause" : "Use Camera"}</Text>
          </Pressable>
          {enabled ? (
            <Pressable onPress={calibrateNeutral} style={styles.miniBtn}>
              <Text style={styles.miniBtnText}>Calibrate</Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      {/* Default Character Switcher + Glasses Customizer */}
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
          <Text style={styles.miniChipText}>{glasses ? "Glasses ✓" : "+ Glasses"}</Text>
        </Pressable>
      </View>

      {/* Situation Context Selector */}
      <View style={styles.chipRow}>
        {SITUATIONS.map((s) => (
          <Pressable
            key={s.key}
            onPress={() => setSituation(s.key)}
            style={[styles.miniChip, situation === s.key && styles.miniChipSit]}
          >
            <Text style={styles.miniChipText}>{s.label}</Text>
          </Pressable>
        ))}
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
    gap: 8,
  },
  topRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  info: { flex: 1 },
  label: { color: "#A6F4C5", fontSize: 12, fontWeight: "700" },
  sub: { color: "#BEB7DD", fontSize: 11, marginTop: 2 },
  actions: { gap: 4, alignItems: "flex-end" },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  miniChip: {
    paddingVertical: 4,
    paddingHorizontal: 9,
    borderRadius: 999,
    backgroundColor: "#241C40",
    borderWidth: 1,
    borderColor: "#362C5D",
  },
  miniChipOn: { backgroundColor: "#2F5B48", borderColor: "#A6F4C5" },
  miniChipSit: { backgroundColor: "#3B2D6E", borderColor: "#B9A6FF" },
  miniChipText: { color: "#EFEBFF", fontSize: 11, fontWeight: "600" },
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
  miniBtn: {
    backgroundColor: "#241C40",
    borderRadius: 8,
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderColor: "#463B76",
  },
  miniBtnText: { color: "#B9A6FF", fontSize: 10, fontWeight: "600" },
});
