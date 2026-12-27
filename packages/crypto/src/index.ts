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

export {
  assertCipherVersionAllowed,
  assertZeroPlaintextPayload,
  type CipherVersion,
  type CipherVersionGuardOptions,
  type CryptoRuntimeMode,
  type ProductionCipherVersion,
} from "./guards.js";

/** O(1) sender-key ID rotation helper for AURA Mood visibility lists. */
export function shouldRotateMoodSenderKey(
  previousAllowedIds: string[],
  nextAllowedIds: string[]
): boolean {
  const nextSet = new Set(nextAllowedIds);
  // Rotate ONLY when a contact is removed from visibility (prevents viewing future moods)
  return previousAllowedIds.some((id) => !nextSet.has(id));
}

export {
  assertOpaquePushPayload,
  assertOpaqueWakeMetadata,
  formatLockScreenNotification,
} from "./push-notification.js";
export { AlphaEnvelopeAdapter, generateAlphaDeviceKeypair } from "./adapters/alpha-envelope.js";
export { LibsignalAdapterStub } from "./adapters/libsignal.stub.js";
export {
  ProductionCryptoAdapter,
  buildEnvelopeAssociatedData,
  type AssociatedDataInput,
  type AuthenticatedSender,
  type DeviceEnvelope,
  type DriverDecryptRequest,
  type DriverDecryptResponse,
  type DriverEncryptRequest,
  type DriverEncryptResponse,
  type LocalDeviceContext,
  type ProductionCryptoAdapterOptions,
  type ProductionProtocolDriver,
  type RecipientDeviceBundle,
} from "./adapters/production-adapter.js";
