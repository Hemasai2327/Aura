import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { getClientConfig } from "../src/config/env.ts";

const MOBILE_ROOT = resolve(import.meta.dirname, "..");

function loadAuraRealtimeClient(ioMock) {
  const source = readFileSync(resolve(MOBILE_ROOT, "src/api/socket.ts"), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });

  const mod = { exports: {} };
  const localRequire = createRequire(import.meta.url);
  const customRequire = (id) => {
    if (id === "socket.io-client") {
      return { io: ioMock };
    }
    if (id === "../config/env") {
      return { getClientConfig };
    }
    if (id === "@aura/crypto") {
      return { AlphaEnvelopeAdapter: class {} };
    }
    return localRequire(id);
  };

  const fn = new Function("exports", "require", "module", outputText);
  fn(mod.exports, customRequire, mod);
  return mod.exports.AuraRealtimeClient;
}

test("AuraRealtimeClient.connect sends auth.accessToken and never auth.userId", () => {
  const calls = [];
  const ioMock = (url, opts) => {
    calls.push({ url, opts });
    return {
      on: () => {},
      emit: () => {},
      disconnect: () => {},
    };
  };

  const prevDemo = process.env.EXPO_PUBLIC_DEMO_MODE;
  process.env.EXPO_PUBLIC_DEMO_MODE = "false";
  try {
    const AuraRealtimeClient = loadAuraRealtimeClient(ioMock);
    const client = new AuraRealtimeClient();
    client.connect(
      "wss://api.aura.example",
      "access-token-secret-value-1234567890",
      "user-alice-id",
      "conv-1",
      "priv-key-b64",
      { onMessage: () => {} }
    );

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "wss://api.aura.example");
    assert.deepEqual(calls[0].opts.auth, {
      accessToken: "access-token-secret-value-1234567890",
    });
    assert.equal("userId" in calls[0].opts.auth, false);
    assert.deepEqual(calls[0].opts.transports, ["websocket"]);
  } finally {
    if (prevDemo === undefined) delete process.env.EXPO_PUBLIC_DEMO_MODE;
    else process.env.EXPO_PUBLIC_DEMO_MODE = prevDemo;
  }
});
