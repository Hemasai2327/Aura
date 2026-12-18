import type { DecryptedMessagePayload, EncryptedEnvelopeDTO } from "@aura/contracts";

/**
 * Pluggable E2EE adapter contract.
 * - Alpha: honest client-side envelope encryption (not full forward-secret Double Ratchet).
 * - Public launch gate: swap implementation for audited `libsignal` (Rust UniFFI) or `OpenMLS`.
 */
export interface AuraCryptoAdapter {
  readonly cipherVersion: EncryptedEnvelopeDTO["cipherVersion"];
  encryptMessageEnvelope(
    conversationId: string,
    clientMsgId: string,
    senderDeviceId: string,
    peerPublicKeyB64: string,
    payload: DecryptedMessagePayload
  ): Promise<EncryptedEnvelopeDTO>;
  decryptMessageEnvelope(
    envelope: EncryptedEnvelopeDTO,
    localPrivateKeyB64: string
  ): Promise<DecryptedMessagePayload>;
}

const FORBIDDEN_PLAINTEXT_FIELDS = new Set([
  "text",
  "body",
  "intent",
  "emotion",
  "moodLabel",
  "rawLandmarks",
  "blendshapes",
]);

/** Runtime guard to prevent accidental plaintext or biometric leakage into server payloads/logs. */
export function assertZeroPlaintextPayload(obj: Record<string, unknown>): void {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_PLAINTEXT_FIELDS.has(key)) {
      throw new Error(
        `AURA privacy invariant violated: forbidden plaintext/biometric field "${key}" in server payload.`
      );
    }
  }
}

/** O(1) sender-key ID rotation helper for AURA Mood visibility lists. */
export function shouldRotateMoodSenderKey(
  previousAllowedIds: string[],
  nextAllowedIds: string[]
): boolean {
  const nextSet = new Set(nextAllowedIds);
  // Rotate ONLY when a contact is removed from visibility (prevents viewing future moods)
  return previousAllowedIds.some((id) => !nextSet.has(id));
}

export { assertOpaquePushPayload, formatLockScreenNotification } from "./push-notification.js";
export { AlphaEnvelopeAdapter, generateAlphaDeviceKeypair } from "./adapters/alpha-envelope.js";
export { LibsignalAdapterStub } from "./adapters/libsignal.stub.js";
