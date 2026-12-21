import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { FaceLandmarker } from "@mediapipe/tasks-vision";
import {
  EphemeralExpressionSession,
  EXPRESSION_UI_LABEL,
  mapBlendshapesToExpression,
  selectAdaptiveQualityTier,
  type MappedExpression,
} from "@aura/avatar-engine";

export interface LiveExpressionMirrorProps {
  enabled: boolean;
  onToggle: (next: boolean) => void;
  onExpression: (mapped: MappedExpression, status: string) => void;
}

const VISION_ESM = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/+esm";
const WASM_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

// Load MediaPipe ESM directly in the browser so Metro does not choke on vision_bundle.mjs dynamic import()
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
  const [status, setStatus] = useState("Off • RAM only when enabled");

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
      setStatus("Off • RAM only when enabled");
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
                const evalRes = sessionRef.current.processFrame(0.9, raw, dt);
                if (evalRes.active) {
                  const mapped = mapBlendshapesToExpression(evalRes.smoothedBlendshapes);
                  setStatus(`${EXPRESSION_UI_LABEL}: ${mapped.preset} → ${mapped.suggestedIntent}`);
                  onExpression(mapped, evalRes.statusMessage);
                }
              } else {
                sessionRef.current.processFrame(0.1, {}, dt);
                setStatus("Low light or no face — paused in RAM");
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
  }, [enabled, onExpression, onToggle]);

  return (
    <View style={styles.bar}>
      {enabled ? (
        <video
          ref={videoRef}
          muted
          playsInline
          style={{
            width: 44,
            height: 44,
            borderRadius: 10,
            objectFit: "cover",
            transform: "scaleX(-1)",
            backgroundColor: "#120D23",
          }}
        />
      ) : null}
      <View style={styles.info}>
        <Text style={styles.label}>{EXPRESSION_UI_LABEL}</Text>
        <Text style={styles.sub}>{status}</Text>
      </View>
      <Pressable onPress={() => onToggle(!enabled)} style={[styles.btn, enabled && styles.btnOn]}>
        <Text style={styles.btnText}>{enabled ? "Pause" : "Use Camera"}</Text>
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
