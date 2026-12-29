import assert from "node:assert/strict";
import { test } from "node:test";
import { createDefaultAvatarProfile } from "@aura/avatar-engine";
import {
  AVATAR_PROFILE_STORAGE_KEY,
  loadAvatarProfile,
  parseAvatarProfile,
  saveAvatarProfile,
  serializeAvatarProfile,
} from "../src/features/avatar/avatar-profile.ts";

function createMemoryStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    async getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    async setItem(key, value) {
      map.set(key, value);
    },
    async removeItem(key) {
      map.delete(key);
    },
  };
}

test("avatar profile persists independently of face/camera data", async () => {
  const store = createMemoryStore();

  const initial = await loadAvatarProfile(store);
  assert.deepEqual(initial, createDefaultAvatarProfile("luna"));

  const custom = {
    characterId: "milo",
    primaryColor: "#D97736",
    accentColor: "#FCD34D",
    hasGlasses: false,
    accessoryId: "headphones",
    reducedMotion: true,
  };

  const saved = await saveAvatarProfile(store, custom);
  assert.deepEqual(saved, custom);

  const raw = store.map.get(AVATAR_PROFILE_STORAGE_KEY);
  assert.equal(typeof raw, "string");
  assert.equal(raw.includes("blendshape"), false);
  assert.equal(raw.includes("landmark"), false);
  assert.equal(raw.includes("frame"), false);

  const loaded = await loadAvatarProfile(store);
  assert.deepEqual(loaded, custom);
});

test("saveAvatarProfile and loadAvatarProfile reject invalid payloads", async () => {
  const store = createMemoryStore();

  await assert.rejects(() =>
    saveAvatarProfile(store, {
      ...createDefaultAvatarProfile("luna"),
      blendshapes: [0.1, 0.2],
    })
  );
  assert.equal(store.map.size, 0);

  await assert.rejects(() =>
    saveAvatarProfile(store, {
      ...createDefaultAvatarProfile("luna"),
      accessoryId: "unsafe_asset",
    })
  );

  store.map.set(AVATAR_PROFILE_STORAGE_KEY, "{not-valid-json");
  await assert.rejects(() => loadAvatarProfile(store));

  store.map.set(
    AVATAR_PROFILE_STORAGE_KEY,
    JSON.stringify({ ...createDefaultAvatarProfile("luna"), primaryColor: "red" })
  );
  await assert.rejects(() => loadAvatarProfile(store));

  assert.throws(() => parseAvatarProfile(JSON.stringify({ characterId: "luna" })));
  assert.throws(() => serializeAvatarProfile({ ...createDefaultAvatarProfile("kai"), primaryColor: "#12" }));
});
