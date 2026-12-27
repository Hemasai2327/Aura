import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { FaceLandmarker } from "@mediapipe/tasks-vision";
import {
  DEFAULT_CHARACTERS,
  EphemeralExpressionSession,
  EXPRESSION_UI_LABEL,
  mapBlendshapesToExpression,
  MIN_LANDMARK_CONFIDENCE,
  type AvatarCharacterId,
  type AvatarCustomization,
  type AvatarRigState,
  type MappedExpression,
  type PersonalBaseline,
  type RivePresetExpression,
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

const NEUTRAL_BASELINE: PersonalBaseline = {
  smileOffset: 0,
  browOffset: 0,
  blinkOffset: 0,
};

function extractLandmarkConfidence(result: {
  faceLandmarks?: Array<Array<{ visibility?: number; presence?: number }>>;
}): number {
  const landmarks = result.faceLandmarks?.[0];
  if (landmarks && landmarks.length > 0) {
    const presenceScores = landmarks
      .map((lm) => lm.presence)
      .filter((s): s is number => typeof s === "number" && Number.isFinite(s) && s > 0);
    if (presenceScores.length > 0) {
      return presenceScores.reduce((sum, s) => sum + s, 0) / presenceScores.length;
    }
    const visibilityScores = landmarks
      .map((lm) => lm.visibility)
      .filter((s): s is number => typeof s === "number" && Number.isFinite(s) && s > 0);
    if (visibilityScores.length > 0) {
      return visibilityScores.reduce((sum, s) => sum + s, 0) / visibilityScores.length;
    }
    // MediaPipe FaceLandmarker omits per-landmark visibility/presence on some models
    // after applying minFaceDetection/Presence/TrackingConfidence=MIN_LANDMARK_CONFIDENCE.
    return MIN_LANDMARK_CONFIDENCE;
  }
  return 0;
}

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
}> = [
  { key: "neutral", label: "Neutral", rig: NEUTRAL_RIG },
  { key: "smile", label: "Smile", rig: { smile: 0.75, browFurrow: 0, blink: 0, mouthOpen: 0.1 } },
  { key: "thinking", label: "Focused", rig: { smile: 0, browFurrow: 0.65, blink: 0, mouthOpen: 0 } },
  { key: "sleepy", label: "Low energy", rig: { smile: 0, browFurrow: 0, blink: 0.75, mouthOpen: 0.05 } },
];

const importRemote = new Function("u", "return import(u)") as (url: string) => Promise<{
  FaceLandmarker: typeof FaceLandmarker;
  FilesetResolver: { forVisionTasks(basePath: string): Promise<unknown> };
}>;

