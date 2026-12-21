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

