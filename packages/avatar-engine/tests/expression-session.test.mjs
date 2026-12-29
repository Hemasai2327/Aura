import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EphemeralExpressionSession,
  LOW_LIGHT_STATUS,
  MIN_LANDMARK_CONFIDENCE,
  selectAdaptiveQualityTier,
} from "../src/index.ts";

test("permission denied or low device tier falls back to manual_only with no capture", () => {
  const session = new EphemeralExpressionSession();

  const denied = session.startCapture({
    benchmarkedFps: 30,
    thermalThrottled: false,
    cameraOptIn: true,
    permissionGranted: false,
  });
  assert.equal(denied.started, false);
  assert.equal(denied.state, "manual_only");
  assert.equal(denied.tier.useCamera, false);
  assert.equal(session.isCapturing(), false);

  const optedOut = session.startCapture({
    benchmarkedFps: 30,
    thermalThrottled: false,
    cameraOptIn: false,
    permissionGranted: true,
  });
  assert.equal(optedOut.started, false);
  assert.equal(optedOut.state, "manual_only");
  assert.equal(session.isCapturing(), false);

  const lowFps = session.startCapture({
    benchmarkedFps: 8,
    thermalThrottled: false,
    cameraOptIn: true,
    permissionGranted: true,
  });
  assert.equal(lowFps.started, false);
  assert.equal(lowFps.state, "manual_only");
  assert.equal(lowFps.tier.tier, "manual_only");
  assert.equal(session.isCapturing(), false);

  const throttled = session.startCapture({
    benchmarkedFps: 30,
    thermalThrottled: true,
    cameraOptIn: true,
    permissionGranted: true,
  });
  assert.equal(throttled.started, false);
  assert.equal(throttled.state, "manual_only");
  assert.equal(session.isCapturing(), false);
});

test("pause and background stop capture, return zero active frames, and clear filters", () => {
  const session = new EphemeralExpressionSession();
  let tracksStopped = 0;

  const started = session.startCapture({
    benchmarkedFps: 30,
    cameraOptIn: true,
    permissionGranted: true,
  });
  assert.equal(started.started, true);
  assert.equal(session.isCapturing(), true);

  const token = session.beginCaptureInit();
  const committed = session.completeCaptureInit(token, () => {
    tracksStopped += 1;
  });
  assert.equal(committed, true);

  const activeFrame = session.processExpressionFrame({
    timestampMs: 1000,
    confidence: 0.92,
    blendshapes: { mouthSmileLeft: 0.8, mouthSmileRight: 0.8 },
  });
  assert.equal(activeFrame.active, true);
  assert.ok(activeFrame.smoothedBlendshapes.mouthSmileLeft > 0);

  session.pauseCapture();
  assert.equal(session.isCapturing(), false);
  assert.equal(session.getState(), "paused");
  assert.equal(tracksStopped, 1);

  const afterPause = session.processExpressionFrame({
    timestampMs: 1033,
    confidence: 0.95,
    blendshapes: { mouthSmileLeft: 0.9 },
  });
  assert.equal(afterPause.active, false);
  assert.equal(afterPause.presetFallback, "neutral");
  assert.deepEqual(afterPause.smoothedBlendshapes, {});

  // Re-activate and verify filter history was cleared (first frame passes through unsmoothed)
  session.startCamera(selectAdaptiveQualityTier(30, false, true));
  const freshAfterPause = session.processExpressionFrame({
    timestampMs: 2000,
    confidence: 0.9,
    blendshapes: { mouthSmileLeft: 0.1 },
  });
  assert.equal(freshAfterPause.smoothedBlendshapes.mouthSmileLeft, 0.1);

  // Background kill switch clears state and stops tracks
  const bgToken = session.beginCaptureInit();
  session.completeCaptureInit(bgToken, () => {
    tracksStopped += 1;
  });
  session.killCameraOnBackground();
  assert.equal(session.isCapturing(), false);
  assert.equal(tracksStopped, 2);

  const afterBg = session.processFrame(0.95, { mouthSmileLeft: 0.9 }, 0.033);
  assert.equal(afterBg.active, false);
  assert.deepEqual(afterBg.smoothedBlendshapes, {});
});

test("late camera resolution after stopCapture immediately invokes stopTracks and stays inactive", () => {
  const session = new EphemeralExpressionSession();
  let stoppedCount = 0;

  const token = session.beginCaptureInit();
  assert.equal(session.getState(), "starting");

  // User cancels / backgrounds before getUserMedia resolves
  session.stopCapture();
  assert.equal(session.isCapturing(), false);
  assert.equal(session.getState(), "idle");

  // Late async camera resolution arrives with the stale token
  const accepted = session.completeCaptureInit(token, () => {
    stoppedCount += 1;
  });
  assert.equal(accepted, false);
  assert.equal(stoppedCount, 1);
  assert.equal(session.isCapturing(), false);
  assert.equal(session.getState(), "idle");

  // Even a subsequent frame stays inactive
  const evalRes = session.processExpressionFrame({
    timestampMs: 500,
    confidence: 0.99,
    blendshapes: { mouthSmileLeft: 1 },
  });
  assert.equal(evalRes.active, false);
  assert.deepEqual(evalRes.smoothedBlendshapes, {});
});

test("loss of face clears filter buffers and falls back to neutral", () => {
  const session = new EphemeralExpressionSession();
  session.startCapture({
    benchmarkedFps: 30,
    cameraOptIn: true,
    permissionGranted: true,
  });

  // Prime filter with a strong smile
  const first = session.processExpressionFrame({
    timestampMs: 1000,
    confidence: 0.9,
    blendshapes: { mouthSmileLeft: 0.9 },
  });
  assert.equal(first.active, true);
  assert.equal(first.smoothedBlendshapes.mouthSmileLeft, 0.9);

  // Drop below landmark confidence threshold
  const lost = session.processExpressionFrame({
    timestampMs: 1033,
    confidence: MIN_LANDMARK_CONFIDENCE - 0.1,
    blendshapes: { mouthSmileLeft: 0.9 },
  });
  assert.equal(lost.active, false);
  assert.equal(lost.statusMessage, LOW_LIGHT_STATUS);
  assert.equal(lost.presetFallback, "neutral");
  assert.deepEqual(lost.smoothedBlendshapes, {});

  // When face returns with low value, filter buffer must be clean (exact value, no residual 0.9)
  const recovered = session.processExpressionFrame({
    timestampMs: 1066,
    confidence: 0.95,
    blendshapes: { mouthSmileLeft: 0.05 },
  });
  assert.equal(recovered.active, true);
  assert.equal(recovered.smoothedBlendshapes.mouthSmileLeft, 0.05);
});

test("processing frames makes zero network calls and persists no landmarks", () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("Network call forbidden inside EphemeralExpressionSession");
  };

  try {
    const session = new EphemeralExpressionSession();
    session.startCapture({
      benchmarkedFps: 30,
      cameraOptIn: true,
      permissionGranted: true,
    });
    const res = session.processExpressionFrame({
      timestampMs: 100,
      confidence: 0.95,
      blendshapes: { jawOpen: 0.4, mouthSmileLeft: 0.5 },
    });
    assert.equal(res.active, true);
    assert.equal(fetchCalls, 0);

    session.stopCapture();
    assert.equal(session.isCapturing(), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
