import type { DecryptedMessagePayload, EncryptedEnvelopeDTO } from "@aura/contracts";
import {
  assertCipherVersionAllowed,
  assertZeroPlaintextPayload,
  type CryptoRuntimeMode,
  type ProductionCipherVersion,
} from "../guards.js";

/** Authenticated sender identity bound into envelope AAD and verified on decrypt. */
export interface AuthenticatedSender {
  userId: string;
  deviceId: string;
  identityKeyB64: string;
}

/** Recipient device key bundle used for per-device fan-out encryption. */
export interface RecipientDeviceBundle {
  userId: string;
  deviceId: string;
  identityKeyB64: string;
  prekeyId?: string;
  prekeyPublicKeyB64?: string;
  revoked: boolean;
  revokedAt?: string;
}

/** Local device decryption context backed by platform keystore handles. */
export interface LocalDeviceContext {
  userId: string;
  deviceId: string;
  identityKeyB64: string;
  /** Opaque platform keystore / native driver handle (never raw private key material in JS). */
  privateKeyHandle: string;
  /** Optional map of `${senderUserId}:${senderDeviceId}` -> pinned sender identity key base64. */
  expectedSenderIdentityKeys?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
}

/** Per-device authenticated encrypted envelope produced by ProductionCryptoAdapter. */
export interface DeviceEnvelope extends EncryptedEnvelopeDTO {
  cipherVersion: ProductionCipherVersion;
  senderUserId: string;
  senderIdentityKeyB64: string;
  recipientUserId: string;
  recipientDeviceId: string;
  recipientIdentityKeyB64: string;
  messageCounter?: number;
}

export interface DriverEncryptRequest {
  conversationId: string;
  messageId: string;
  sender: AuthenticatedSender;
  recipient: RecipientDeviceBundle;
  associatedDataB64: string;
  plaintext: Uint8Array;
}

export interface DriverEncryptResponse {
  ciphertextB64: string;
  nonceB64: string;
  authTagB64: string;
  keyId: string;
  messageCounter?: number;
}

export interface DriverDecryptRequest {
  envelope: DeviceEnvelope;
  localDevice: LocalDeviceContext;
  associatedDataB64: string;
  ciphertextB64: string;
  nonceB64: string;
  authTagB64: string;
  keyId: string;
}

export interface DriverDecryptResponse {
  plaintext: Uint8Array;
}

/**
 * Strict boundary for an audited native E2EE protocol driver (e.g., libsignal or OpenMLS via UniFFI).
 * No custom Double Ratchet or homemade cryptographic primitives live in this package.
 */
export interface ProductionProtocolDriver {
  readonly cipherVersion: ProductionCipherVersion;
  readonly driverName: string;
  readonly isAudited: boolean;
  encrypt(request: DriverEncryptRequest): Promise<DriverEncryptResponse>;
  decrypt(request: DriverDecryptRequest): Promise<DriverDecryptResponse>;
}

export interface ProductionCryptoAdapterOptions {
  driver?: ProductionProtocolDriver;
  mode?: CryptoRuntimeMode;
  expectedCipherVersion?: ProductionCipherVersion;
  pinnedRecipientIdentityKeys?: Map<string, string>;
  replayWindowSize?: number;
}

export interface AssociatedDataInput {
  conversationId: string;
  clientMsgId: string;
  senderUserId: string;
  senderDeviceId: string;
  senderIdentityKeyB64: string;
  recipientUserId: string;
  recipientDeviceId: string;
  recipientIdentityKeyB64: string;
  cipherVersion: ProductionCipherVersion;
}

function bytesToB64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

/**
 * Builds canonical base64-encoded associated data (AAD) binding routing and identity metadata
 * so any tampering with conversation, message, sender, recipient, or cipher version fails auth.
 */
export function buildEnvelopeAssociatedData(input: AssociatedDataInput): string {
  const canonical = JSON.stringify([
    "aura-e2ee-aad-v1",
    input.cipherVersion,
    input.conversationId,
    input.clientMsgId,
    input.senderUserId,
    input.senderDeviceId,
    input.senderIdentityKeyB64,
    input.recipientUserId,
    input.recipientDeviceId,
    input.recipientIdentityKeyB64,
  ]);
  return bytesToB64(new TextEncoder().encode(canonical));
}

