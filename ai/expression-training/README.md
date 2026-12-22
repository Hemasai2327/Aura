# AURA Situation-Aware Expression Training

This pipeline trains a lightweight on-device classifier that adapts facial blendshapes to different situations (`casual`, `busy_work`, `late_night`, `playful`) without storing raw face photos or videos.

## Setup
```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
```

## How It Works
1. **OpenCV + MediaPipe Capture:** `capture_samples_opencv()` reads webcam frames in RAM, extracts only the 52 anonymized float blendshape coefficients, and discards every frame immediately.
2. **Situation Conditioning:** Features concatenate `[52 blendshapes + 4-dim situation one-hot]`, so the same brow furrow or squint can map to `busy` during `busy_work` and `calm` / `sleepy` during `late_night`.
3. **ONNX Export:** `train_situation_mapper.py --dataset samples.jsonl --out situation_expression_mapper.onnx` exports a compact MLP for on-device `ONNX Runtime` / `LiteRT`.

