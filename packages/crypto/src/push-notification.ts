import type {
  DecryptedMessagePayload,
  EncryptedPushWakePayload,
  LockScreenNotificationDisplay,
} from "@aura/contracts";
import { assertZeroPlaintextPayload } from "./guards.js";

const FORBIDDEN_WAKE_METADATA_FIELDS = new Set([
  "text",
  "intent",
  "mood",
  "moodLabel",
  "emotion",
  "landmarks",
  "rawLandmarks",
  "rawExpression",
  "blendshapes",
  "body",
  "preview",
  "title",
  "subtitle",
  "alert",
  "message",
  "excerpt",
  "content",
  "userApprovedExcerpt",
]);

function assertOpaqueRecordRecursive(value: unknown, path: string): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertOpaqueRecordRecursive(value[i], `${path}[${i}]`);
    }
    return;
  }
  if (typeof value !== "object" || value === null) {
    return;
  }
  const record = value as Record<string, unknown>;
  assertZeroPlaintextPayload(record);
  for (const [key, entry] of Object.entries(record)) {
    if (FORBIDDEN_WAKE_METADATA_FIELDS.has(key)) {
      const fullPath = path ? `${path}.${key}` : key;
      throw new Error(
        `AURA privacy invariant violated: forbidden plaintext/biometric field "${fullPath}" in push wake metadata.`
      );
    }
    assertOpaqueRecordRecursive(entry, path ? `${path}.${key}` : key);
  }
}

/**
 * Server-side guard ensuring opaque push wake metadata contains zero plaintext,
 * intent, mood, landmark, blendshape, body, or preview fields at any nesting depth.
 */
export function assertOpaqueWakeMetadata(payload: unknown): void {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new Error("AURA privacy invariant violated: push wake metadata must be a plain object.");
  }
  assertOpaqueRecordRecursive(payload, "");
}

/**
 * Server-side guard before dispatching an APNs/FCM wake payload.
 * Ensures no plaintext message, intent, or mood label is ever sent to Apple/Google push relays.
 */
export function assertOpaquePushPayload(payload: EncryptedPushWakePayload): void {
  assertZeroPlaintextPayload(payload as unknown as Record<string, unknown>);
  if (!payload.ciphertextB64 || !payload.nonceB64) {
    throw new Error("Push wake payload must contain encrypted ciphertext and nonce.");
  }
}

/**
 * Formats a locally decrypted message for the iOS Notification Service Extension
 * or Android FirebaseMessagingService lock-screen banner.
 * Defaults to generic "New message" when hidden/locked/key unavailable.
 */
export function formatLockScreenNotification(
  senderDisplayName: string,
  decrypted: DecryptedMessagePayload | null,
  hideContentAndIntent = true
): LockScreenNotificationDisplay {
  if (hideContentAndIntent || !decrypted) {
    const cleanSender = senderDisplayName?.trim();
    return {
      title: "AURA",
      body: cleanSender ? `New message from ${cleanSender}` : "New message",
      isFallback: true,
    };
  }

  if (decrypted.subtype === "clarification_request") {
    return {
      title: senderDisplayName,
      body: "Asked for a quick clarification",
      isFallback: false,
    };
  }

  const intentLabel = decrypted.intent?.label
    ? decrypted.intent.label.charAt(0).toUpperCase() + decrypted.intent.label.slice(1)
    : null;

  return {
    title: intentLabel ? `${senderDisplayName} • ${intentLabel}` : senderDisplayName,
    body: decrypted.text,
    isFallback: false,
  };
}

