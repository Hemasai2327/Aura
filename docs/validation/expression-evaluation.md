# Expression Evaluation & Research Protocol

## Release Dependency Statement

> **Any optional ONNX/ML expression-mapping model is NOT a release dependency.**
> Project AURA ships with deterministic movement-to-preset mapping (`mapBlendshapesToExpression`) and manual Rive 2D avatar presets. Camera tracking is optional, strictly on-device, and falls back cleanly to `manual_only` mode on unsupported devices, denied permissions, low light, or thermal throttling.

---

## 1. Separate Research Consent

Production messaging consent and live camera opt-in **do not** grant permission to collect or retain data for research or model training.

- Research collection requires a **separate, explicit, revocable opt-in** explaining:
  - what is recorded (derived 52-blendshape numeric vectors, `situation` context tag, and self-reported `intent` label),
  - what is **never** recorded or persisted (raw camera frames, video streams, audio, or personally identifiable face images),
  - how a participant can request immediate deletion of their contributed records.
- Default production app sessions never write blendshapes, landmarks, or frames to disk and never transmit them off-device.

---

## 2. Participant-Disjoint Splits (Leakage Prevention)

All offline training and evaluation runs **must** split data by `participant_id`, never randomly by frame or sample.

- Each participant belongs to exactly one split: `train`, `val`, or `test`.
- `ai/expression-training/train_situation_mapper.py` enforces this invariant via `assert_participant_disjoint(train_ids, val_ids, test_ids)`, which raises a `ValueError` if any overlap exists across `train/val`, `train/test`, or `val/test`.
- Dataset records must omit raw frame paths/bytes. Only numeric blendshape vectors, situation tags, intent labels, and opaque participant identifiers are permitted in offline JSONL evaluation files.

---

## 3. Evaluation Methodology

Before any optional ML/ONNX model can be considered for experimental opt-in, evaluate it on the held-out participant-disjoint `test` set across the following axes:

1. **Confusion Matrix:**
   - Full confusion matrix across all intent classes (`agreeing`, `calm`, `busy`, `reassuring`, `joking`) and avatar presets (`neutral`, `smile`, `reassuring_nod`, `thinking`, `sleepy`).
   - Report per-class precision, recall, and macro-F1 alongside overall accuracy.
2. **Calibration:**
   - Measure Expected Calibration Error (ECE) and inspect reliability diagrams per class.
   - Do not surface low-confidence suggestions as high-certainty hints; uncertain frames must fall back to `neutral` / no suggestion.
3. **Diverse Lighting Conditions:**
   - Bright indoor/daylight, dim indoor/evening, backlight, and low-light scenarios.
   - Verify that frames below `MIN_LANDMARK_CONFIDENCE` (`0.55`) trigger the low-light pause state (`"Low light — camera paused"`) without leaking stale filter state.
4. **Device & Appearance Coverage:**
   - Evaluate across flagship, mid-range, and low-tier devices matching the adaptive tier thresholds.
   - Stratify accuracy and landmark confidence across participants with and without glasses/accessories, varied skin tones, and varied head poses.
   - Report worst-group recall so regressions on under-represented cohorts are visible rather than masked by averages.

---

## 4. Latency & Thermal Gates

Runtime performance must match the adaptive quality tiers in `packages/avatar-engine/src/index.ts`:

| Tier | Condition | Target FPS | Camera | Blendshapes |
| --- | --- | --- | --- | --- |
| `high` | `cameraOptIn && !thermalThrottled && benchmarkedFps >= 24` | 30 | On | 52 |
| `medium` | `cameraOptIn && !thermalThrottled && 12 <= benchmarkedFps < 24` | 15 | On | 52 |
| `manual_only` | `!cameraOptIn \|\| thermalThrottled \|\| benchmarkedFps < 12` | 0 | Off | 0 |

Required release gates for live expression tracking:
- **Per-frame processing latency:** p95 inference + One-Euro smoothing stays within the active tier frame budget (`<= 33 ms` at 30 FPS, `<= 66 ms` at 15 FPS).
- **Thermal degradation:** Transitioning to `thermalThrottled = true` must immediately stop capture and drop to `manual_only` with zero lingering camera tracks or buffered frames.
- **Reduced motion:** When `AvatarProfile.reducedMotion` is `true`, `resolveAvatarRenderState` zeroes dynamic rig offsets and disables continuous animation, keeping discrete preset changes instant and jitter-free.

---

## 5. Honest Limitations

- Facial movement blendshapes do not reliably infer internal emotions; AURA frames the feature as **"Live expression mirror"** and treats any suggestion as optional and sender-confirmed.
- No optional ONNX artifact is required to build, test, or ship AURA.
