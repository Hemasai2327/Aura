import type { AuraCryptoAdapter } from "../index.js";
import type { DecryptedMessagePayload, EncryptedEnvelopeDTO } from "@aura/contracts";

/**
 * Placeholder slot for audited libsignal (Rust via UniFFI) or OpenMLS integration.
 * Public launch gate: do NOT advertise full forward-secret E2EE until this adapter
 * is implemented, tested with vector fixtures, and independently audited.
 */
export class LibsignalAdapterStub implements AuraCryptoAdapter {
  readonly cipherVersion = "signal-dr-v1" as const;

  async encryptMessageEnvelope(
    _conversationId: string,
    _clientMsgId: string,
    _senderDeviceId: string,
    _peerPublicKeyB64: string,
    _payload: DecryptedMessagePayload
  ): Promise<EncryptedEnvelopeDTO> {
    throw new Error("libsignal native bridge not wired yet. Use alpha-envelope-v1 for closed alpha.");
  }

  async decryptMessageEnvelope(
    _envelope: EncryptedEnvelopeDTO,
    _localPrivateKeyB64: string
  ): Promise<DecryptedMessagePayload> {
    throw new Error("libsignal native bridge not wired yet.");
  }
}
