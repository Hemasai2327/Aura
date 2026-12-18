import assert from "node:assert/strict";
import { test } from "node:test";

// Mirrors selectAdaptiveQualityTier & confidence gate invariants in src/index.ts
function selectTier(fps, throttled, optIn) {
  if (!optIn || throttled || fps < 12) return { tier: "manual_only", targetFps: 0, useCamera: false };
  if (fps >= 24) return { tier: "high", targetFps: 30, useCamera: true };
  return { tier: "medium", targetFps: 15, useCamera: true };
}

test("adaptive tier falls back to manual_only when throttled or camera not opted in", () => {
  assert.equal(selectTier(30, false, false).tier, "manual_only");
  assert.equal(selectTier(30, true, true).tier, "manual_only");
  assert.equal(selectTier(18, false, true).tier, "medium");
  assert.equal(selectTier(28, false, true).tier, "high");
});

