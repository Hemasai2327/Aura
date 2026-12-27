import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ALLOWED_ACCESSORY_IDS,
  DEFAULT_CHARACTERS,
  createDefaultAvatarProfile,
  resolveAvatarRenderState,
  validateAvatarProfile,
} from "../src/index.ts";

test("createDefaultAvatarProfile and validateAvatarProfile accept all 4 characters", () => {
  const characterIds = Object.keys(DEFAULT_CHARACTERS);
  assert.deepEqual(characterIds.sort(), ["kai", "luna", "milo", "nova"]);
  assert.deepEqual([...ALLOWED_ACCESSORY_IDS], ["none", "glasses", "headphones", "halo", "star_pin"]);

  for (const characterId of characterIds) {
    const profile = createDefaultAvatarProfile(characterId);
    const validated = validateAvatarProfile(profile);
    assert.deepEqual(validated, profile);
    assert.equal(validated.characterId, characterId);
    assert.equal(validated.reducedMotion, false);
    assert.ok(ALLOWED_ACCESSORY_IDS.includes(validated.accessoryId));
  }
});

test("validateAvatarProfile rejects invalid characterId, accessoryId, unknown keys, malformed hex colors, and non-booleans", () => {
  const valid = createDefaultAvatarProfile("luna");

  assert.throws(() => validateAvatarProfile(null));
  assert.throws(() => validateAvatarProfile([]));
  assert.throws(() => validateAvatarProfile({ ...valid, characterId: "unknown" }));
  assert.throws(() => validateAvatarProfile({ ...valid, accessoryId: "../evil.svg" }));
  assert.throws(() => validateAvatarProfile({ ...valid, accessoryId: "crown" }));
  assert.throws(() => validateAvatarProfile({ ...valid, extraKey: "unexpected" }));
  assert.throws(() => validateAvatarProfile({ ...valid, primaryColor: "#fff" }));
  assert.throws(() => validateAvatarProfile({ ...valid, primaryColor: "purple" }));
  assert.throws(() => validateAvatarProfile({ ...valid, accentColor: "#12345G" }));
  assert.throws(() => validateAvatarProfile({ ...valid, accentColor: "#1234567" }));
  assert.throws(() => validateAvatarProfile({ ...valid, hasGlasses: "yes" }));
  assert.throws(() => validateAvatarProfile({ ...valid, reducedMotion: 1 }));
});

test("resolveAvatarRenderState zeroes dynamic rig offsets when reducedMotion is enabled", () => {
  const rig = { smile: 0.85, browFurrow: 0.4, blink: 0.2, mouthOpen: 0.6 };

  const reducedProfile = { ...createDefaultAvatarProfile("kai"), reducedMotion: true };
  const reducedState = resolveAvatarRenderState(reducedProfile, rig, "smile");
  assert.equal(reducedState.animate, false);
  assert.equal(reducedState.preset, "smile");
  assert.deepEqual(reducedState.rig, {
    smile: 0,
    browFurrow: 0,
    blink: 0,
    mouthOpen: 0,
  });

  const motionProfile = { ...createDefaultAvatarProfile("nova"), reducedMotion: false };
  const motionState = resolveAvatarRenderState(motionProfile, { smile: 1.4, browFurrow: -0.2, blink: 0.3, mouthOpen: 0.5 }, "thinking");
  assert.equal(motionState.animate, true);
  assert.equal(motionState.preset, "thinking");
  assert.deepEqual(motionState.rig, {
    smile: 1,
    browFurrow: 0,
    blink: 0.3,
    mouthOpen: 0.5,
  });
});
