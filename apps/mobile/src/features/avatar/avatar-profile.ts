import {
  type AvatarProfile,
  createDefaultAvatarProfile,
  validateAvatarProfile,
} from "@aura/avatar-engine";

export const AVATAR_PROFILE_STORAGE_KEY = "aura.avatar_profile.v1";

export interface AvatarProfileStore {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<void> | void;
  removeItem?(key: string): Promise<void> | void;
}

/**
 * Serializes a validated AvatarProfile without any camera, landmark, or blendshape data.
 */
export function serializeAvatarProfile(profile: AvatarProfile): string {
  const validated = validateAvatarProfile(profile);
  return JSON.stringify(validated);
}

/**
 * Parses and strictly validates a persisted AvatarProfile payload.
 * Throws on malformed JSON, unknown keys, invalid IDs, or bad hex colors.
 */
export function parseAvatarProfile(raw: string): AvatarProfile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Invalid avatar profile payload: malformed JSON");
  }
  return validateAvatarProfile(parsed);
}

/**
 * Loads the persisted avatar profile independently of face/camera data.
 * Returns the default Luna profile when no value has been stored yet.
 * Rejects corrupt or invalid stored payloads.
 */
export async function loadAvatarProfile(
  store: AvatarProfileStore,
  key: string = AVATAR_PROFILE_STORAGE_KEY
): Promise<AvatarProfile> {
  const raw = await store.getItem(key);
  if (raw === null || raw === undefined) {
    return createDefaultAvatarProfile("luna");
  }
  if (typeof raw !== "string" || raw.length === 0) {
    throw new Error("Invalid avatar profile payload: expected non-empty JSON string");
  }
  return parseAvatarProfile(raw);
}

/**
 * Validates and persists an avatar profile independently of face/camera data.
 */
export async function saveAvatarProfile(
  store: AvatarProfileStore,
  profile: AvatarProfile,
  key: string = AVATAR_PROFILE_STORAGE_KEY
): Promise<AvatarProfile> {
  const validated = validateAvatarProfile(profile);
  const serialized = JSON.stringify(validated);
  await store.setItem(key, serialized);
  return validated;
}