function assertNonEmpty(value: string, fieldName: string): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Invalid crypto envelope field "${fieldName}": must be a non-empty string.`);
  }
}

function lookupPinnedKey(
  source: ReadonlyMap<string, string> | Readonly<Record<string, string>> | undefined,
  key: string
): string | undefined {
  if (!source) {
    return undefined;
  }
  if (source instanceof Map) {
    return source.get(key);
  }
  return Object.prototype.hasOwnProperty.call(source, key)
    ? (source as Readonly<Record<string, string>>)[key]
    : undefined;
}

const DEFAULT_REPLAY_WINDOW_SIZE = 4096;

/**
 * Fail-closed adapter for production E2EE protocols (`signal-dr-v1` / `mls-v1`).
 * Delegates all session cryptography to an injected audited native driver and enforces:
 * - No silent downgrade to `alpha-envelope-v1`
 * - Per-device envelope fan-out
 * - Revoked recipient device rejection
 * - Identity key pinning & changed-key rejection
 * - Authenticated metadata (AAD) binding
 * - Bounded replay protection with out-of-order delivery support
 * - Zero-plaintext outbound envelope verification
 */
export class ProductionCryptoAdapter {
  private readonly driver?: ProductionProtocolDriver;
  private readonly mode: CryptoRuntimeMode;
  private readonly expectedCipherVersion?: ProductionCipherVersion;
  private readonly pinnedRecipientIdentityKeys: Map<string, string>;
  private readonly replayWindowSize: number;
  private readonly seenEnvelopes = new Set<string>();
  private readonly replayOrder: string[] = [];

  constructor(options: ProductionCryptoAdapterOptions = {}) {
    this.driver = options.driver;
    this.mode = options.mode ?? "production";
    this.expectedCipherVersion = options.expectedCipherVersion;
    this.pinnedRecipientIdentityKeys = options.pinnedRecipientIdentityKeys
      ? new Map(options.pinnedRecipientIdentityKeys)
      : new Map();
    this.replayWindowSize = options.replayWindowSize ?? DEFAULT_REPLAY_WINDOW_SIZE;
  }

  get cipherVersion(): ProductionCipherVersion {
    if (this.driver) {
      return this.driver.cipherVersion;
    }
    return this.expectedCipherVersion ?? "signal-dr-v1";
  }

  private requireAuditedDriver(): ProductionProtocolDriver {
    if (!this.driver) {
      throw new Error(
        "No audited native protocol driver registered. Refusing to fall back to alpha-envelope-v1."
      );
    }
    if (!this.driver.isAudited) {
      throw new Error(
        `Protocol driver "${this.driver.driverName}" is unaudited and cannot be used by ProductionCryptoAdapter.`
      );
    }
    assertCipherVersionAllowed(this.driver.cipherVersion, this.mode, {
      previousCipherVersion: this.expectedCipherVersion,
    });
    if (
      this.expectedCipherVersion !== undefined &&
      this.driver.cipherVersion !== this.expectedCipherVersion
    ) {
      throw new Error(
        `Protocol driver cipher version "${this.driver.cipherVersion}" does not match expected "${this.expectedCipherVersion}".`
      );
    }
    return this.driver;
  }

  private buildReplayKey(envelope: DeviceEnvelope): string {
    return [
      envelope.conversationId,
      envelope.senderUserId,
      envelope.senderDeviceId,
      envelope.clientMsgId,
      envelope.recipientDeviceId,
      envelope.nonceB64,
    ].join(":");
  }

  private recordReplayKey(key: string): void {
    this.seenEnvelopes.add(key);
    this.replayOrder.push(key);
    while (this.replayOrder.length > this.replayWindowSize) {
      const oldest = this.replayOrder.shift();
      if (oldest !== undefined) {
        this.seenEnvelopes.delete(oldest);
      }
    }
  }

  async encryptForDevices(
    conversationId: string,
    messageId: string,
    authenticatedSender: AuthenticatedSender,
    recipients: RecipientDeviceBundle[],
    payload: DecryptedMessagePayload
  ): Promise<DeviceEnvelope[]> {
    const driver = this.requireAuditedDriver();

    assertNonEmpty(conversationId, "conversationId");
    assertNonEmpty(messageId, "messageId");
    assertNonEmpty(authenticatedSender.userId, "authenticatedSender.userId");
    assertNonEmpty(authenticatedSender.deviceId, "authenticatedSender.deviceId");
    assertNonEmpty(authenticatedSender.identityKeyB64, "authenticatedSender.identityKeyB64");

    if (!Array.isArray(recipients) || recipients.length === 0) {
      throw new Error("At least one active recipient device bundle is required.");
    }

    const pendingPins = new Map<string, string>();
    // Pre-validate every recipient bundle before encrypting or mutating pinned keys.
    for (const recipient of recipients) {
      assertNonEmpty(recipient.userId, "recipient.userId");
      assertNonEmpty(recipient.deviceId, "recipient.deviceId");
      assertNonEmpty(recipient.identityKeyB64, "recipient.identityKeyB64");

      if (recipient.revoked || Boolean(recipient.revokedAt)) {
        throw new Error(
          `Cannot encrypt for revoked recipient device "${recipient.userId}:${recipient.deviceId}".`
        );
      }

      const pinKey = `${recipient.userId}:${recipient.deviceId}`;
      const pinnedIdentityKey = this.pinnedRecipientIdentityKeys.get(pinKey);
      if (pinnedIdentityKey !== undefined && pinnedIdentityKey !== recipient.identityKeyB64) {
        throw new Error(
          `Recipient identity key has changed for "${pinKey}". Explicit user re-verification is required.`
        );
      }

      const pendingIdentityKey = pendingPins.get(pinKey);
      if (pendingIdentityKey !== undefined && pendingIdentityKey !== recipient.identityKeyB64) {
        throw new Error(
          `Conflicting duplicate recipient identity keys provided for "${pinKey}".`
        );
      }
      if (pinnedIdentityKey === undefined && pendingIdentityKey === undefined) {
        pendingPins.set(pinKey, recipient.identityKeyB64);
      }
    }

    const plaintext = new TextEncoder().encode(JSON.stringify(payload));
    const envelopes: DeviceEnvelope[] = [];
    const createdAtClient = new Date().toISOString();

    for (const recipient of recipients) {
      const associatedDataB64 = buildEnvelopeAssociatedData({
        conversationId,
        clientMsgId: messageId,
        senderUserId: authenticatedSender.userId,
        senderDeviceId: authenticatedSender.deviceId,
        senderIdentityKeyB64: authenticatedSender.identityKeyB64,
        recipientUserId: recipient.userId,
        recipientDeviceId: recipient.deviceId,
        recipientIdentityKeyB64: recipient.identityKeyB64,
        cipherVersion: driver.cipherVersion,
      });

      const encrypted = await driver.encrypt({
        conversationId,
        messageId,
        sender: authenticatedSender,
        recipient,
        associatedDataB64,
        plaintext,
      });

      const envelope: DeviceEnvelope = {
        conversationId,
        clientMsgId: messageId,
        senderUserId: authenticatedSender.userId,
        senderDeviceId: authenticatedSender.deviceId,
        senderIdentityKeyB64: authenticatedSender.identityKeyB64,
        recipientUserId: recipient.userId,
        recipientDeviceId: recipient.deviceId,
        recipientIdentityKeyB64: recipient.identityKeyB64,
        cipherVersion: driver.cipherVersion,
        ciphertextB64: encrypted.ciphertextB64,
        nonceB64: encrypted.nonceB64,
        authTagB64: encrypted.authTagB64,
        keyId: encrypted.keyId,
        createdAtClient,
        ...(encrypted.messageCounter !== undefined
          ? { messageCounter: encrypted.messageCounter }
          : {}),
      };

      assertZeroPlaintextPayload(envelope as unknown as Record<string, unknown>);
      envelopes.push(envelope);
    }

    // Commit new TOFU pins only after all per-device encryptions succeed.
    for (const [pinKey, identityKeyB64] of pendingPins.entries()) {
      this.pinnedRecipientIdentityKeys.set(pinKey, identityKeyB64);
    }

    return envelopes;
  }

  async decryptForDevice(
    envelope: DeviceEnvelope,
    localDevice: LocalDeviceContext
  ): Promise<DecryptedMessagePayload> {
    const driver = this.requireAuditedDriver();

    assertCipherVersionAllowed(envelope.cipherVersion, this.mode, {
      previousCipherVersion: driver.cipherVersion,
    });
    if (envelope.cipherVersion !== driver.cipherVersion) {
      throw new Error(
        `Envelope cipher version "${envelope.cipherVersion}" does not match active driver "${driver.cipherVersion}".`
      );
    }

    assertNonEmpty(envelope.conversationId, "envelope.conversationId");
    assertNonEmpty(envelope.clientMsgId, "envelope.clientMsgId");
    assertNonEmpty(envelope.senderUserId, "envelope.senderUserId");
    assertNonEmpty(envelope.senderDeviceId, "envelope.senderDeviceId");
    assertNonEmpty(envelope.senderIdentityKeyB64, "envelope.senderIdentityKeyB64");
    assertNonEmpty(envelope.recipientUserId, "envelope.recipientUserId");
    assertNonEmpty(envelope.recipientDeviceId, "envelope.recipientDeviceId");
    assertNonEmpty(envelope.recipientIdentityKeyB64, "envelope.recipientIdentityKeyB64");
    assertNonEmpty(envelope.nonceB64, "envelope.nonceB64");
    assertNonEmpty(envelope.ciphertextB64, "envelope.ciphertextB64");
    assertNonEmpty(envelope.authTagB64, "envelope.authTagB64");

    if (
      envelope.recipientUserId !== localDevice.userId ||
      envelope.recipientDeviceId !== localDevice.deviceId
    ) {
      throw new Error(
        `Envelope recipient "${envelope.recipientUserId}:${envelope.recipientDeviceId}" does not match local device "${localDevice.userId}:${localDevice.deviceId}".`
      );
    }

    if (envelope.recipientIdentityKeyB64 !== localDevice.identityKeyB64) {
      throw new Error(
        "Envelope recipient identity key does not match local device identity key."
      );
    }

    const senderKeyId = `${envelope.senderUserId}:${envelope.senderDeviceId}`;
    const expectedSenderKey = lookupPinnedKey(localDevice.expectedSenderIdentityKeys, senderKeyId);
    if (expectedSenderKey !== undefined && expectedSenderKey !== envelope.senderIdentityKeyB64) {
      throw new Error(
        `Sender identity key has changed for "${senderKeyId}". Explicit user re-verification is required.`
      );
    }

    const replayKey = this.buildReplayKey(envelope);
    if (this.seenEnvelopes.has(replayKey)) {
      throw new Error(
        `Replayed envelope detected for message "${envelope.clientMsgId}" in conversation "${envelope.conversationId}".`
      );
    }

    const associatedDataB64 = buildEnvelopeAssociatedData({
      conversationId: envelope.conversationId,
      clientMsgId: envelope.clientMsgId,
      senderUserId: envelope.senderUserId,
      senderDeviceId: envelope.senderDeviceId,
      senderIdentityKeyB64: envelope.senderIdentityKeyB64,
      recipientUserId: envelope.recipientUserId,
      recipientDeviceId: envelope.recipientDeviceId,
      recipientIdentityKeyB64: envelope.recipientIdentityKeyB64,
      cipherVersion: envelope.cipherVersion,
    });

    const decrypted = await driver.decrypt({
      envelope,
      localDevice,
      associatedDataB64,
      ciphertextB64: envelope.ciphertextB64,
      nonceB64: envelope.nonceB64,
      authTagB64: envelope.authTagB64,
      keyId: envelope.keyId,
    });

    const payload = JSON.parse(
      new TextDecoder().decode(decrypted.plaintext)
    ) as DecryptedMessagePayload;

    if (payload.messageId !== envelope.clientMsgId) {
      throw new Error(
        `Authenticated message metadata mismatch: payload messageId "${payload.messageId}" does not match envelope clientMsgId "${envelope.clientMsgId}".`
      );
    }

    this.recordReplayKey(replayKey);
    return payload;
  }
}
