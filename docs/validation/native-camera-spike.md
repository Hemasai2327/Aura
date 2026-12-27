# Native Camera Expression Mirror Spike

**Status:** Design & JS lifecycle contract implemented (T13). Native VisionCamera/MediaPipe frame-processor binding is **pending physical-device Expo prebuild verification**.

## Architecture Summary

The expression mirror is strictly **opt-in**, **movement-based**, and **ephemeral in RAM**:

- `packages/avatar-engine/src/index.ts` owns `EphemeralExpressionSession`, `ExpressionFrame`, `CaptureLifecycleState`, generation-token late-init cancellation (`beginCaptureInit()` / `completeCaptureInit(token, stopTracks)`), face-loss filter clearing (`confidence < MIN_LANDMARK_CONFIDENCE`), and adaptive FPS/thermal gating (`selectAdaptiveQualityTier`).
- `apps/mobile/src/components/LiveExpressionMirror.tsx` (native) and `LiveExpressionMirror.web.tsx` (web) default the camera **OFF**, clear ephemeral buffers and stop tracks on pause/background/unmount/error/permission denial/face loss, and always offer manual expression presets.
- Raw video frames, landmarks, and blendshapes are **never persisted, cached to disk, uploaded, or used to auto-publish mood**.

## Expo Prebuild + VisionCamera / MediaPipe Evaluation

| Option | Pros | Cons / Risks | Recommendation |
| --- | --- | --- | --- |
| `react-native-vision-camera` + native MediaPipe FaceLandmarker frame processor (JSI/Worklet) | Zero-copy GPU/CPU buffer path, 30 fps on mid-range devices, deterministic track teardown | Requires Expo prebuild (`expo run:ios` / `expo run:android`), custom native plugin maintenance, larger binary (~15-25 MB model) | **Recommended for production beta** |
| `expo-camera` + JS bridge snapshots | Minimal native setup | High GC/base64 overhead, poor thermal profile, unlikely to sustain 15 fps | **Rejected** |
| WebView MediaPipe | Shares web code | Double memory footprint, unreliable background kill-switch on iOS | **Rejected** |

## OS Permissions & Privacy Configuration

When adding the Expo prebuild native module:

- **iOS (`Info.plist`):** `NSCameraUsageDescription` — clearly state camera frames are processed only on-device in RAM to animate the optional avatar mirror and are never recorded or uploaded.
- **Android (`AndroidManifest.xml`):** `android.permission.CAMERA` (no `RECORD_AUDIO`, no storage permission).
- **Runtime behavior:** Denied or revoked permission immediately transitions `EphemeralExpressionSession` to `manual_only` with zero retry loops.

## Adaptive Quality & Thermal Tiers

Driven by `selectAdaptiveQualityTier(benchmarkedFps, thermalThrottled, cameraOptIn)`:

- `high`: `benchmarkedFps >= 24`, not throttled, opted in -> target `30 fps`, 52 blendshapes.
- `medium`: `12 <= benchmarkedFps < 24`, not throttled, opted in -> target `15 fps`, 52 blendshapes.
- `manual_only`: opted out, permission denied, thermally throttled, or `benchmarkedFps < 12` -> `0 fps`, camera disabled, manual presets active.

## Physical-Device Verification Checklist

- [ ] Run `npx expo prebuild` on iOS & Android with `react-native-vision-camera` and bundled `face_landmarker.task`.
- [ ] Measure cold-start init latency and steady-state FPS on at least one low-end Android device and one baseline iOS device.
- [ ] Verify OS camera indicator turns off immediately (< 250 ms) on pause, app switcher / `AppState` background, lock screen, and screen unmount.
- [ ] Verify denying/revoking OS camera permission keeps the app usable in `manual_only` mode with honest copy.
- [ ] Verify cancelling enable mid-permission prompt triggers `completeCaptureInit` stale-token rejection and stops tracks immediately.
- [ ] Verify face occlusion / low light drops below `MIN_LANDMARK_CONFIDENCE`, clears One-Euro filter state, and resets the avatar rig to `neutral`.
- [ ] Verify 10-minute thermal soak test triggers `thermalThrottled -> manual_only` gracefully.
- [ ] Confirm zero outbound network requests during capture via proxy/packet capture.