export function LiveExpressionMirror({
  enabled = false,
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
  const [activePreset, setActivePreset] = useState<RivePresetExpression>("neutral");
  const [baseline, setBaseline] = useState<PersonalBaseline>({
    smileOffset: 0,
    browOffset: 0,
    blinkOffset: 0,
  });
  const [rig, setRig] = useState<AvatarRigState>(NEUTRAL_RIG);
  const [status, setStatus] = useState(
    "Camera off • Movement-based mirror only (never a verified feeling)"
  );

  const situationRef = useRef(situation);
  situationRef.current = situation;
  const baselineRef = useRef(baseline);
  baselineRef.current = baseline;
  const charIdRef = useRef(charId);
  charIdRef.current = charId;

  function calibrateNeutral() {
    const raw = latestRawRef.current;
    setBaseline({
      smileOffset: ((raw["mouthSmileLeft"] ?? 0) + (raw["mouthSmileRight"] ?? 0)) / 2,
      browOffset: ((raw["browDownLeft"] ?? 0) + (raw["browDownRight"] ?? 0)) / 2,
      blinkOffset: ((raw["eyeBlinkLeft"] ?? 0) + (raw["eyeBlinkRight"] ?? 0)) / 2,
    });
    setStatus("Calibrated neutral movement baseline in RAM (never saved)");
  }

  function applyManualPreset(preset: (typeof MANUAL_PRESETS)[number]) {
    setRig(preset.rig);
    setActivePreset(preset.key);
    setStatus(`Manual preset: ${preset.label} • Preview only (not auto-published)`);
  }

  useEffect(() => {
    const session = sessionRef.current;

    function clearBuffersAndTracks() {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      latestRawRef.current = {};
      baselineRef.current = NEUTRAL_BASELINE;
      setBaseline(NEUTRAL_BASELINE);
      setRig(NEUTRAL_RIG);
      setActivePreset("neutral");
    }

    function stopAll() {
      clearBuffersAndTracks();
      session.killCameraOnBackground();
    }

    if (!enabled) {
      session.pauseCapture();
      clearBuffersAndTracks();
      setStatus("Camera off • Movement-based mirror only (never a verified feeling)");
      return;
    }

    const onVisibility = () => {
      if (document.hidden) {
        stopAll();
        setStatus("Paused in background • Ephemeral buffers cleared");
        onToggle(false);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    const initToken = session.beginCaptureInit();
    let cancelled = false;

    void (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          session.stopCapture("manual_only");
          clearBuffersAndTracks();
          setStatus("Camera unavailable • Use manual presets below");
          return;
        }

        setStatus("Requesting opt-in camera permission (local RAM only)...");
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
          audio: false,
        });

        const stopTracks = () => {
          stream.getTracks().forEach((t) => t.stop());
        };

        // Generation-token check: if stopped, paused, backgrounded, or unmounted while awaiting
        // getUserMedia, immediately stop tracks and keep the session inactive.
        if (cancelled || !session.completeCaptureInit(initToken, stopTracks)) {
          stopTracks();
          return;
        }

        const gate = session.startCapture({
          benchmarkedFps: 30,
          thermalThrottled: false,
          cameraOptIn: true,
          permissionGranted: true,
        });
        if (!gate.started) {
          clearBuffersAndTracks();
          setStatus("Manual preset mode • Device tier below camera threshold");
          return;
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }

        if (cancelled) {
          stopAll();
          return;
        }

        if (!landmarkerRef.current) {
          const mp = await importRemote(VISION_ESM);
          if (cancelled) {
            stopAll();
            return;
          }
          const vision = await mp.FilesetResolver.forVisionTasks(WASM_URL);
          if (cancelled) {
            stopAll();
            return;
          }
          landmarkerRef.current = await mp.FaceLandmarker.createFromOptions(vision as never, {
            baseOptions: { modelAssetPath: MODEL_URL, delegate: "CPU" },
            runningMode: "VIDEO",
            numFaces: 1,
            minFaceDetectionConfidence: MIN_LANDMARK_CONFIDENCE,
            minFacePresenceConfidence: MIN_LANDMARK_CONFIDENCE,
            minTrackingConfidence: MIN_LANDMARK_CONFIDENCE,
            outputFaceBlendshapes: true,
          });
        }

        if (cancelled) {
          stopAll();
          return;
        }

        setStatus(`${EXPRESSION_UI_LABEL} • Movement-only, in RAM (zero upload)`);
        let lastVideoTime = -1;

        const loop = () => {
          if (cancelled || !session.isCapturing()) return;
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

            try {
              const result = landmarker.detectForVideo(video, now);
              const categories = result.faceBlendshapes?.[0]?.categories;
              if (categories && categories.length > 0) {
                const raw: Record<string, number> = {};
                for (const cat of categories) {
                  raw[cat.categoryName] = cat.score;
                }
                latestRawRef.current = raw;
                const evalRes = session.processExpressionFrame({
                  timestampMs: now,
                  confidence: extractLandmarkConfidence(result),
                  blendshapes: raw,
                });
                if (evalRes.active) {
                  const mapped = mapBlendshapesToExpression(
                    evalRes.smoothedBlendshapes,
                    situationRef.current,
                    baselineRef.current
                  );
                  setRig(mapped.rig);
                  setActivePreset(mapped.preset);
                  setStatus(
                    `${DEFAULT_CHARACTERS[charIdRef.current].name} (${situationRef.current}): ${mapped.preset} movement cue`
                  );
                  // Never auto-publishes mood; parent receives suggestion only for preview/explicit send.
                  onExpression(mapped, evalRes.statusMessage);
                } else {
                  latestRawRef.current = {};
                  setRig(NEUTRAL_RIG);
                  setActivePreset("neutral");
                  setStatus(evalRes.statusMessage);
                }
              } else {
                // Face loss: clear ephemeral buffers and reset avatar rig to neutral.
                latestRawRef.current = {};
                session.processExpressionFrame({
                  timestampMs: now,
                  confidence: 0.1,
                  blendshapes: {},
                });
                setRig(NEUTRAL_RIG);
                setActivePreset("neutral");
                setStatus("No face detected • Buffers cleared (neutral fallback)");
              }
            } catch (e) {
              session.stopCapture("error");
              clearBuffersAndTracks();
              setStatus(
                e instanceof Error
                  ? `Paused on error: ${e.message}`
                  : "Paused on frame detection error"
              );
              onToggle(false);
              return;
            }
          }
          rafRef.current = requestAnimationFrame(loop);
        };
        rafRef.current = requestAnimationFrame(loop);
      } catch (err) {
        session.stopCapture("manual_only");
        clearBuffersAndTracks();
        const isDenied =
          err instanceof Error &&
          (err.name === "NotAllowedError" || err.name === "PermissionDeniedError");
        setStatus(
          isDenied
            ? "Camera permission denied • Manual presets ready"
            : err instanceof Error
              ? `${err.message} • Manual presets ready`
              : "Camera unavailable • Manual presets ready"
        );
        onToggle(false);
      }
    })();

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibility);
      stopAll();
    };
  }, [enabled, onExpression, onToggle]);

  const customization: AvatarCustomization = { ...DEFAULT_CHARACTERS[charId], hasGlasses: glasses };

  return (
    <View style={styles.card}>
      <View style={styles.topRow}>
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

        <AuraCharacterAvatar customization={customization} rig={rig} size={64} />

        <View style={styles.info}>
          <Text style={styles.label}>{EXPRESSION_UI_LABEL} • Movement-based</Text>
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
