import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_ENCRYPTED_ENVELOPE_BYTES,
  SchemaValidationError,
  parseEnvelope,
  parseRegisterDTO,
  parseReportAbuseDTO,
} from "../dist/index.js";

const VALID_UUID_1 = "11111111-1111-4111-8111-111111111111";
const VALID_UUID_2 = "22222222-2222-4222-8222-222222222222";
const VALID_UUID_3 = "33333333-3333-4333-8333-333333333333";

function validEnvelope() {
  return {
    conversationId: VALID_UUID_1,
    clientMsgId: VALID_UUID_2,
    senderDeviceId: VALID_UUID_3,
    cipherVersion: "alpha-envelope-v1",
    ciphertextB64: "SGVsbG8=",
    nonceB64: "MTIzNDU2Nzg5MDEy",
    authTagB64: "MTIzNDU2Nzg5MDEyMzQ1Ng==",
    keyId: "alpha1:k1",
    createdAtClient: "2026-01-01T00:00:00.000Z",
  };
}

test("parseEnvelope accepts a valid EncryptedEnvelopeDTO", () => {
  const parsed = parseEnvelope(validEnvelope());
  assert.equal(parsed.conversationId, VALID_UUID_1);
  assert.equal(parsed.cipherVersion, "alpha-envelope-v1");
});

test("parseEnvelope rejects invalid UUIDs, invalid base64, and unrecognized cipherVersion", () => {
  assert.throws(
    () => parseEnvelope({ ...validEnvelope(), conversationId: "not-a-uuid" }),
    (err) => err instanceof SchemaValidationError && err.statusCode === 400
  );

  assert.throws(
    () => parseEnvelope({ ...validEnvelope(), ciphertextB64: "not!valid!base64" }),
    (err) => err instanceof SchemaValidationError && err.statusCode === 400
  );

  assert.throws(
    () => parseEnvelope({ ...validEnvelope(), cipherVersion: "unknown-v99" }),
    (err) => err instanceof SchemaValidationError && err.statusCode === 400
  );
});

test("parseEnvelope rejects unknown keys and unexpected nested plaintext fields with 400", () => {
  assert.throws(
    () => parseEnvelope({ ...validEnvelope(), text: "leaked plaintext" }),
    (err) => err instanceof SchemaValidationError && err.statusCode === 400
  );

  assert.throws(
    () =>
      parseEnvelope({
        ...validEnvelope(),
        extraNested: { text: "secret" },
      }),
    (err) => err instanceof SchemaValidationError && err.statusCode === 400
  );
});

test("parseEnvelope rejects excessive envelope (> 64 KiB) with 413", () => {
  const oversized = Buffer.alloc(MAX_ENCRYPTED_ENVELOPE_BYTES + 1024, "a").toString("base64");
  assert.throws(
    () => parseEnvelope({ ...validEnvelope(), ciphertextB64: oversized }),
    (err) => err instanceof SchemaValidationError && err.statusCode === 413
  );
});

test("parseRegisterDTO requires literal boolean true for ageConfirmed18Plus", () => {
  const base = {
    handle: "ananya_18",
    emailHash: "a".repeat(64),
    ageConfirmed18Plus: true,
    platform: "android",
    identityKey: "MTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTI=",
  };

  assert.equal(parseRegisterDTO(base).ageConfirmed18Plus, true);

  for (const badAge of ["true", "1", 1, false, null, undefined]) {
    assert.throws(
      () => parseRegisterDTO({ ...base, ageConfirmed18Plus: badAge }),
      (err) => err instanceof SchemaValidationError && err.statusCode === 400
    );
  }
});

test("parseReportAbuseDTO rejects unexpected nested plaintext field", () => {
  assert.throws(
    () =>
      parseReportAbuseDTO({
        reportedUserId: VALID_UUID_1,
        reason: "harassment",
        messageFrankingProof: {
          messageId: VALID_UUID_2,
          senderSignatureB64: "SGVsbG8=",
          userApprovedExcerpt: "excerpt",
          timestamp: "2026-01-01T00:00:00.000Z",
          text: "unexpected",
        },
      }),
    (err) => err instanceof SchemaValidationError && err.statusCode === 400
  );
});

test("parseEnvelope accepts AlphaEnvelopeAdapter base64 keyId (+, /, =)", () => {
  const alphaKeyId = "alpha1:AbCd+/1234567890AbCdEfGhIjKlMnOpQrStUvWxYz0=";
  const parsed = parseEnvelope({ ...validEnvelope(), keyId: alphaKeyId });
  assert.equal(parsed.keyId, alphaKeyId);
});
