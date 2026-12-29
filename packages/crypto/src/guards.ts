import type { EncryptedEnvelopeDTO } from "@aura/contracts";

export type CipherVersion = EncryptedEnvelopeDTO["cipherVersion"];
export type ProductionCipherVersion = Exclude<CipherVersion, "alpha-envelope-v1">;
export type CryptoRuntimeMode = "development" | "demo" | "test" | "staging" | "production";

export interface CipherVersionGuardOptions {
  /** Previously established cipher version for this conversation/device session. */
  previousCipherVersion?: CipherVersion;
}

const KNOWN_CIPHER_VERSIONS = new Set<string>(["alpha-envelope-v1", "signal-dr-v1", "mls-v1"]);
const PRODUCTION_CIPHER_VERSIONS = new Set<string>(["signal-dr-v1", "mls-v1"]);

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

/**
 * Explicit no-downgrade cipher policy guard.
 * - Rejects unknown/unsupported cipher versions in all modes (fail closed).
 * - Rejects `alpha-envelope-v1` in `staging` and `production`.
 * - Prevents silent downgrade from any production cipher (`signal-dr-v1`, `mls-v1`)
 *   to `alpha-envelope-v1` in all modes.
 */
export function assertCipherVersionAllowed(
  cipherVersion: CipherVersion,
  mode: CryptoRuntimeMode,
  options?: CipherVersionGuardOptions
): void {
  if (!KNOWN_CIPHER_VERSIONS.has(cipherVersion)) {
    throw new Error(`Unsupported or unknown cipher version "${String(cipherVersion)}".`);
  }

  const prev = options?.previousCipherVersion;
  if (
    prev !== undefined &&
    PRODUCTION_CIPHER_VERSIONS.has(prev) &&
    cipherVersion === "alpha-envelope-v1"
  ) {
    throw new Error(
      `Cipher downgrade rejected: cannot downgrade from "${prev}" to "${cipherVersion}".`
    );
  }

  if (
    cipherVersion === "alpha-envelope-v1" &&
    (mode === "staging" || mode === "production")
  ) {
    throw new Error(
      `Cipher version "alpha-envelope-v1" is forbidden in "${mode}" mode. An audited production protocol driver is required.`
    );
  }
}

