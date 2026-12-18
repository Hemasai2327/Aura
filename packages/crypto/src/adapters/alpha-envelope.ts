import type { AuraCryptoAdapter } from "../index.js";
import type { DecryptedMessagePayload, EncryptedEnvelopeDTO } from "@aura/contracts";

function toB64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function fromB64(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function deriveAesKey(
  privateKey: CryptoKey,
  peerPublicKey: CryptoKey,
  conversationId: string
): Promise<CryptoKey> {
  const subtle = globalThis.crypto.subtle;
  const sharedBits = await subtle.deriveBits(
    { name: "X25519", public: peerPublicKey } as EcdhKeyDeriveParams,
    privateKey,
    256
  );

  const hkdfKey = await subtle.importKey("raw", sharedBits, "HKDF", false, ["deriveKey"]);
  const enc = new TextEncoder();
  return subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: enc.encode(conversationId),
      info: enc.encode("aura-alpha-envelope-v1"),
    },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

/**
 * Generates an X25519 device keypair (raw public key base64 + pkcs8 private key base64).
 */
export async function generateAlphaDeviceKeypair(): Promise<{
  publicKeyB64: string;
  privateKeyB64: string;
}> {
  const subtle = globalThis.crypto.subtle;
  const pair = (await subtle.generateKey({ name: "X25519" } as EcKeyGenParams, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const pubRaw = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  const privPkcs8 = new Uint8Array(await subtle.exportKey("pkcs8", pair.privateKey));
  return {
    publicKeyB64: toB64(pubRaw),
    privateKeyB64: toB64(privPkcs8),
  };
}

/**
 * Honest closed-alpha envelope adapter (ephemeral X25519 + HKDF-SHA256 + AES-256-GCM).
 * Public launch gate: swap for audited libsignal / OpenMLS in LibsignalAdapterStub.
 */
export class AlphaEnvelopeAdapter implements AuraCryptoAdapter {
  readonly cipherVersion = "alpha-envelope-v1" as const;

  async encryptMessageEnvelope(
    conversationId: string,
    clientMsgId: string,
    senderDeviceId: string,
    peerPublicKeyB64: string,
    payload: DecryptedMessagePayload
  ): Promise<EncryptedEnvelopeDTO> {
    const subtle = globalThis.crypto.subtle;
    const eph = (await subtle.generateKey({ name: "X25519" } as EcKeyGenParams, true, [
      "deriveBits",
    ])) as CryptoKeyPair;

    const peerPub = await subtle.importKey(
      "raw",
      toArrayBuffer(fromB64(peerPublicKeyB64)),
      { name: "X25519" } as EcKeyImportParams,
      false,
      []
    );

    const aesKey = await deriveAesKey(eph.privateKey, peerPub, conversationId);
    const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const plaintextBytes = new TextEncoder().encode(JSON.stringify(payload));
    const encrypted = new Uint8Array(
      await subtle.encrypt({ name: "AES-GCM", iv: toArrayBuffer(nonce) }, aesKey, plaintextBytes)
    );

    const ciphertext = encrypted.slice(0, encrypted.length - 16);
    const authTag = encrypted.slice(encrypted.length - 16);
    const ephPubRaw = new Uint8Array(await subtle.exportKey("raw", eph.publicKey));

    return {
      conversationId,
      clientMsgId,
      senderDeviceId,
      cipherVersion: this.cipherVersion,
      ciphertextB64: toB64(ciphertext),
      nonceB64: toB64(nonce),
      authTagB64: toB64(authTag),
      keyId: `alpha1:${toB64(ephPubRaw)}`,
      createdAtClient: new Date().toISOString(),
    };
  }

  async decryptMessageEnvelope(
    envelope: EncryptedEnvelopeDTO,
    localPrivateKeyB64: string
  ): Promise<DecryptedMessagePayload> {
    if (!envelope.keyId.startsWith("alpha1:")) {
      throw new Error(`Unsupported alpha keyId format: ${envelope.keyId}`);
    }
    const ephPubB64 = envelope.keyId.slice("alpha1:".length);
    const subtle = globalThis.crypto.subtle;

    const localPriv = await subtle.importKey(
      "pkcs8",
      toArrayBuffer(fromB64(localPrivateKeyB64)),
      { name: "X25519" } as EcKeyImportParams,
      false,
      ["deriveBits"]
    );
    const ephPub = await subtle.importKey(
      "raw",
      toArrayBuffer(fromB64(ephPubB64)),
      { name: "X25519" } as EcKeyImportParams,
      false,
      []
    );

    const aesKey = await deriveAesKey(localPriv, ephPub, envelope.conversationId);
    const ct = fromB64(envelope.ciphertextB64);
    const tag = fromB64(envelope.authTagB64);
    const combined = new Uint8Array(ct.length + tag.length);
    combined.set(ct, 0);
    combined.set(tag, ct.length);

    const decryptedBuf = await subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(fromB64(envelope.nonceB64)) },
      aesKey,
      toArrayBuffer(combined)
    );

    return JSON.parse(new TextDecoder().decode(decryptedBuf)) as DecryptedMessagePayload;
  }
}
