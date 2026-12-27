import assert from "node:assert/strict";
import { test } from "node:test";
import { parseServerEnv, isSocketOriginAllowed } from "../dist/config/env.js";
import { SanitizedExceptionFilter, SchemaValidationPipe } from "../dist/common/schema-validation.pipe.js";
import { BadRequestException, PayloadTooLargeException } from "@nestjs/common";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { parseEnvelope, parseRegisterDTO } = require("@aura/contracts");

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

test("SanitizedExceptionFilter maps Express body-parser 413 and 400 errors without leaking body", () => {
  const filter = new SanitizedExceptionFilter();
  const makeHost = () => {
    const captured = { status: 0, body: null };
    const host = {
      getType: () => "http",
      switchToHttp: () => ({
        getResponse: () => ({
          status: (code) => {
            captured.status = code;
            return {
              json: (payload) => {
                captured.body = payload;
              },
            };
          },
        }),
      }),
    };
    return { host, captured };
  };

  // Express body-parser PayloadTooLargeError (status 413)
  const payloadTooLargeErr = Object.assign(new Error("request entity too large"), {
    status: 413,
    statusCode: 413,
    type: "entity.too.large",
  });
  const res413 = makeHost();
  filter.catch(payloadTooLargeErr, res413.host);
  assert.equal(res413.captured.status, 413);
  assert.equal(res413.captured.body.statusCode, 413);
  assert.equal(res413.captured.body.error, "Payload Too Large");

  // Express body-parser SyntaxError on malformed JSON (status 400)
  const malformedJsonErr = Object.assign(
    new SyntaxError('Unexpected token x in JSON at position 2: {"secret":"leak"}'),
    {
      status: 400,
      statusCode: 400,
      type: "entity.parse.failed",
    }
  );
  const res400 = makeHost();
  filter.catch(malformedJsonErr, res400.host);
  assert.equal(res400.captured.status, 400);
  assert.equal(res400.captured.body.statusCode, 400);
  assert.equal(res400.captured.body.error, "Bad Request");
  assert.equal(JSON.stringify(res400.captured.body).includes("secret"), false);
});

test("isSocketOriginAllowed respects AURA_ENV=staging and CORS_ORIGIN", () => {
  // Staging with missing CORS_ORIGIN must fail closed for browser origins
  assert.equal(
    isSocketOriginAllowed("https://evil.example", { AURA_ENV: "staging", NODE_ENV: "development" }),
    false
  );

  // Staging with explicit CORS_ORIGIN allows only configured origins
  assert.equal(
    isSocketOriginAllowed("https://staging.aura.example", {
      AURA_ENV: "staging",
      NODE_ENV: "development",
      CORS_ORIGIN: "https://staging.aura.example",
    }),
    true
  );
  assert.equal(
    isSocketOriginAllowed("https://evil.example", {
      AURA_ENV: "staging",
      NODE_ENV: "development",
      CORS_ORIGIN: "https://staging.aura.example",
    }),
    false
  );
});

test("parseServerEnv rejects conflicting NODE_ENV=production and AURA_ENV=development", () => {
  assert.throws(
    () =>
      parseServerEnv({
        ...VALID_PROD_ENV,
        NODE_ENV: "production",
        AURA_ENV: "development",
      }),
    /conflict|production|AURA_ENV/i
  );
});

test("parseServerEnv rejects IPv6 loopback [::1] and other local hostnames in production", () => {
  for (const badApiUrl of [
    "https://[::1]:4000/v1",
    "https://[::]:4000/v1",
    "https://127.0.0.2:4000/v1",
    "https://0.0.0.0:4000/v1",
    "https://localhost.:4000/v1",
  ]) {
    assert.throws(
      () => parseServerEnv({ ...VALID_PROD_ENV, AURA_API_URL: badApiUrl }),
      /localhost/i
    );
  }

  assert.throws(
    () => parseServerEnv({ ...VALID_PROD_ENV, CORS_ORIGIN: "https://[::1]:8081" }),
    /localhost/i
  );
});

test("SanitizedExceptionFilter rethrows non-HTTP (ws) exceptions without calling switchToHttp", () => {
  const filter = new SanitizedExceptionFilter();
  const wsErr = new Error("ws boom");
  const wsHost = {
    getType: () => "ws",
    switchToHttp: () => {
      throw new Error("switchToHttp must not be called for ws host");
    },
  };
  assert.throws(() => filter.catch(wsErr, wsHost), (err) => err === wsErr);
});
