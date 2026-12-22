import assert from "node:assert/strict";
import { test } from "node:test";
import { assertProductionReleaseGate } from "../dist/config/release-gate.js";

test("release-gate rejects alpha production config", () => {
  const baseProdEnv = {
    NODE_ENV: "production",
    AURA_CRYPTO_MODE: "libsignal-v1",
    AURA_ALPHA_CRYPTO_MODE: "",
    AURA_AUTH_MODE: "jwt-verified",
    AURA_ALLOW_DEV_AUTH: "false",
    AURA_DEMO_MODE: "false",
    JWT_ACCESS_SECRET: "a_very_strong_random_access_secret_at_least_32_chars",
    JWT_REFRESH_SECRET: "a_very_strong_random_refresh_secret_at_least_32_chars",
  };

  // Valid production config passes
  assert.doesNotThrow(() => assertProductionReleaseGate(baseProdEnv));

  // Alpha crypto mode in production must fail closed
  assert.throws(
    () =>
      assertProductionReleaseGate({
        ...baseProdEnv,
        AURA_CRYPTO_MODE: "alpha-envelope-v1",
        AURA_ALPHA_CRYPTO_MODE: "envelope-v1",
      }),
    /alpha crypto/i
  );

  assert.throws(
    () =>
      assertProductionReleaseGate({
        ...baseProdEnv,
        AURA_ALPHA_CRYPTO_MODE: "envelope-v1",
      }),
    /alpha crypto/i
  );

  // Dev/fake auth in production must fail closed
  assert.throws(
    () =>
      assertProductionReleaseGate({
        ...baseProdEnv,
        AURA_ALLOW_DEV_AUTH: "true",
      }),
    /dev auth/i
  );

  assert.throws(
    () =>
      assertProductionReleaseGate({
        ...baseProdEnv,
        AURA_AUTH_MODE: "dev-header",
      }),
    /auth mode/i
  );

  // Placeholder or short JWT secrets in production must fail closed
  assert.throws(
    () =>
      assertProductionReleaseGate({
        ...baseProdEnv,
        JWT_ACCESS_SECRET: "replace_with_32_plus_char_random_secret",
      }),
    /JWT_ACCESS_SECRET/i
  );

  // Demo build pointing to live API must fail closed
  assert.throws(
    () =>
      assertProductionReleaseGate({
        ...baseProdEnv,
        AURA_DEMO_MODE: "true",
        AURA_API_URL: "https://api.aura.example/v1",
      }),
    /demo/i
  );

  // Development mode allows alpha config
  assert.doesNotThrow(() =>
    assertProductionReleaseGate({
      NODE_ENV: "development",
      AURA_ALPHA_CRYPTO_MODE: "envelope-v1",
      AURA_ALLOW_DEV_AUTH: "true",
    })
  );
});
