import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { getClientConfig } from "../src/config/env.ts";

const MOBILE_ROOT = resolve(import.meta.dirname, "..");

function loadAuraApiClient() {
  const source = readFileSync(resolve(MOBILE_ROOT, "src/api/client.ts"), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });

  const mod = { exports: {} };
  const localRequire = createRequire(import.meta.url);
  const customRequire = (id) => {
    if (id === "../config/env") {
      return { getClientConfig };
    }
    if (id === "../storage/localDb") {
      return {
        enqueueOutboxEnvelope: async () => {},
        listOutboxEnvelopes: async () => [],
        removeOutboxEnvelope: async () => {},
      };
    }
    if (id === "@aura/crypto") {
      return { AlphaEnvelopeAdapter: class {} };
    }
    return localRequire(id);
  };

  const fn = new Function("exports", "require", "module", outputText);
  fn(mod.exports, customRequire, mod);
  return mod.exports.AuraApiClient;
}

test("AuraApiClient.createSession enforces demo-mode guard", async () => {
  const AuraApiClient = loadAuraApiClient();
  const prevDemo = process.env.EXPO_PUBLIC_DEMO_MODE;
  const payload = {
    identityAssertion: "fake.assertion.token",
    handle: "alice_18",
    platform: "ios",
    identityKey: "MTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTI=",
    ageConfirmed18Plus: true,
    termsAccepted: true,
    privacyAccepted: true,
    termsVersion: "v1.0",
    privacyVersion: "v1.0",
  };

  try {
    process.env.EXPO_PUBLIC_DEMO_MODE = "true";
    await assert.rejects(
      () => AuraApiClient.createSession("https://api.aura.example/v1", payload),
      /demo/i
    );

    process.env.EXPO_PUBLIC_DEMO_MODE = "false";
    await assert.rejects(
      () => AuraApiClient.createSession("offline://demo", payload),
      /demo/i
    );
  } finally {
    if (prevDemo === undefined) {
      delete process.env.EXPO_PUBLIC_DEMO_MODE;
    } else {
      process.env.EXPO_PUBLIC_DEMO_MODE = prevDemo;
    }
  }
});
