"""
AURA Situation-Aware Facial Expression Trainer (OpenCV + MediaPipe + ONNX)

Captures ephemeral 52-blendshape vectors via OpenCV + MediaPipe FaceLandmarker
(never saving raw camera frames), conditions them on a SituationContext
(casual, busy_work, late_night, playful), and exports a lightweight ONNX model
for on-device inference.
"""

import argparse
import json
from pathlib import Path
from typing import Iterable, List, Set, Tuple

import cv2
import numpy as np
from sklearn.neural_network import MLPClassifier
from sklearn.metrics import classification_report

SITUATIONS = ["casual", "busy_work", "late_night", "playful"]
INTENTS = ["agreeing", "calm", "busy", "reassuring", "joking"]


def encode_situation(situation: str) -> List[float]:
    return [1.0 if s == situation else 0.0 for s in SITUATIONS]


def capture_samples_opencv(
    landmarker,
    situation: str,
    intent: str,
    num_samples: int = 60,
) -> List[dict]:
    """Capture blendshape vectors using OpenCV without persisting raw frames."""
    cap = cv2.VideoCapture(0)
    if not cap.isOpened():
        raise RuntimeError("Could not open webcam via OpenCV.")

    samples: List[dict] = []
    print(f"Capturing {num_samples} samples for situation={situation}, intent={intent}. Press 'q' to stop.")

    try:
        while len(samples) < num_samples:
            ok, frame = cap.read()
            if not ok:
                continue

            rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            import mediapipe as mp  # lazy import for headless training mode

            mp_image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
            result = landmarker.detect(mp_image)

            if result.face_blendshapes:
                scores = [float(c.score) for c in result.face_blendshapes[0]]
                samples.append({"blendshapes": scores, "situation": situation, "intent": intent})

            cv2.putText(
                frame,
                f"{situation} -> {intent} ({len(samples)}/{num_samples})",
                (16, 36),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.8,
                (140, 242, 189),
                2,
            )
            cv2.imshow("AURA Calibration (frames discarded)", frame)
            if cv2.waitKey(1) & 0xFF == ord("q"):
                break
    finally:
        cap.release()
        cv2.destroyAllWindows()

    return samples


def build_features(records: List[dict]) -> Tuple[np.ndarray, np.ndarray]:
    x_rows, y_rows = [], []
    for rec in records:
        vec = list(rec["blendshapes"]) + encode_situation(rec["situation"])
        x_rows.append(vec)
        y_rows.append(INTENTS.index(rec["intent"]))
    return np.array(x_rows, dtype=np.float32), np.array(y_rows, dtype=np.int64)


def assert_participant_disjoint(
    train_ids: Iterable[str],
    val_ids: Iterable[str],
    test_ids: Iterable[str],
) -> None:
    """Raise ValueError if any participant appears in more than one split."""
    train_set: Set[str] = set(train_ids)
    val_set: Set[str] = set(val_ids)
    test_set: Set[str] = set(test_ids)

    overlaps = []
    train_val = sorted(train_set & val_set)
    train_test = sorted(train_set & test_set)
    val_test = sorted(val_set & test_set)

    if train_val:
        overlaps.append(f"train/val: {train_val}")
    if train_test:
        overlaps.append(f"train/test: {train_test}")
    if val_test:
        overlaps.append(f"val/test: {val_test}")

    if overlaps:
        raise ValueError(
            "Participant leakage detected across dataset splits (" + "; ".join(overlaps) + ")"
        )


def train_and_export(dataset_path: Path, onnx_out: Path) -> None:
    records = [json.loads(line) for line in dataset_path.read_text().splitlines() if line.strip()]
    x, y = build_features(records)

    if not records:
        raise ValueError("Dataset is empty; participant-disjoint split requires labeled records.")

    invalid_rows = [
        idx
        for idx, rec in enumerate(records)
        if not isinstance(rec.get("participant_id"), str) or not rec["participant_id"].strip()
    ]
    if invalid_rows:
        raise ValueError(
            "Every record must include a non-empty string 'participant_id'; "
            f"missing or invalid at row(s): {invalid_rows[:5]}"
        )

    participants = sorted({rec["participant_id"].strip() for rec in records})
    if len(participants) < 3:
        raise ValueError("Participant-disjoint split requires at least 3 distinct participants.")
    split_train_end = max(1, int(len(participants) * 0.6))
    split_val_end = max(split_train_end + 1, int(len(participants) * 0.8))
    if split_val_end >= len(participants):
        split_val_end = len(participants) - 1
    train_ids = set(participants[:split_train_end])
    val_ids = set(participants[split_train_end:split_val_end])
    test_ids = set(participants[split_val_end:])
    assert_participant_disjoint(train_ids, val_ids, test_ids)

    train_mask = np.array([r["participant_id"].strip() in train_ids for r in records])
    val_mask = np.array([r["participant_id"].strip() in val_ids for r in records])
    x_train, y_train = x[train_mask], y[train_mask]
    x_val, y_val = x[val_mask], y[val_mask]

    clf = MLPClassifier(hidden_layer_sizes=(64, 32), max_iter=400, random_state=42)
    clf.fit(x_train, y_train)
    preds = clf.predict(x_val)
    print(classification_report(y_val, preds, target_names=INTENTS, zero_division=0))

    from skl2onnx import convert_sklearn
    from skl2onnx.common.data_types import FloatTensorType

    initial_type = [("features", FloatTensorType([None, x.shape[1]]))]
    onnx_model = convert_sklearn(clf, initial_types=initial_type)
    onnx_out.write_bytes(onnx_model.SerializeToString())
    print(f"Exported ONNX model to {onnx_out} ({onnx_out.stat().st_size} bytes)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Train AURA situation-aware expression mapper.")
    parser.add_argument("--dataset", type=Path, required=True, help="JSONL file of blendshapes + situation + intent")
    parser.add_argument("--out", type=Path, default=Path("situation_expression_mapper.onnx"))
    args = parser.parse_args()
    train_and_export(args.dataset, args.out)

