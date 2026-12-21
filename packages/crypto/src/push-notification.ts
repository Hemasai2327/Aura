import type {
  DecryptedMessagePayload,
  EncryptedPushWakePayload,
  LockScreenNotificationDisplay,
} from "@aura/contracts";
import { assertZeroPlaintextPayload } from "./guards.js";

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
 */
export function formatLockScreenNotification(
  senderDisplayName: string,
  decrypted: DecryptedMessagePayload | null,
  hideContentAndIntent: boolean
): LockScreenNotificationDisplay {
  if (hideContentAndIntent || !decrypted) {
    return {
      title: "AURA",
      body: `New message from ${senderDisplayName}`,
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

