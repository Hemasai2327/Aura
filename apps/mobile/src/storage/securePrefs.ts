import * as SecureStore from "expo-secure-store";

const HIDE_LOCK_KEY = "aura.privacy.hide_lock_content";
const ANTI_SCREENSHOT_KEY = "aura.privacy.anti_screenshot";

export async function getPrivacyPref(key: "hideLockContent" | "antiScreenshot"): Promise<boolean> {
  const storeKey = key === "hideLockContent" ? HIDE_LOCK_KEY : ANTI_SCREENSHOT_KEY;
  const val = await SecureStore.getItemAsync(storeKey);
  return val === "true";
}

export async function setPrivacyPref(
  key: "hideLockContent" | "antiScreenshot",
  enabled: boolean
): Promise<void> {
  const storeKey = key === "hideLockContent" ? HIDE_LOCK_KEY : ANTI_SCREENSHOT_KEY;
  await SecureStore.setItemAsync(storeKey, enabled ? "true" : "false");
}

