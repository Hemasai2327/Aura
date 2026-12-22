import assert from "node:assert/strict";
import { test } from "node:test";
import { parseServerEnv } from "../dist/config/env.js";
import { SchemaValidationPipe } from "../dist/common/schema-validation.pipe.js";
import { parseEnvelope, parseRegisterDTO } from "@aura/contracts";
import { BadRequestException, PayloadTooLargeException } from "@nestjs/common";

const VALID_PROD_ENV = {
  NODE_ENV: "production",
  PORT: "4000",
  DATABASE_URL: "postgresql://aura:super_strong_db_password@db.aura.internal:5432/aura",
  REDIS_URL: "rediss://cache.aura.internal:6380",
  AURA_API_URL: "https://api.aura.example/v1",
  AURA_SOCKET_URL: "wss://api.aura.example",
  CORS_ORIGIN: "https://app.aura.example,https://admin.aura.example",
  JWT_ACCESS_SECRET: "a_very_strong_random_access_secret_at_least_32_chars",
  JWT_REFRESH_SECRET: "a_very_strong_random_refresh_secret_at_least_32_chars",
  AURA_CRYPTO_MODE: "libsignal-v1",
  AURA_AUTH_MODE: "jwt-verified",
  AURA_ALLOW_DEV_AUTH: "false",
  AURA_DEMO_MODE: "false",
};

test("parseServerEnv fails on missing or insecure production config", () => {
  assert.doesNotThrow(() => parseServerEnv(VALID_PROD_ENV));

  // Missing production URLs / DB / CORS
  for (const key of ["DATABASE_URL", "REDIS_URL", "AURA_API_URL", "AURA_SOCKET_URL", "CORS_ORIGIN"]) {
    const broken = { ...VALID_PROD_ENV };
    delete broken[key];
    assert.throws(() => parseServerEnv(broken), new RegExp(key, "i"));
  }

  // Localhost forbidden in production
  assert.throws(
    () => parseServerEnv({ ...VALID_PROD_ENV, AURA_API_URL: "https://localhost:4000/v1" }),
    /localhost/i
  );

  // Non-HTTPS/WSS forbidden in production
  assert.throws(
    () => parseServerEnv({ ...VALID_PROD_ENV, AURA_API_URL: "http://api.aura.example/v1" }),
    /https/i
  );
  assert.throws(
    () => parseServerEnv({ ...VALID_PROD_ENV, AURA_SOCKET_URL: "ws://api.aura.example" }),
    /wss|https/i
  );

  // Wildcard CORS forbidden in production
  assert.throws(
    () => parseServerEnv({ ...VALID_PROD_ENV, CORS_ORIGIN: "*" }),
    /cors/i
  );
});

test("parseServerEnv allows localhost in development", () => {
  const cfg = parseServerEnv({
    NODE_ENV: "development",
    DATABASE_URL: "postgresql://aura:aura_dev_change_me@localhost:5435/aura?schema=public",
    REDIS_URL: "redis://localhost:6380",
    JWT_ACCESS_SECRET: "dev_only_secret_placeholder",
    JWT_REFRESH_SECRET: "dev_only_secret_placeholder",
    AURA_CRYPTO_MODE: "alpha-envelope-v1",
    AURA_AUTH_MODE: "dev-header",
    AURA_ALLOW_DEV_AUTH: "true",
  });
  assert.equal(cfg.env, "development");
  assert.equal(cfg.apiBaseUrl, "http://localhost:4000/v1");
});

test("SchemaValidationPipe maps invalid age string to 400 and excessive envelope to 413", () => {
  const registerPipe = new SchemaValidationPipe(parseRegisterDTO);
  assert.throws(
    () =>
      registerPipe.transform({
        handle: "alice_18",
        emailHash: "a".repeat(64),
        ageConfirmed18Plus: "true",
        platform: "ios",
        identityKey: "MTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTI=",
      }),
    (err) => err instanceof BadRequestException
  );

  const envelopePipe = new SchemaValidationPipe(parseEnvelope);
  assert.throws(
    () =>
      envelopePipe.transform({
        conversationId: "11111111-1111-4111-8111-111111111111",
        clientMsgId: "22222222-2222-4222-8222-222222222222",
        senderDeviceId: "33333333-3333-4333-8333-333333333333",
        cipherVersion: "alpha-envelope-v1",
        ciphertextB64: "SGVsbG8=",
        nonceB64: "MTIzNDU2Nzg5MDEy",
        authTagB64: "MTIzNDU2Nzg5MDEyMzQ1Ng==",
        keyId: "alpha1:k1",
        createdAtClient: "2026-01-01T00:00:00.000Z",
        nested: { text: "unexpected plaintext" },
      }),
    (err) => err instanceof BadRequestException
  );

  const oversized = Buffer.alloc(65 * 1024, "a").toString("base64");
  assert.throws(
    () =>
      envelopePipe.transform({
        conversationId: "11111111-1111-4111-8111-111111111111",
        clientMsgId: "22222222-2222-4222-8222-222222222222",
        senderDeviceId: "33333333-3333-4333-8333-333333333333",
        cipherVersion: "alpha-envelope-v1",
        ciphertextB64: oversized,
        nonceB64: "MTIzNDU2Nzg5MDEy",
        authTagB64: "MTIzNDU2Nzg5MDEyMzQ1Ng==",
        keyId: "alpha1:k1",
        createdAtClient: "2026-01-01T00:00:00.000Z",
      }),
    (err) => err instanceof PayloadTooLargeException
  );
});
